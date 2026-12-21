// SkillCorner のデータから保持時・非保持時の形を推定する（トラッキングを使わない方法。今の契約で使える）。
//   保持時：役割の平均位置（Open Data の正解から学習、重み 1 - ALPHA）＋ イベント位置（前後の広がりを補正、重み ALPHA）
//           → classify() で型に当てはめる
//   非保持時：相手の保持時のイベントに付く defensive_structure（SkillCorner が瞬間ごとに判定した守備ブロック）の分布
// 方法の検証は prototypes/skillcorner/README.md（node opendata.mjs compare で再現できる）。
// 外部と通信しない純粋な処理なので、取得処理（scripts/ingest-skillcorner.mjs）・試作・テストで共用する。

export const METHOD_VERSION = 2; // 方法を変えたら上げる（取得処理が計算し直す）。2：基本フォーメーション（参考値）を追加
export const ALPHA = 0.8;
export const IP_OK = new Set(['build_up', 'create', 'finish']);
export const OOP_OK = new Set(['high_block', 'medium_block', 'low_block']);
export const IP_TYPES = new Set(['player_possession', 'passing_option', 'off_ball_run']);
export const OOP_TYPES = new Set(['on_ball_engagement']);
export const TEMPLATES = ['4-4-2', '4-2-3-1', '4-3-3', '4-1-4-1', '4-4-1-1', '4-3-1-2', '4-1-2-3', '3-4-3', '3-5-2', '3-4-2-1', '3-2-5', '3-1-6', '2-3-5', '2-4-4', '5-3-2', '5-4-1', '4-2-4', '3-3-4', '2-5-3', '4-1-5'];
export const LINE_PENALTY = 4.0;
// 学習データに少ない役割は、近い役割の平均で代用する
const FALLBACK = { CM: ['LDM', 'RDM'], DM: ['LDM', 'RDM'], LF: ['LW'], RF: ['RW'], LCM: ['LDM'], RCM: ['RDM'], LAM: ['LW'], RAM: ['RW'], CB: ['LCB', 'RCB'] };
const MIN_SAMPLES = 5;

const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;

// RFC 4180 の CSV（引用符・改行入り値に対応）を、見出し行をキーにしたオブジェクトの配列にする
export function parseCsv(text) {
  const rows = []; let row = []; let v = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { v += '"'; i++; } else q = false; } else v += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(v); v = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(v); v = ''; rows.push(row); row = [];
    } else v += c;
  }
  if (v !== '' || row.length) { row.push(v); rows.push(row); }
  const [head, ...body] = rows.filter((r) => r.length > 1 || r[0] !== '');
  if (!head) return [];
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}

// avg: [[pid, x, y]] 10 人（重心からの相対、+x が攻撃方向、+y が左）。後ろから詰めて、各ラインの x のばらつきが最小の型を選ぶ
export function classify(avg) {
  const pts = [...avg].sort((p, q) => p[1] - q[1]);
  let best = null; const all = [];
  for (const tpl of TEMPLATES) {
    const sizes = tpl.split('-').map(Number); let i = 0, cost = 0; const lines = [];
    for (const n of sizes) {
      const ln = pts.slice(i, i + n); i += n;
      const mx = mean(ln.map((p) => p[1])); cost += ln.reduce((s, p) => s + (p[1] - mx) ** 2, 0);
      lines.push([...ln].sort((p, q) => q[2] - p[2])); // 左（+y）から右へ
    }
    cost += LINE_PENALTY * sizes.length; // ラインを細かく分けすぎないための罰則
    all.push({ tpl, cost });
    if (best === null || cost < best.cost) best = { cost, tpl, lines };
  }
  all.sort((a, b) => a.cost - b.cost);
  return { ...best, ranking: all.map((r) => ({ tpl: r.tpl, cost: +r.cost.toFixed(2) })) };
}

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
    if (!ids.has(pid) || !types.has(e.event_type) || !ok.has(e[col]) || e.x_start === '' || e.y_start === '' || e.x_start == null || e.y_start == null) continue;
    const a = acc.get(pid) || [0, 0, 0]; a[0]++; a[1] += +e.x_start; a[2] += +e.y_start; acc.set(pid, a);
  }
  if (acc.size !== 10) return null;
  return { pts: center([...acc].map(([i, a]) => [i, a[1] / a[0], a[2] / a[0]])), counts: [...acc.values()].map((a) => a[0]) };
}

