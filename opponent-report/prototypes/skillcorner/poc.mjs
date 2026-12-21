// SkillCorner API の PoC。応答は .cache/api/ に保存し（リポジトリには入れない）、要点を表で出す
//   node poc.mjs editions                  … 契約で使える大会（user=true）と、権限の区分ごとの件数
//   node poc.mjs teams <検索語>             … チーム ID を探す
//   node poc.mjs matches <チームID> [件数]   … 直近の試合：結果、先発と役割、交代、監督、データ収集の品質
//   node poc.mjs estimate <チームID> [件数]  … 保持時・非保持時の形（トラッキングなし。先に node opendata.mjs truth が必要）
//   node poc.mjs tracking <チームID> [件数]  … 試作と同じトラッキングによる推定（tracking の権限が必要）
// 認証：クラウド環境では Network secret（skillcorner.com の Basic 認証）と NODE_USE_ENV_PROXY=1、
// 手元のコンピューターでは環境変数 SKILLCORNER_USERNAME・SKILLCORNER_PASSWORD（api.mjs を参照）
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { get, getAll } from './api.mjs';
import { createShapeEstimator, parseCsv, jsonLines } from './shapes.mjs';
import { buildRolePrior, inPossessionShape, outOfPossessionStructure } from './estimate.mjs';
import { loadCases, roleSamples } from './opendata.mjs';

const OUT = fileURLToPath(new URL('./.cache/api/', import.meta.url)); mkdirSync(OUT, { recursive: true });
const save = (name, d) => writeFileSync(OUT + name, typeof d === 'string' ? d : JSON.stringify(d, null, 1));
const cached = async (name, fn) => { if (existsSync(OUT + name)) return JSON.parse(readFileSync(OUT + name, 'utf8')); const d = await fn(); save(name, d); return d; };
const cachedText = async (name, fn) => { if (existsSync(OUT + name)) return readFileSync(OUT + name, 'utf8'); const d = await fn(); save(name, d); return d; };
const table = (rows, cols) => {
  console.log('| ' + cols.join(' | ') + ' |'); console.log('|' + cols.map(() => ' --- |').join(''));
  for (const r of rows) console.log('| ' + cols.map((c) => String(r[c] ?? '').replace(/\|/g, '/')).join(' | ') + ' |');
};
const pct = (x) => `${Math.round(x * 100)}%`;
const [cmd, a1, a2] = process.argv.slice(2);

// ACLE は API では「AFC - Champions League」（2024/25 以降）
const TAGS = [
  ['ACLE', (e) => /^AFC - Champions League - /.test(e.name)],
  ['ACL2', (e) => /Champions League Two/.test(e.name)],
  ['J1', (e) => e.competition?.area === 'JPN' && /J1/.test(e.name)],
];

if (cmd === 'editions') {
  const all = await getAll('/competition_editions/', { user: true }); save('editions_user.json', all);
  const counts = {};
  for (const c of ['all', 'physical', 'tracking', 'gi_in_possession', 'gi_out_of_possession']) counts[c] = new Set((await getAll('/competition_editions/', { user: true, component_permission_for: c })).map((e) => e.id));
  console.log('権限の区分ごとの件数：', Object.entries(counts).map(([k, v]) => `${k} ${v.size}`).join('、 '));
  table(all.map((e) => ({ id: e.id, name: e.name, area: e.competition?.area, tracking: counts.tracking.has(e.id) ? '可' : '—', tag: TAGS.filter(([, f]) => f(e)).map(([k]) => k).join(',') }))
    .sort((a, b) => (a.area + a.name).localeCompare(b.area + b.name)), ['id', 'name', 'area', 'tracking', 'tag']);
} else if (cmd === 'teams') {
  const d = await getAll('/teams/', { search: a1 });
  table(d.map((t) => ({ id: t.id, name: t.name, short: t.short_name, acronym: t.acronym })), ['id', 'name', 'short', 'acronym']);
} else if (['matches', 'estimate', 'tracking'].includes(cmd)) {
  const team = Number(a1), n = Number(a2 || 10);
  const ms = await cached(`matches_team${team}.json`, () => getAll('/matches/', { team, user: true }));
  const recent = ms.filter((m) => Date.parse(m.date_time) < Date.now()).sort((a, b) => Date.parse(b.date_time) - Date.parse(a.date_time)).slice(0, n);
  console.log(`team=${team}：一覧 ${ms.length} 試合、直近 ${recent.length} 試合を使う`);
  const rows = [];
  for (const mm of recent) {
    const m = await cached(`match_${mm.id}.json`, () => get(`/match/${mm.id}/`));
    const dc = await cached(`match_${mm.id}_dc.json`, () => get(`/match/${mm.id}/data_collection/`).catch((e) => ({ error: e.message })));
    rows.push({ m, dc });
  }
  if (cmd === 'matches') matchReport(team, rows);
  else if (cmd === 'estimate') await estimate(team, rows);
  else await trackingShapes(team, rows);
} else {
  console.log('使い方は先頭のコメントを参照'); process.exit(1);
}

