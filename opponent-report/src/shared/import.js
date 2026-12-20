// データ投入用 JSON（バンドル）を検証し、Firestore への書き込みの列に変換する。
// 管理画面（ブラウザ）と、一括投入スクリプト（firebase-admin）の両方が使う。
//
// Firestore の構成
//   teams/{teamId}                         チーム（notes.<key> に分析担当の文章）
//   teams/{teamId}/roster/{personId}__{role}  所属（選手・監督・コーチ）
//   teams/{teamId}/matches/{matchId}       試合（shapes と substitutions を埋め込み）
//   teams/{teamId}/seasonRecords/{…}       監督のシーズン成績
//   competitions/{competitionId}           大会
//   people/{personId}                      人物（coaching_career を埋め込み）
//   photos/{key}                           顔写真・ロゴ（管理画面から登録）
//
// 方針
// - 各行は「含めた項目だけ」を書き換える（mergeFields）。部分更新ができる。
// - 試合の shapes / substitutions、人物の coaching_career は、書いた場合は丸ごと置き換える。
// - 項目名は下の許可リストにあるものだけを受け付ける。

import { formationSlots, normalizeFormation } from './formations.js';

export const PHASES = ['base', 'in_possession', 'out_of_possession'];
export const NOTE_KEYS = ['system_summary', 'in_possession', 'out_of_possession', 'manager'];
export const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;

const TABLES = {
  teams: { cols: ['id', 'name_ja', 'name_en', 'short_name', 'country', 'league_name', 'primary_color', 'logo_key', 'official_url', 'skillcorner_team_id'], required: ['id', 'name_ja'] },
  competitions: { cols: ['id', 'name_ja', 'short_name', 'category'], required: ['id', 'name_ja', 'category'] },
  people: { cols: ['id', 'name_ja', 'name_en', 'birth_date', 'nationality', 'photo_key', 'playing_position', 'playing_career', 'personality', 'coaching_career'], required: ['id', 'name_ja'] },
  memberships: { cols: ['team_id', 'person_id', 'role', 'title', 'squad_number', 'position', 'detail_position', 'start_date', 'end_date', 'sort_order'], required: ['team_id', 'person_id', 'role'] },
  matches: { cols: ['id', 'team_id', 'competition_id', 'season', 'round_label', 'match_date', 'venue', 'opponent_name', 'goals_for', 'goals_against', 'decided_in', 'pk_for', 'pk_against', 'manager_id', 'source_url', 'shapes', 'substitutions'], required: ['id', 'team_id', 'competition_id', 'match_date', 'opponent_name'] },
  manager_season_records: { cols: ['person_id', 'team_id', 'season', 'competition_name', 'final_rank', 'league_size', 'played', 'won', 'drawn', 'lost', 'goals_for', 'goals_against', 'points', 'note'], required: ['person_id', 'team_id', 'season', 'competition_name'] },
  team_notes: { cols: ['team_id', 'key', 'body'], required: ['team_id', 'key', 'body'] },
};
const ORDER = ['teams', 'competitions', 'people', 'memberships', 'matches', 'manager_season_records', 'team_notes'];
const DATE_COLS = new Set(['birth_date', 'start_date', 'end_date', 'match_date']);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const INT_COLS = new Set(['skillcorner_team_id', 'squad_number', 'sort_order', 'goals_for', 'goals_against', 'pk_for', 'pk_against', 'final_rank', 'league_size', 'played', 'won', 'drawn', 'lost', 'points']);

/** Firestore の文書 ID に使えない文字（/ など）を避けた複合キー */
export function compositeId(...parts) {
  return parts.map((p) => encodeURIComponent(String(p)).replace(/\./g, '%2E')).join('__');
}