// 役割ごとの平均位置。samples: [{ role, x, y }]（正解の、重心からの相対位置）→ Map(role → [件数, x の合計, y の合計])
export function buildRolePrior(samples) {
  const g = new Map();
  for (const { role, x, y } of samples) { const a = g.get(role) || [0, 0, 0]; a[0]++; a[1] += x; a[2] += y; g.set(role, a); }
  return g;
}
/** data/skillcorner-role-prior.json（{ roles: { LB: [件数, x の合計, y の合計] } }）から読み込む */
export const rolePriorFromJson = (json) => new Map(Object.entries(json.roles));

function priorOf(prior, role, substituted) {
  if (prior.get(role)?.[0] >= MIN_SAMPLES) return prior.get(role);
  const fb = (FALLBACK[role] || []).map((r) => prior.get(r)).filter(Boolean);
  if (!fb.length) return prior.get(role) || null;
  substituted?.add(role);
  return fb.reduce((a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], [0, 0, 0]);
}
export function rolePositions(match, team, prior, substituted) {
  const pts = [];
  for (const p of starters(match, team)) { const a = priorOf(prior, p.player_role?.acronym, substituted); if (!a) return null; pts.push([p.id, a[1] / a[0], a[2] / a[0]]); }
  return center(pts);
}

/**
 * 保持時：役割とイベントの組み合わせ
 * @returns {{ok:true, shape:string, cost:number, runnerUp:{tpl:string,cost:number}, lines:number[][][], events:number, minPerPlayer:number, substituted:string[]}|{ok:false, reason:string}}
 */
export function inPossessionShape(match, events, team, prior, { alpha = ALPHA } = {}) {
  const substituted = new Set();
  if (starters(match, team).length !== 10) return { ok: false, reason: '先発の GK 以外が 10 人ではない（役割の情報が欠けている）' };
  const ev = eventPositions(match, events, team, 'ip');
  const rp = rolePositions(match, team, prior, substituted);
  if (!ev) return { ok: false, reason: '先発 10 人のうちイベントがない選手がいる' };
  if (!rp) return { ok: false, reason: '学習データにない役割がある' };
  const k = xStd(rp) / xStd(ev.pts); // イベント位置は前後に広がりやすいので、役割の平均位置と同じ広がりにそろえる
  const em = new Map(ev.pts.map(([i, x, y]) => [i, [x * k, y]]));
  const r = classify(rp.map(([i, x, y]) => [i, (1 - alpha) * x + alpha * em.get(i)[0], (1 - alpha) * y + alpha * em.get(i)[1]]));
  return { ok: true, shape: r.tpl, cost: r.cost, runnerUp: r.ranking[1], lines: r.lines, events: ev.counts.reduce((s, n) => s + n, 0), minPerPlayer: Math.min(...ev.counts), substituted: [...substituted] };
}

/**
 * 基本フォーメーション（参考値）：先発 10 人を、役割ごとの非保持時の平均位置（Open Data の正解から作った prior）に置き、型に当てはめる。
 * イベントは使わない。Open Data 20 試合の検証では、型の一致 17/40 で「いつも最頻の型」（19/40）を下回る。資料では参考値として扱う
 * @returns {{ok:true, shape:string, cost:number, runnerUp:{tpl:string,cost:number}, lines:number[][][], substituted:string[]}|{ok:false, reason:string}}
 */
export function baseShape(match, team, prior) {
  const substituted = new Set();
  if (starters(match, team).length !== 10) return { ok: false, reason: '先発の GK 以外が 10 人ではない（役割の情報が欠けている）' };
  const rp = rolePositions(match, team, prior, substituted);
  if (!rp) return { ok: false, reason: '学習データにない役割がある' };
  const r = classify(rp);
  return { ok: true, shape: r.tpl, cost: r.cost, runnerUp: r.ranking[1], lines: r.lines, substituted: [...substituted] };
}

/**
 * 非保持時：守備側 = team。相手の保持時のイベントに付く defensive_structure を、組織だった守備・ブロック局面に限り、
 * 同じ瞬間（frame_start）は 1 回だけ数える。'442' → '4-4-2'
 * @returns {{moments:number, dist:{shape:string, count:number, share:number}[]}}
 */
export function outOfPossessionStructure(match, events, team, { blocksOnly = true } = {}) {
  const other = match.home_team.id === team ? match.away_team.id : match.home_team.id;
  const seen = new Set(); const c = {}; let n = 0;
  for (const e of events) {
    if (Number(e.team_id) !== other || !e.defensive_structure || e.organised_defense !== 'True') continue;
    if (blocksOnly && !OOP_OK.has(e.team_out_of_possession_phase_type)) continue;
    if (seen.has(e.frame_start)) continue; seen.add(e.frame_start);
    c[e.defensive_structure] = (c[e.defensive_structure] || 0) + 1; n++;
  }
  const dist = Object.entries(c).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([s, v]) => ({ shape: s.split('').join('-'), count: v, share: v / n }));
  return { moments: n, dist };
}