function view(team, m) {
  const isHome = m.home_team.id === team;
  const gf = isHome ? m.home_team_score : m.away_team_score, ga = isHome ? m.away_team_score : m.home_team_score;
  const coach = isHome ? m.home_team_coach : m.away_team_coach;
  const ps = m.players.filter((p) => p.team_id === team);
  return { isHome, opp: (isHome ? m.away_team : m.home_team).short_name, gf, ga, res: gf == null ? '—' : gf > ga ? '勝' : gf < ga ? '負' : '分', coach, ps };
}

// 交代の対応：退いた時刻（end_time）と入った時刻（start_time）の差が 60 秒以内で、役割が同じ選手を優先して 1 対 1 で組む
function substitutions(m, team) {
  const sec = (t) => t.split(':').reduce((a, v) => a * 60 + Number(v), 0);
  const last = Math.max(...m.match_periods.map((x) => x.end_frame));
  const ps = m.players.filter((p) => p.team_id === team);
  const outs = ps.filter((p) => p.end_time && p.playing_time?.total?.end_frame < last - 5);
  const used = new Set();
  return ps.filter((p) => p.start_time && p.start_time !== '00:00:00').sort((a, b) => a.start_time.localeCompare(b.start_time)).map((p) => {
    const role = p.player_role?.acronym;
    const c = outs.filter((q) => q.id !== p.id && !used.has(q.id) && Math.abs(sec(q.end_time) - sec(p.start_time)) <= 60)
      .sort((a, b) => (b.player_role?.acronym === role) - (a.player_role?.acronym === role) || Math.abs(sec(a.end_time) - sec(p.start_time)) - Math.abs(sec(b.end_time) - sec(p.start_time)));
    if (c[0]) used.add(c[0].id);
    return { time: p.start_time, out: c[0]?.short_name ?? '?', in: p.short_name, role };
  });
}

function matchReport(team, rows) {
  console.log('\n### 試合と結果');
  table(rows.map(({ m }) => { const v = view(team, m); return {
    id: m.id, date: m.date_time?.slice(0, 10), comp: m.competition_edition?.name, round: m.competition_round?.name, venue: v.isHome ? 'H' : 'A', opp: v.opp,
    score: `${v.gf ?? '-'}-${v.ga ?? '-'}`, res: v.res, coach: v.coach ? `${v.coach.first_name ?? ''} ${v.coach.last_name ?? ''}`.trim() : '（なし）',
  }; }), ['id', 'date', 'comp', 'round', 'venue', 'opp', 'score', 'res', 'coach']);
  console.log('\n### 先発（SkillCorner の役割）と交代');
  table(rows.map(({ m }) => { const v = view(team, m); return {
    id: m.id, lineup: v.ps.filter((p) => p.start_time === '00:00:00').map((p) => `${p.player_role?.acronym}:${p.short_name}`).join(' '),
    subs: substitutions(m, team).map((s) => `${s.time.slice(0, 5)} ${s.out}→${s.in}(${s.role})`).join('、 '),
    red: m.players.filter((p) => p.red_card).map((p) => `${p.short_name}${p.team_id === team ? '' : '（相手）'}`).join(' '),
  }; }), ['id', 'lineup', 'subs', 'red']);
  console.log('\n### データ収集の品質（/data_collection/）');
  table(rows.map(({ m, dc }) => ({ id: m.id, status: dc.status, video: dc.video_feed_type, tracking_q: `${dc.tracking_extra_v3_players_quality_index}/${dc.tracking_extra_v3_ball_quality_index}`,
    physical_q: dc.physical_v4_0_quality_index, de_v3: dc.dynamic_events_v3_check, gi_v2: dc.metrics_gi_v2_check, error: dc.error })), ['id', 'status', 'video', 'tracking_q', 'physical_q', 'de_v3', 'gi_v2', 'error']);
}

