// トラッキングを使わない形の推定（今の契約で使える方法）
//   保持時：役割の平均位置（Open Data の正解から学習）× (1 - ALPHA) ＋ イベント位置（縮尺補正）× ALPHA → classify()
//   非保持時：相手の保持時のイベントに付く defensive_structure（SkillCorner が瞬間ごとに判定した守備ブロック）の分布
// 検証の結果は README.md を参照（opendata.mjs compare で再現できる）
import { classify, IP_OK, OOP_OK } from './shapes.mjs';

export const ALPHA = 0.8;
export const IP_TYPES = new Set(['player_possession', 'passing_option', 'off_ball_run']);
export const OOP_TYPES = new Set(['on_ball_engagement']);
// 学習データに少ない役割は、近い役割の平均で代用する
const FALLBACK = { CM: ['LDM', 'RDM'], DM: ['LDM', 'RDM'], LF: ['LW'], RF: ['RW'], LCM: ['LDM'], RCM: ['RDM'], LAM: ['LW'], RAM: ['RW'], CB: ['LCB', 'RCB'] };
const MIN_SAMPLES = 5;

export const starters = (match, team) => match.players.filter((p) => p.team_id === team && p.start_time === '00:00:00' && p.player_role?.acronym !== 'GK');
export const center = (pts) => {
  const cx = pts.reduce((s, p) => s + p[1], 0) / pts.length, cy = pts.reduce((s, p) => s + p[2], 0) / pts.length;
  return pts.map(([i, x, y]) => [i, x - cx, y - cy]);
};
export const xStd = (pts) => Math.sqrt(pts.reduce((s, p) => s + p[1] ** 2, 0) / pts.length);

// 先発 10 人の、イベント位置の平均（重心からの相対）。座標は各選手のチームが +x に攻める向きにそろっている
// 10 人そろわなければ null
export function eventPositions(match, events, team, ph) {
  const ids = new Set(starters(match, team).map((p) => p.id));
  const types = ph === 'ip' ? IP_TYPES : OOP_TYPES, ok = ph === 'ip' ? IP_OK : OOP_OK;
  const col = ph === 'ip' ? 'team_in_possession_phase_type' : 'team_out_of_possession_phase_type';
  const acc = new Map();
  for (const e of events) {
    const pid = Number(e.player_id);
    if (!ids.has(pid) || !types.has(e.event_type) || !ok.has(e[col]) || e.x_start === '' || e.y_start === '') continue;
    const a = acc.get(pid) || [0, 0, 0]; a[0]++; a[1] += +e.x_start; a[2] += +e.y_start; acc.set(pid, a);
  }
  if (acc.size !== 10) return null;
  return { pts: center([...acc].map(([i, a]) => [i, a[1] / a[0], a[2] / a[0]])), counts: [...acc.values()].map((a) => a[0]) };
}

// 役割ごとの平均位置。samples: [{ role, x, y }]（正解の、重心からの相対位置）
export function buildRolePrior(samples) {
  const g = new Map();
  for (const { role, x, y } of samples) { const a = g.get(role) || [0, 0, 0]; a[0]++; a[1] += x; a[2] += y; g.set(role, a); }
  return g;
}
function priorOf(prior, role, substituted) {
  if (prior.get(role)?.[0] >= MIN_SAMPLES) return prior.get(role);
  const fb = (FALLBACK[role] || []).map((r) => prior.get(r)).filter(Boolean);
  if (!fb.length) return prior.get(role) || null;
  substituted?.add(role);
  return fb.reduce((a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], [0, 0, 0]);
}
export function rolePositions(match, team, prior, substituted) {
  const pts = [];
  for (const p of starters(match, team)) { const a = priorOf(prior, p.player_role.acronym, substituted); if (!a) return null; pts.push([p.id, a[1] / a[0], a[2] / a[0]]); }
  return center(pts);
}

// 保持時：役割とイベントの組み合わせ
export function inPossessionShape(match, events, team, prior, { alpha = ALPHA } = {}) {
  const substituted = new Set();
  const ev = eventPositions(match, events, team, 'ip');
  const rp = rolePositions(match, team, prior, substituted);
  if (!ev) return { ok: false, reason: '先発 10 人のうちイベントがない選手がいる' };
  if (!rp) return { ok: false, reason: '学習データにない役割がある' };
  const k = xStd(rp) / xStd(ev.pts); // イベント位置は前後に広がりやすいので、役割の平均位置と同じ広がりにそろえる
  const em = new Map(ev.pts.map(([i, x, y]) => [i, [x * k, y]]));
  const r = classify(rp.map(([i, x, y]) => [i, (1 - alpha) * x + alpha * em.get(i)[0], (1 - alpha) * y + alpha * em.get(i)[1]]));
  return { ok: true, shape: r.tpl, cost: r.cost, runnerUp: r.ranking[1], lines: r.lines, events: ev.counts.reduce((s, n) => s + n, 0), minPerPlayer: Math.min(...ev.counts), substituted: [...substituted] };
}

// 非保持時：守備側 = team。相手の保持時のイベントに付く defensive_structure を、組織だった守備・ブロック局面に限り、
// 同じ瞬間（frame_start）は 1 回だけ数える。'442' → '4-4-2'
export function outOfPossessionStructure(match, events, team, { blocksOnly = true } = {}) {
  const other = match.home_team.id === team ? match.away_team.id : match.home_team.id;
  const seen = new Set(); const c = {}; let n = 0;
  for (const e of events) {
    if (Number(e.team_id) !== other || !e.defensive_structure || e.organised_defense !== 'True') continue;
    if (blocksOnly && !OOP_OK.has(e.team_out_of_possession_phase_type)) continue;
    if (seen.has(e.frame_start)) continue; seen.add(e.frame_start);
    c[e.defensive_structure] = (c[e.defensive_structure] || 0) + 1; n++;
  }
  const dist = Object.entries(c).sort((a, b) => b[1] - a[1]).map(([s, v]) => ({ shape: s.split('').join('-'), count: v, share: v / n }));
  return { moments: n, dist };
}