function clean(row, def, where, errors) {
  const unknown = Object.keys(row).filter((k) => !def.cols.includes(k));
  if (unknown.length) errors.push(`${where}: 未知の項目 ${unknown.join(', ')}`);
  for (const r of def.required) {
    if (row[r] === undefined || row[r] === null || row[r] === '') errors.push(`${where}: ${r} は必須です`);
  }
  const data = {};
  for (const c of def.cols) {
    if (row[c] === undefined) continue;
    let v = row[c] === '' ? null : row[c];
    if (v != null && DATE_COLS.has(c) && !DATE_RE.test(v)) errors.push(`${where}: ${c} は YYYY-MM-DD 形式にしてください（${v}）`);
    if (v != null && INT_COLS.has(c) && !Number.isInteger(v)) errors.push(`${where}: ${c} は整数にしてください（${v}）`);
    if (v != null && (c === 'id' || c === 'team_id' || c === 'person_id' || c === 'competition_id' || c === 'manager_id') && !ID_RE.test(String(v))) {
      errors.push(`${where}: ${c} は英数字・-・_ の 100 文字以内にしてください（${v}）`);
      v = String(v);
    }
    data[c] = v;
  }
  return data;
}

const write = (path, data) => ({ path, data, fields: Object.keys(data) });

export function isHttpUrl(v) {
  if (typeof v !== 'string' || v.length > 500) return false;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * @returns {{writes:{path:string,data:object,fields:string[]}[], errors:string[], warnings:string[], counts:Record<string,number>}}
 */
export function bundleToWrites(bundle) {
  const errors = [];
  const warnings = [];
  const writes = [];
  const counts = {};
  if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) {
    return { writes, errors: ['JSON の最上位はオブジェクトにしてください'], warnings, counts };
  }
  const known = new Set([...ORDER, 'version', 'note']);
  for (const k of Object.keys(bundle)) if (!known.has(k)) errors.push(`未知のキー: ${k}`);

  for (const table of ORDER) {
    const rows = bundle[table];
    if (rows == null) continue;
    if (!Array.isArray(rows)) { errors.push(`${table} は配列にしてください`); continue; }
    counts[table] = rows.length;
    rows.forEach((row, i) => {
      const where = `${table}[${i}]${row && row.id ? `(${row.id})` : ''}`;
      if (!row || typeof row !== 'object' || Array.isArray(row)) { errors.push(`${where}: オブジェクトではありません`); return; }
      const d = clean(row, TABLES[table], where, errors);
      switch (table) {
        case 'teams':
          if (d.primary_color != null && !/^#[0-9A-Fa-f]{6}$/.test(d.primary_color)) errors.push(`${where}: primary_color は #RRGGBB`);
          if (d.official_url != null && !isHttpUrl(d.official_url)) errors.push(`${where}: official_url は http:// または https:// で始まる URL にしてください`);
          if (d.skillcorner_team_id != null && !(d.skillcorner_team_id > 0)) errors.push(`${where}: skillcorner_team_id は正の整数（SkillCorner のチーム ID）にしてください`);
          writes.push(write(`teams/${d.id}`, d));
          break;
        case 'competitions':
          if (!['acle', 'league', 'domestic_cup', 'other'].includes(d.category)) errors.push(`${where}: category は acle / league / domestic_cup / other のいずれか`);
          writes.push(write(`competitions/${d.id}`, d));
          break;
        case 'people':
          if (d.coaching_career !== undefined) {
            if (!Array.isArray(d.coaching_career)) errors.push(`${where}: coaching_career は配列`);
            else {
              d.coaching_career = d.coaching_career.map((c, j) => {
                if (!c || !c.period || !c.team_name || !c.role_title) errors.push(`${where}.coaching_career[${j}]: period, team_name, role_title は必須`);
                return { period: String(c?.period ?? ''), team_name: String(c?.team_name ?? ''), role_title: String(c?.role_title ?? '') };
              });
            }
          }
          writes.push(write(`people/${d.id}`, d));
          break;
        case 'memberships':
          if (!['player', 'manager', 'coach', 'staff'].includes(d.role)) errors.push(`${where}: role は player / manager / coach / staff`);
          if (d.position != null && !['GK', 'DF', 'MF', 'FW'].includes(d.position)) errors.push(`${where}: position は GK / DF / MF / FW`);
          writes.push(write(`teams/${d.team_id}/roster/${compositeId(d.person_id, d.role)}`, d));
          break;
        case 'matches':
          matchDetails(d, where, errors, warnings);
          writes.push(write(`teams/${d.team_id}/matches/${d.id}`, d));
          break;
        case 'manager_season_records':
          writes.push(write(`teams/${d.team_id}/seasonRecords/${compositeId(d.person_id, d.season, d.competition_name)}`, d));
          break;
        case 'team_notes':
          if (!NOTE_KEYS.includes(d.key)) errors.push(`${where}: key は ${NOTE_KEYS.join(' / ')}`);
          writes.push({ path: `teams/${d.team_id}`, data: { id: d.team_id, notes: { [d.key]: d.body } }, fields: ['id', `notes.${d.key}`] });
          break;
        default:
      }
    });
  }
  return { writes, errors, warnings, counts };
}

function matchDetails(d, where, errors, warnings) {
  if (d.venue != null && !['H', 'A', 'N'].includes(d.venue)) errors.push(`${where}: venue は H / A / N`);
  if ((d.goals_for == null) !== (d.goals_against == null)) errors.push(`${where}: goals_for と goals_against は両方入れるか両方空にしてください`);
  if (d.decided_in != null && !['regular', 'extra_time', 'penalties'].includes(d.decided_in)) errors.push(`${where}: decided_in は regular / extra_time / penalties`);
  if (d.decided_in === 'penalties' && (d.pk_for == null || d.pk_against == null)) errors.push(`${where}: PK 戦の場合は pk_for と pk_against が必要です`);
  if (d.shapes !== undefined) {
    const out = {};
    const shapes = d.shapes || {};
    if (typeof shapes !== 'object' || Array.isArray(shapes)) errors.push(`${where}.shapes: オブジェクトにしてください`);
    for (const [phase, shape] of Object.entries(shapes)) {
      if (!PHASES.includes(phase)) { errors.push(`${where}.shapes: 未知の局面 ${phase}`); continue; }
      const f = normalizeFormation(shape?.formation);
      if (!f) { errors.push(`${where}.shapes.${phase}: formation が不正です（例: 4-2-3-1。GK を除く合計 10）`); continue; }
      const valid = new Set(formationSlots(f).slots.map((s) => s.code));
      const positions = {};
      const seen = new Set();
      for (const [slot, personId] of Object.entries(shape.positions || {})) {
        if (!valid.has(slot)) { errors.push(`${where}.shapes.${phase}: ${f} に枠 ${slot} はありません（使える枠: ${[...valid].join(', ')}）`); continue; }
        if (seen.has(personId)) warnings.push(`${where}.shapes.${phase}: ${personId} が複数の枠に入っています`);
        seen.add(personId);
        positions[slot] = String(personId);
      }
      const n = Object.keys(positions).length;
      if (n && n !== 11) warnings.push(`${where}.shapes.${phase}: 配置が ${n} 人です（11 人が望ましい）`);
      out[phase] = { formation: f, positions };
    }
    d.shapes = out;
  }
  if (d.substitutions !== undefined) {
    if (!Array.isArray(d.substitutions)) { errors.push(`${where}.substitutions は配列`); d.substitutions = []; }
    d.substitutions = d.substitutions.map((s, j) => {
      if (!s || !s.out || !s.in) errors.push(`${where}.substitutions[${j}]: out と in は必須`);
      if (s?.minute != null && !Number.isInteger(s.minute)) errors.push(`${where}.substitutions[${j}]: minute は整数`);
      return { minute: s?.minute ?? null, out: String(s?.out ?? ''), in: String(s?.in ?? '') };
    });
  }
}