async function estimate(team, rows) {
  const prior = buildRolePrior(roleSamples(loadCases(), 'ip')); // Open Data の正解から学習した、役割ごとの保持時の平均位置
  const out = []; const total = {}; let moments = 0; const back = {};
  for (const { m } of rows) {
    const events = parseCsv(await cachedText(`de_${m.id}.csv`, async () => (await get(`/match/${m.id}/dynamic_events/`, { file_format: 'csv' }, { raw: true })).text()));
    const ip = inPossessionShape(m, events, team, prior);
    const oop = outOfPossessionStructure(m, events, team);
    moments += oop.moments; for (const d of oop.dist) { total[d.shape] = (total[d.shape] || 0) + d.count; back[d.shape[0]] = (back[d.shape[0]] || 0) + d.count; }
    const name = new Map(m.players.map((p) => [p.id, `${p.short_name}(${p.player_role?.acronym})`]));
    out.push({ date: m.date_time.slice(0, 10), opp: view(team, m).opp,
      ip: ip.ok ? `${ip.shape}（次点 ${ip.runnerUp.tpl}、+${(ip.runnerUp.cost - ip.cost).toFixed(1)}）` : ip.reason,
      oop: `${oop.dist.slice(0, 3).map((d) => `${d.shape} ${pct(d.share)}`).join('、 ')}（${oop.moments} 瞬間）`,
      lines: ip.ok ? ip.lines.map((ln) => ln.map((p) => name.get(p[0])).join('・')).join(' / ') : '', sub: ip.substituted?.join(',') });
  }
  console.log('\n### 保持時（役割＋イベント位置）と非保持時（SkillCorner の守備ブロック）');
  table(out, ['date', 'opp', 'ip', 'oop']);
  const ipc = {}; out.forEach((r) => { const s = r.ip.split('（')[0]; ipc[s] = (ipc[s] || 0) + 1; });
  console.log('\n保持時の内訳：', Object.entries(ipc).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}×${v}`).join('、 '));
  console.log(`非保持時（全 ${moments} 瞬間）：`, Object.entries(total).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => `${k} ${pct(v / moments)}`).join('、 '));
  console.log('非保持時の最終ライン：', Object.entries(back).sort().map(([k, v]) => `${k} 人 ${pct(v / moments)}`).join('、 '));
  const subd = [...new Set(out.flatMap((r) => (r.sub ? r.sub.split(',') : [])))]; if (subd.length) console.log('近い役割で代用した役割：', subd.join(', '));
  console.log('\n### 保持時のライン（後ろ→前、左→右）'); table(out, ['date', 'lines']);
}

async function trackingShapes(team, rows) {
  const out = [];
  for (const { m } of rows) {
    try {
      const csv = await cachedText(`phases_${m.id}.csv`, async () => (await get(`/match/${m.id}/dynamic_events/phases_of_play/`, { file_format: 'csv' }, { raw: true })).text());
      const est = createShapeEstimator(m, parseCsv(csv));
      const body = (await get(`/match/${m.id}/tracking/`, { file_format: 'jsonl' }, { raw: true })).body;
      for await (const fr of jsonLines(Readable.fromWeb(body))) est.addFrame(fr); // 保存せずに流しながら集計
      const t = est.result().teams.find((x) => x.id === team);
      out.push({ date: m.date_time.slice(0, 10), opp: view(team, m).opp, ip: t.ip.shape ?? t.ip.reason, oop: t.oop.shape ?? t.oop.reason });
    } catch (e) { out.push({ date: m.date_time.slice(0, 10), opp: view(team, m).opp, ip: e.message.slice(0, 80) }); }
  }
  table(out, ['date', 'opp', 'ip', 'oop']);
}
