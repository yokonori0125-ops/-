// SkillCorner の試合データから、選手名簿・交代・チームの基本情報を作る（外部と通信しない純粋な処理）。
//
// - 選手：直近の試合に出場した選手だけが対象（/match/{id}/ の players には、出場しなかった控えは入らない）。
//   人物の ID は sc-<SkillCorner の選手 ID>。手で登録した選手と背番号・生年月日・英字名で対応すれば、その人物を使う。
// - 交代：SkillCorner に「だれと交代したか」の項目はない。退いた選手と入った選手を、時刻と役割で組にする。
//   同時に複数人が代わったときの組み合わせは推定になる。
// - SkillCorner にない項目（監督・国籍・顔写真・エンブレム・日本語名・PK 戦の結果）は作らない。
import { ID_RE, compositeId } from '../shared/import.js';
import { changes, canWrite } from '../shared/merge.js';
import { competitionFor, matchPlayer } from './plan.mjs';

export const SQUAD_VERSION = 1; // 試合に残す内容（sc_players・substitutions_auto）を変えたら上げる（取得処理が取り直す）
const INACTIVE_DAYS = 180; // 自動で作った選手がこれ以上出場していなければ、名簿から外す（end_date を入れる）
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SAME_MOMENT_SEC = 60;

// SkillCorner の役割 → 登録ポジションと、資料に出す詳細ポジション
const ROLES = {
  GK: ['GK', 'GK'],
  CB: ['DF', 'CB'], LCB: ['DF', 'CB'], RCB: ['DF', 'CB'],
  LB: ['DF', '左SB'], RB: ['DF', '右SB'], LWB: ['DF', '左WB'], RWB: ['DF', '右WB'],
  DM: ['MF', 'ボランチ'], LDM: ['MF', 'ボランチ'], RDM: ['MF', 'ボランチ'],
  CM: ['MF', 'CMF'], LCM: ['MF', 'CMF'], RCM: ['MF', 'CMF'], LM: ['MF', '左MF'], RM: ['MF', '右MF'],
  AM: ['MF', 'トップ下'], LAM: ['MF', '左AM'], RAM: ['MF', '右AM'],
  LW: ['FW', '左WG'], RW: ['FW', '右WG'], LF: ['FW', '左FW'], RF: ['FW', '右FW'], CF: ['FW', 'CF'],
};
export const roleInfo = (acronym) => (ROLES[acronym] ? { position: ROLES[acronym][0], detail: ROLES[acronym][1] } : null);

const fullName = (sp) => [sp.first_name, sp.last_name].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
const ours = (match, scTeamId) => (match.players || []).filter((p) => p.team_id === scTeamId && p.start_time);

// ---- 選手と人物の対応 ----

/**
 * SkillCorner の選手をこちらの人物に対応させる。対応する人がいなければ新しい人物として扱う。
 * @param {{roster:object[], people:Map<string,object>}} a
 * @returns {(sp:object, date:string) => {id:string|null, reason?:string}}  id が null なら、手で登録した選手と見分けられない
 */
export function playerLinker({ roster, people }) {
  const bySc = new Map();
  for (const p of people.values()) if (p.sc_player_id != null) bySc.set(p.sc_player_id, p.id);
  // この人物をチームの名簿が使っている場合を優先する
  for (const m of roster) { const p = people.get(m.person_id); if (p?.sc_player_id != null) bySc.set(p.sc_player_id, p.id); }
  return (sp, date) => {
    if (bySc.has(sp.id)) return { id: bySc.get(sp.id) };
    const manual = roster.filter((m) => m.role === 'player' && !m.auto?.created);
    const hit = matchPlayer(manual, people, date, sp);
    if (hit.tie) return { id: null, reason: '名簿に似た選手が複数いる' };
    if (!hit.id) {
      // 背番号が同じで生年月日のない手入力の選手は、同じ人かどうか決められない。二重に登録しないよう作らずに知らせる
      const unsure = manual.find((m) => sp.number != null && m.squad_number === sp.number && !people.get(m.person_id)?.birth_date
        && (!m.start_date || m.start_date <= date) && (!m.end_date || m.end_date >= date));
      if (unsure) return { id: null, reason: `名簿の背番号 ${sp.number}（${people.get(unsure.person_id)?.name_ja || unsure.person_id}）と同じ人か決められない` };
    }
    const id = hit.id || `sc-${sp.id}`;
    bySc.set(sp.id, id);
    return { id };
  };
}

