// 公式サイトから取り出した内容と既存のデータを突き合わせ、書き込む内容を決める（外部と通信しない純粋な処理）。
//
// 上書きのルール
// - 項目が空なら書く。
// - 既に値がある項目は、前回この自動取得が書いたもの（文書の auto.fields に名前がある）だけを書き換える。
//   管理者が JSON 投入や写真の登録で入れた項目は、auto.fields から外れるので上書きしない。
// - 自動取得で作った所属（選手・スタッフ）が公式サイトから消えたら、退団日（end_date）に今日を入れる。
//
// 異常（「要確認」にして書き込まない。管理者が確認して force を付けると反映する）
// - 選手が 11 人未満しか取れなかった
// - 前回の自動取得の選手数の半分未満に減った

import { ID_RE, compositeId } from '../shared/import.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const COLOR_RE = /^#[0-9A-Fa-f]{6}$/;

/** 名前を比べるための正規化（大文字小文字・アクセント・空白・記号の違いを無視） */
export function normName(s) {
  return String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[\s・･·.\-_'’]/g, '');
}

function slug(s) {
  return String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
}

function hash(s) {
  let h = 0x811c9dc5;
  for (const c of String(s)) { h ^= c.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(36);
}

/** 自動取得で作る人物の ID（<チーム ID>-<英字名>。英字名がなければハッシュ） */
export function personIdFor(teamId, p) {
  const base = slug(p.name_en) || `p${hash(p.name_local || p.name_ja)}`;
  return `${teamId}-${base}`.slice(0, 100);
}

const empty = (v) => v === undefined || v === null || v === '';

/** 文書 doc の項目 field に自動取得が書いてよいか */
export function canWrite(doc, field) {
  if (!doc) return true;
  if (empty(doc[field])) return true;
  return Array.isArray(doc.auto?.fields) && doc.auto.fields.includes(field);
}

const active = (m, today) => !m.end_date || m.end_date > today;

/**
 * @param {object} a
 * @param {string} a.teamId
 * @param {import('zod').infer<typeof import('./extract.mjs').Extracted>} a.extracted
 * @param {{team:object|null, roster:object[], people:Map<string,object>}} a.existing  roster は teams/{id}/roster の文書、people は関係する人物の文書
 * @param {string} a.today  YYYY-MM-DD
 * @param {boolean} [a.force]
 * @returns {{bundle:object, auto:Map<string,{fields:string[], source_url:string|null, created:boolean}>, photoJobs:{kind:'person'|'logo', id:string, url:string}[], anomalies:string[], warnings:string[], summary:object}}
 */
export function planIngest({ teamId, extracted, existing, today, force = false }) {
  const warnings = [];
  const anomalies = [];
  const auto = new Map();
  const photoJobs = [];
  const mark = (path, fields, sourceUrl = null, created = false) => {
    if (!fields.length && !created) return;
    const cur = auto.get(path) || { fields: [], source_url: sourceUrl, created: false };
    cur.fields = [...new Set([...cur.fields, ...fields])];
    cur.created ||= created;
    auto.set(path, cur);
  };

  // ---- チーム ----
  const t = extracted.team || {};
  const teamDoc = existing.team;
  const teamRow = { id: teamId };
  const teamCandidates = {
    name_ja: t.name_ja,
    name_en: t.name_en,
    short_name: t.short_name,
    country: t.country,
    league_name: t.league_name,
    primary_color: t.primary_color && COLOR_RE.test(t.primary_color) ? t.primary_color.toUpperCase() : null,
  };
  for (const [k, v] of Object.entries(teamCandidates)) {
    if (!empty(v) && canWrite(teamDoc, k) && teamDoc?.[k] !== v) teamRow[k] = String(v).slice(0, 200);
  }
  mark(`teams/${teamId}`, Object.keys(teamRow).filter((k) => k !== 'id'));
  if (t.crest_url && canWrite(teamDoc, 'logo_key') && (empty(teamDoc?.logo_key) || teamDoc?.auto?.crest_url !== t.crest_url)) {
    photoJobs.push({ kind: 'logo', id: teamId, url: t.crest_url });
  }

  // ---- 人物と所属 ----
  const roster = existing.roster || [];
  const byName = new Map();
  for (const m of roster) {
    const p = existing.people.get(m.person_id);
    for (const n of [p?.name_en, p?.name_ja]) if (normName(n)) byName.set(`${m.role === 'player' ? 'player' : 'staff'}:${normName(n)}`, m.person_id);
  }

  const people = [];
  const memberships = [];
  const seenIds = new Set();
  const seenMemberships = new Set();
  const numbers = new Map();
  let players = 0;
  let managers = 0;
  for (const raw of extracted.people || []) {
    if (empty(raw.name_ja) && empty(raw.name_en)) continue;
    const group = raw.role === 'player' ? 'player' : 'staff';
    let id = byName.get(`${group}:${normName(raw.name_en)}`) || byName.get(`${group}:${normName(raw.name_ja)}`) || personIdFor(teamId, raw);
    if (!ID_RE.test(id)) id = `${teamId}-p${hash(raw.name_ja || raw.name_en)}`.slice(0, 100);
    while (seenIds.has(id)) id = `${id.slice(0, 96)}-${seenIds.size % 100}`;
    seenIds.add(id);

    const pDoc = existing.people.get(id) || null;
    const row = { id };
    const cand = {
      name_ja: raw.name_ja || raw.name_en,
      name_en: raw.name_en,
      birth_date: raw.birth_date && DATE_RE.test(raw.birth_date) ? raw.birth_date : null,
      nationality: raw.nationality,
    };
    if (raw.birth_date && !DATE_RE.test(raw.birth_date)) warnings.push(`${cand.name_ja}: 生年月日の形式が不正なため読み飛ばしました（${raw.birth_date}）`);
    for (const [k, v] of Object.entries(cand)) {
      if (!empty(v) && canWrite(pDoc, k) && pDoc?.[k] !== v) row[k] = String(v).slice(0, 200);
    }
    if (!pDoc && !row.name_ja) row.name_ja = cand.name_ja;
    people.push(row);
    mark(`people/${id}`, Object.keys(row).filter((k) => k !== 'id'), raw.source_url);
    if (raw.photo_url && canWrite(pDoc, 'photo_key') && (empty(pDoc?.photo_key) || pDoc?.auto?.photo_url !== raw.photo_url)) {
      photoJobs.push({ kind: 'person', id, url: raw.photo_url });
    }

    const role = raw.role;
    const mPath = `teams/${teamId}/roster/${compositeId(id, role)}`;
    if (seenMemberships.has(mPath)) continue;
    seenMemberships.add(mPath);
    const mDoc = roster.find((m) => m.person_id === id && m.role === role) || null;
    const mRow = { team_id: teamId, person_id: id, role };
    const mCand = {
      title: role === 'player' ? null : raw.title,
      squad_number: role === 'player' && Number.isInteger(raw.squad_number) && raw.squad_number >= 0 && raw.squad_number < 1000 ? raw.squad_number : null,
      position: role === 'player' ? raw.position : null,
      detail_position: role === 'player' ? raw.detail_position : null,
    };
    for (const [k, v] of Object.entries(mCand)) {
      if (!empty(v) && canWrite(mDoc, k) && mDoc?.[k] !== v) mRow[k] = typeof v === 'string' ? v.slice(0, 100) : v;
    }
    // 退団扱いだった人が戻ってきた
    if (mDoc?.end_date && canWrite(mDoc, 'end_date') && mDoc.auto?.fields?.includes('end_date')) mRow.end_date = null;
    memberships.push(mRow);
    const fields = Object.keys(mRow).filter((k) => !['team_id', 'person_id', 'role'].includes(k));
    mark(mPath, fields, raw.source_url, !mDoc);

    if (role === 'player') {
      players += 1;
      if (mCand.squad_number != null) {
        if (numbers.has(mCand.squad_number)) warnings.push(`背番号 ${mCand.squad_number} が重複しています（${numbers.get(mCand.squad_number)}、${cand.name_ja}）`);
        numbers.set(mCand.squad_number, cand.name_ja);
      }
    }
    if (role === 'manager') managers += 1;
  }

  // 自動取得で作った所属のうち、今回見つからなかったものは退団扱い
  let departed = 0;
  const prevAutoPlayers = roster.filter((m) => m.role === 'player' && m.auto?.created && active(m, today)).length;
  for (const m of roster) {
    const path = `teams/${teamId}/roster/${compositeId(m.person_id, m.role)}`;
    if (seenMemberships.has(path) || !m.auto?.created || !active(m, today) || !canWrite(m, 'end_date')) continue;
    memberships.push({ team_id: teamId, person_id: m.person_id, role: m.role, end_date: today });
    mark(path, ['end_date']);
    departed += 1;
  }

  if (players < 11) anomalies.push(`選手が ${players} 人しか取れませんでした（ページの構成が変わったか、選手一覧のページを読めていない可能性）`);
  if (prevAutoPlayers >= 11 && players < prevAutoPlayers * 0.5) anomalies.push(`選手が前回の ${prevAutoPlayers} 人から ${players} 人に減りました`);
  if (!managers) warnings.push('監督が見つかりませんでした');
  if (managers > 1) warnings.push(`監督が ${managers} 人います（暫定監督などを確認してください）`);
  for (const miss of extracted.missing || []) warnings.push(`見つからなかった情報: ${miss}`);

  return {
    bundle: { teams: [teamRow], people, memberships },
    auto,
    photoJobs,
    anomalies: force ? [] : anomalies,
    warnings: force && anomalies.length ? [...anomalies.map((a) => `（確認のうえ反映）${a}`), ...warnings] : warnings,
    summary: { players, staff: people.length - players, managers, departed, photos: photoJobs.length },
  };
}

/** 同じドメイン（サブドメインを含む）か。公式サイトの外のページは読まない */
export function sameSite(url, officialUrl) {
  try {
    const a = new URL(url).hostname.replace(/^www\./, '');
    const b = new URL(officialUrl).hostname.replace(/^www\./, '');
    return a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
  } catch {
    return false;
  }
}
