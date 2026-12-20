// 試作 shapes.py を Node.js に移植したもの。方法は同じ：
// 1. 局面データから保持時（build_up・create・finish）と非保持時（high・medium・low_block）の区間を取る
// 2. その区間で GK を除く 10 人がそろうフレームだけを使い、攻撃方向をそろえて重心からの相対位置を平均する
// 3. 後ろから詰めて型に当てはめ、「ライン内の前後方向のばらつき＋ライン数 × 4.0」が最小の型を選ぶ

export const IP_OK = new Set(['build_up', 'create', 'finish']);
export const OOP_OK = new Set(['high_block', 'medium_block', 'low_block']);
export const TEMPLATES = ['4-4-2', '4-2-3-1', '4-3-3', '4-1-4-1', '4-4-1-1', '4-3-1-2', '4-1-2-3', '3-4-3', '3-5-2', '3-4-2-1', '3-2-5', '3-1-6', '2-3-5', '2-4-4', '5-3-2', '5-4-1', '4-2-4', '3-3-4', '2-5-3', '4-1-5'];
export const LINE_PENALTY = 4.0;
export const ROLE_ORDER = { CB: 1, LCB: 1, RCB: 1, LB: 1, RB: 1, LWB: 2, RWB: 2, DM: 3, LDM: 3, RDM: 3, CM: 4, LCM: 4, RCM: 4, LM: 4, RM: 4, AM: 5, LAM: 5, RAM: 5, LW: 6, RW: 6, CF: 7, LCF: 7, RCF: 7, LF: 7, RF: 7 };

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
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}

const roleOf = (p) => p.player_role?.acronym;
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;

// 区間 [a, b] の集まりを、フレーム番号で引ける形にする（開始で並べ、重なりはまとめる）
function intervalSet(ranges) {
  const rs = [...ranges].sort((p, q) => p[0] - q[0]); const out = [];
  for (const [a, b] of rs) { const last = out[out.length - 1]; if (last && a <= last[1]) last[1] = Math.max(last[1], b); else out.push([a, b]); }
  const starts = out.map((r) => r[0]);
  return (f) => { // 二分探索：start <= f の最後の区間
    let lo = 0, hi = starts.length - 1, k = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (starts[m] <= f) { k = m; lo = m + 1; } else hi = m - 1; }
    return k >= 0 && f <= out[k][1];
  };
}

export function createShapeEstimator(match, phaseRows) {
  const home = match.home_team.id, away = match.away_team.id;
  const P = new Map(match.players.map((p) => [p.id, p]));
  const side = match.home_team_side;
  const sign = (team, period) => {
    const s = period && period <= side.length ? side[period - 1] : side[0];
    const h = s === 'left_to_right' ? 1 : -1;
    return team === home ? h : -h;
  };
  const ip = { [home]: [], [away]: [] }, oop = { [home]: [], [away]: [] };
  const phaseCount = { [home]: { ip: {}, oop: {} }, [away]: { ip: {}, oop: {} } };
  for (const r of phaseRows) {
    const t = Number(r.team_in_possession_id); const o = t === home ? away : home;
    const rng = [Number(r.frame_start), Number(r.frame_end)];
    const ipt = r.team_in_possession_phase_type, oopt = r.team_out_of_possession_phase_type;
    if (IP_OK.has(ipt)) ip[t].push(rng);
    if (OOP_OK.has(oopt)) oop[o].push(rng);
    if (phaseCount[t]) phaseCount[t].ip[ipt] = (phaseCount[t].ip[ipt] || 0) + 1;
    if (phaseCount[o]) phaseCount[o].oop[oopt] = (phaseCount[o].oop[oopt] || 0) + 1;
  }
  const inPhase = { [home]: { ip: intervalSet(ip[home]), oop: intervalSet(oop[home]) }, [away]: { ip: intervalSet(ip[away]), oop: intervalSet(oop[away]) } };
  const acc = { [home]: { ip: new Map(), oop: new Map() }, [away]: { ip: new Map(), oop: new Map() } };
  let framesSeen = 0;

  function addFrame(fr) {
    const f = fr.frame, per = fr.period;
    if (!per || !fr.player_data || !fr.player_data.length) return;
    framesSeen++;
    for (const t of [home, away]) {
      for (const ph of ['ip', 'oop']) {
        if (!inPhase[t][ph](f)) continue;
        const pts = [];
        for (const d of fr.player_data) {
          const p = P.get(d.player_id);
          if (p && p.team_id === t && roleOf(p) !== 'GK') pts.push([d.player_id, d.x, d.y]);
        }
        if (pts.length < 10) continue; // 10 人そろったフレームだけ（退場などは除外）
        const s = sign(t, per);
        const cx = mean(pts.map((p) => p[1])) * s, cy = mean(pts.map((p) => p[2])) * s;
        for (const [pid, x, y] of pts) {
          let a = acc[t][ph].get(pid); if (!a) acc[t][ph].set(pid, (a = [0, 0, 0]));
          a[0] += 1; a[1] += x * s - cx; a[2] += y * s - cy;
        }
      }
    }
  }

  function result() {
    const out = { framesSeen, teams: [] };
    for (const t of [home, away]) {
      const starters = match.players.filter((p) => p.team_id === t && p.start_time === '00:00:00' && roleOf(p) !== 'GK');
      const sts = new Set(starters.map((p) => p.id));
      const team = {
        id: t, name: t === home ? match.home_team.short_name : match.away_team.short_name,
        roles: starters.map((p) => ({ order: ROLE_ORDER[roleOf(p)] ?? 4, role: roleOf(p), name: p.short_name, id: p.id }))
          .sort((a, b) => a.order - b.order || (a.role < b.role ? -1 : a.role > b.role ? 1 : 0) || (a.name < b.name ? -1 : 1)),
        phaseCount: phaseCount[t],
      };
      for (const ph of ['ip', 'oop']) {
        const a = acc[t][ph];
        const avg = [...a].filter(([pid, v]) => sts.has(pid) && v[0] > 0).map(([pid, v]) => [pid, v[1] / v[0], v[2] / v[0]]);
        const frames = Math.max(0, ...[...a.values()].map((v) => v[0]));
        if (avg.length !== 10) { team[ph] = { ok: false, reason: `先発 10 人がそろわない（${avg.length} 人）`, frames }; continue; }
        const { cost, tpl, lines, ranking } = classify(avg);
        team[ph] = { ok: true, shape: tpl, cost, frames, runnerUp: ranking[1], lines: lines.map((ln) => ln.map((p) => ({ id: p[0], name: P.get(p[0]).short_name, x: +p[1].toFixed(2), y: +p[2].toFixed(2) }))) };
      }
      out.teams.push(team);
    }
    return out;
  }
  return { home, away, addFrame, result };
}

// avg: [[pid, x, y]] 10 人。後ろから詰めて、各ラインの x のばらつきが最小の型を選ぶ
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

// JSONL を 1 行ずつ渡す（文字列のチャンクの async iterable から）
export async function* jsonLines(chunks) {
  let buf = ''; const dec = new TextDecoder();
  for await (const c of chunks) {
    buf += typeof c === 'string' ? c : dec.decode(c, { stream: true }); // 多バイト文字の途中で切れても壊さない
    let k;
    while ((k = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, k); buf = buf.slice(k + 1); if (line.trim()) yield JSON.parse(line); }
  }
  if (buf.trim()) yield JSON.parse(buf);
}