/**
 * 人物の文書に書く内容（変わる項目がなければ null）。
 * 日本語名は SkillCorner にないので、新しい人物の name_ja には表記名（例 K. Min-jae）を入れる。管理者が直せば上書きしない
 */
export function personWrite(id, sp, doc) {
  const data = changes(doc, {
    name_ja: sp.short_name || fullName(sp),
    name_en: fullName(sp),
    birth_date: DATE_RE.test(sp.birthday || '') ? sp.birthday : null,
  });
  const autoFields = Object.keys(data);
  if (doc && doc.sc_player_id === sp.id && !autoFields.length) return null;
  return { path: `people/${id}`, data: { id, ...data, sc_player_id: sp.id }, autoFields, created: !doc };
}

/** 試合に残す出場記録（名簿は、この記録を集計して作る） */
export function appearances(match, scTeamId, idOf) {
  return ours(match, scTeamId).map((p) => ({
    sc_id: p.id, person_id: idOf(p.id) ?? null, number: p.number ?? null, role: p.player_role?.acronym ?? null,
    minutes: Math.round(p.playing_time?.total?.minutes_played ?? 0),
  }));
}

const days = (a, b) => (Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000;

/**
 * 名簿に書く内容。背番号は最も新しい試合のもの、ポジションは出場時間が最も長い役割。
 * @param {{teamId:string, matches:object[], roster:object[]}} a  matches：sc_players のある試合の文書
 * @returns {{path:string, data:object, autoFields:string[], created:boolean}[]}
 */
export function rosterWrites({ teamId, matches, roster }) {
  const recent = matches.filter((m) => m.sc_players?.length && m.match_date).sort((a, b) => b.match_date.localeCompare(a.match_date));
  if (!recent.length) return [];
  const stats = new Map();
  for (const m of recent) {
    for (const p of m.sc_players) {
      if (!p.person_id || !ID_RE.test(p.person_id)) continue;
      const s = stats.get(p.person_id) || { last: m.match_date, number: null, roles: new Map() };
      s.number ??= p.number;
      if (roleInfo(p.role)) s.roles.set(p.role, (s.roles.get(p.role) || 0) + p.minutes + 1); // 新しい試合の順に足すので、同じ長さなら新しい方
      stats.set(p.person_id, s);
    }
  }
  const out = [];
  for (const [personId, s] of stats) {
    const doc = roster.find((m) => m.person_id === personId && m.role === 'player') || null;
    const [role] = [...s.roles].sort((a, b) => b[1] - a[1])[0] || [];
    const info = roleInfo(role);
    const data = changes(doc, { squad_number: s.number, position: info?.position, detail_position: info?.detail });
    const inactive = days(recent[0].match_date, s.last) > INACTIVE_DAYS;
    if (!doc && inactive) continue;
    if (doc?.auto?.created && canWrite(doc, 'end_date')) {
      if (inactive && doc.end_date !== s.last) data.end_date = s.last;
      if (!inactive && doc.end_date) data.end_date = null; // また出場した
    }
    const autoFields = Object.keys(data);
    if (doc && !autoFields.length) continue;
    out.push({ path: `teams/${teamId}/roster/${compositeId(personId, 'player')}`, data: { team_id: teamId, person_id: personId, role: 'player', ...data }, autoFields, created: !doc });
  }
  return out;
}

// ---- 交代 ----

const seconds = (t) => String(t).split(':').reduce((a, v) => a * 60 + Number(v), 0);

/** コマ番号を、ハーフタイムなどの休みを除いた経過秒にする（前半の終わりと後半の始まりは同じ値になる） */
function elapsed(match, frame) {
  let sec = 0;
  for (const p of [...(match.match_periods || [])].sort((a, b) => a.start_frame - b.start_frame)) {
    const fps = p.duration_minutes > 0 && p.duration_frames > 0 ? p.duration_frames / (p.duration_minutes * 60) : 10;
    if (frame <= p.start_frame) break;
    sec += (Math.min(frame, p.end_frame) - p.start_frame) / fps;
  }
  return sec;
}
const moment = (match, p, edge) => {
  const frame = p.playing_time?.total?.[`${edge}_frame`];
  return Number.isFinite(frame) && match.match_periods?.length ? elapsed(match, frame) : seconds(p[`${edge}_time`]);
};

/**
 * 後半に入った選手の start_time が、試合時計（後半の始まりが 45:00）とそろっているかを数える（--inspect の確認用）
 * @returns {{matchClock:number, running:number, halftime:number, total:number, diffs:number[]}}  running: 前半の追加時間も通算した時刻とそろう数、diffs: start_time と試合時計の差（秒）
 */
export function clockCheck(match, scTeamId) {
  const second = [...(match.match_periods || [])].sort((a, b) => a.start_frame - b.start_frame)[1];
  const out = { matchClock: 0, running: 0, halftime: 0, total: 0, diffs: [] };
  if (!second) return out;
  const base = elapsed(match, second.start_frame);
  for (const p of ours(match, scTeamId)) {
    const frame = p.playing_time?.total?.start_frame;
    if (!Number.isFinite(frame) || frame < second.start_frame || frame > second.end_frame) continue;
    const since = elapsed(match, frame) - base;
    const t = seconds(p.start_time);
    out.total += 1;
    out.diffs.push(Math.round(t - (45 * 60 + since)));
    if (since < 5) out.halftime += 1;
    if (Math.abs(t - (45 * 60 + since)) <= 5) out.matchClock += 1;
    if (Math.abs(t - (base + since)) <= 5) out.running += 1;
  }
  return out;
}

/**
 * 交代の組（OUT → IN）。時刻の差が 60 秒以内の選手どうしを、同じ役割 → 同じポジション → 時刻の近さの順に組にする
 * @returns {{pairs:{minute:number, out:number, in:number}[], unpaired:number}}  out・in は SkillCorner の選手 ID
 */
export function substitutionPairs(match, scTeamId) {
  const ps = ours(match, scTeamId);
  const ins = ps.filter((p) => p.start_time !== '00:00:00').map((p) => ({ p, at: moment(match, p, 'start') }));
  const outs = ps.filter((p) => p.end_time && !p.red_card).map((p) => ({ p, at: moment(match, p, 'end') }));
  const cands = [];
  for (const i of ins) {
    for (const o of outs) {
      const gap = Math.abs(i.at - o.at);
      if (o.p.id === i.p.id || gap > SAME_MOMENT_SEC) continue;
      const [a, b] = [i.p.player_role?.acronym, o.p.player_role?.acronym];
      const role = a && a === b ? 0 : roleInfo(a) && roleInfo(a)?.position === roleInfo(b)?.position ? 1 : 2;
      cands.push({ i, o, cost: role * 1000 + gap });
    }
  }
  cands.sort((a, b) => a.cost - b.cost);
  const used = new Set();
  const pairs = [];
  for (const { i, o } of cands) {
    if (used.has(`i${i.p.id}`) || used.has(`o${o.p.id}`)) continue;
    used.add(`i${i.p.id}`).add(`o${o.p.id}`);
    pairs.push({ minute: Math.floor(seconds(i.p.start_time) / 60) + 1, out: o.p.id, in: i.p.id });
  }
  pairs.sort((a, b) => a.minute - b.minute || a.in - b.in);
  return { pairs, unpaired: ins.length - pairs.length };
}

// ---- チーム ----

const hex = (c) => { const m = /^#?([0-9a-f]{6})$/i.exec(c || ''); return m ? `#${m[1].toUpperCase()}` : null; };
const pale = (c) => [1, 3, 5].every((i) => parseInt(c.slice(i, i + 2), 16) >= 0xd8);

/** 資料の強調色：ホームのユニフォームの色。白に近い色は使えないので、番号の色にする */
export function teamColor(match, scTeamId) {
  if (match.home_team?.id !== scTeamId) return null;
  return [hex(match.home_team_kit?.jersey_color), hex(match.home_team_kit?.number_color)].find((c) => c && !pale(c)) ?? null;
}

/** チームの文書に書く内容（matches は新しい順） */
export function teamChanges(doc, { scTeamId, scTeamName, matches }) {
  const own = matches.flatMap((m) => [m.home_team, m.away_team]).find((t) => t?.id === scTeamId);
  const league = matches.map((m) => m.competition_edition).find((e) => e && competitionFor(e).category === 'league');
  return changes(doc, {
    name_en: scTeamName || own?.name,
    league_name: league?.competition?.name,
    primary_color: matches.map((m) => teamColor(m, scTeamId)).find(Boolean),
  });
}
