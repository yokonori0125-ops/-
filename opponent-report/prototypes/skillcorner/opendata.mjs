// SkillCorner Open Data（GitHub）を使う検証
//   node opendata.mjs truth    … 全試合の試合・局面・イベントを .cache/opendata/ に保存し、トラッキング（保存しない）から正解を作る
//   node opendata.mjs compare  … 正解と各方法を 1 試合を除く交差検証で比べる（README の表を再現）
//   node opendata.mjs prior    … 全試合の正解から役割ごとの保持時・非保持時の平均位置を作り、本番用の data/skillcorner-role-prior.json・skillcorner-role-prior-base.json に書く
// 取得したデータはリポジトリに入れない（.cache/ は .gitignore 済み）
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createShapeEstimator, parseCsv, jsonLines, classify } from './shapes.mjs';
import { eventPositions, buildRolePrior, rolePositions, inPossessionShape, outOfPossessionStructure, xStd, ALPHA } from './estimate.mjs';

const RAW = 'https://raw.githubusercontent.com/SkillCorner/opendata/master/data';
const MEDIA = 'https://media.githubusercontent.com/media/SkillCorner/opendata/master/data';
export const OD_DIR = fileURLToPath(new URL('./.cache/opendata/', import.meta.url)); // 日本語や空白を含むパスでも壊さない

async function text(u) { const r = await fetch(u); if (!r.ok) throw new Error(`${r.status} ${u}`); return r.text(); }

export async function buildTruth() {
  mkdirSync(OD_DIR, { recursive: true });
  const matches = JSON.parse(await text(`${RAW}/matches.json`));
  for (const { id } of matches) {
    const out = `${OD_DIR}${id}_truth.json`; if (existsSync(out)) { console.log(id, '取得済み'); continue; }
    const base = `${RAW}/matches/${id}/${id}`;
    const m = JSON.parse(await text(`${base}_match.json`));
    const phases = await text(`${base}_phases_of_play.csv`);
    writeFileSync(`${OD_DIR}${id}_match.json`, JSON.stringify(m));
    writeFileSync(`${OD_DIR}${id}_phases_of_play.csv`, phases);
    writeFileSync(`${OD_DIR}${id}_dynamic_events.csv`, await text(`${base}_dynamic_events.csv`));
    const est = createShapeEstimator(m, parseCsv(phases));
    const r = await fetch(`${MEDIA}/matches/${id}/${id}_tracking_extrapolated.jsonl`); if (!r.ok) throw new Error(`${r.status} tracking ${id}`);
    for await (const fr of jsonLines(Readable.fromWeb(r.body))) est.addFrame(fr);
    const res = est.result(); writeFileSync(out, JSON.stringify(res));
    console.log(id, res.teams.map((t) => `${t.name}: ${t.ip.shape ?? t.ip.reason} / ${t.oop.shape ?? t.oop.reason}`).join(' | '));
  }
}

// 正解の読み込み。[{ id, match, events, team, name, truth: { ip, oop } }]
export function loadCases() {
  if (!existsSync(OD_DIR)) throw new Error('先に node opendata.mjs truth を実行してください');
  const out = [];
  for (const f of readdirSync(OD_DIR).filter((f) => f.endsWith('_truth.json'))) {
    const id = f.split('_')[0];
    const match = JSON.parse(readFileSync(`${OD_DIR}${id}_match.json`, 'utf8'));
    const events = parseCsv(readFileSync(`${OD_DIR}${id}_dynamic_events.csv`, 'utf8'));
    for (const t of JSON.parse(readFileSync(OD_DIR + f, 'utf8')).teams) out.push({ id, match, events, team: t.id, name: t.name, truth: { ip: t.ip, oop: t.oop } });
  }
  return out;
}

// 正解（保持時）から、役割ごとの平均位置の学習用サンプルを作る
export function roleSamples(cases, ph = 'ip') {
  const s = [];
  for (const c of cases) {
    if (!c.truth[ph].ok) continue;
    const role = new Map(c.match.players.map((p) => [p.id, p.player_role?.acronym]));
    for (const p of c.truth[ph].lines.flat()) s.push({ role: role.get(p.id), x: p.x, y: p.y });
  }
  return s;
}

const lineMap = (lines) => new Map(lines.flatMap((ln, k) => ln.map((p) => [Array.isArray(p) ? p[0] : p.id, k])));
function pairAgreement(a, b) { const ids = [...a.keys()]; let ag = 0, n = 0; for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) { n++; ag += (a.get(ids[i]) === a.get(ids[j])) === (b.get(ids[i]) === b.get(ids[j])); } return ag / n; }
const mode = (a) => { const c = {}; a.forEach((x) => (c[x] = (c[x] || 0) + 1)); return Object.entries(c).sort((p, q) => q[1] - p[1])[0][0]; };

function compare() {
  const cases = loadCases();
  const cv = (ph, predict) => {
    const cs = cases.filter((c) => c.truth[ph].ok); let hit = 0, back = 0, ag = 0, n = 0;
    for (const c of cs) {
      const train = cases.filter((q) => q.id !== c.id); // 1 試合を除いて学習
      const p = predict(c, train); if (!p) continue;
      n++; const T = c.truth[ph];
      if (p.tpl === T.shape) hit++; if (p.tpl.split('-')[0] === T.shape.split('-')[0]) back++;
      if (p.lines) ag += pairAgreement(lineMap(p.lines), lineMap(T.lines));
    }
    return `${hit}/${cs.length}（${Math.round((100 * hit) / cs.length)}%） | ${back} | ${ag ? (ag / n).toFixed(2) : '—'}`;
  };
  const ev = (ph) => (c) => { const e = eventPositions(c.match, c.events, c.team, ph); return e && classify(e.pts); };
  const role = (ph) => (c, train) => { const r = rolePositions(c.match, c.team, buildRolePrior(roleSamples(train, ph))); return r && classify(r); };
  const hybrid = (a) => (c, train) => { const r = inPossessionShape(c.match, c.events, c.team, buildRolePrior(roleSamples(train, 'ip')), { alpha: a }); return r.ok && { tpl: r.shape, lines: r.lines }; };
  console.log(`件数：${cases.length} チーム × 保持時・非保持時`);
  console.log('\n保持時\n| 方法 | 型の一致 | 最終ライン人数の一致 | ライン分けの一致度 |\n| --- | --- | --- | --- |');
  console.log(`| 最頻の型 | ${cv('ip', (c, tr) => ({ tpl: mode(tr.map((q) => q.truth.ip.shape)) }))} |`);
  console.log(`| イベント位置だけ | ${cv('ip', ev('ip'))} |`);
  console.log(`| 役割の平均位置だけ | ${cv('ip', role('ip'))} |`);
  for (const a of [0.6, 0.7, ALPHA, 0.9]) console.log(`| 役割 ${(1 - a).toFixed(1)} ＋ イベント ${a} | ${cv('ip', hybrid(a))} |`);
  console.log('\n非保持時\n| 方法 | 型の一致 | 最終ライン人数の一致 | ライン分けの一致度 |\n| --- | --- | --- | --- |');
  console.log(`| 最頻の型 | ${cv('oop', (c, tr) => ({ tpl: mode(tr.map((q) => q.truth.oop.shape)) }))} |`);
  console.log(`| イベント位置だけ | ${cv('oop', ev('oop'))} |`);
  console.log(`| 役割の平均位置だけ | ${cv('oop', role('oop'))} |`);
  console.log(`| defensive_structure の最頻値 | ${cv('oop', (c) => { const d = outOfPossessionStructure(c.match, c.events, c.team); return d.dist[0] && { tpl: d.dist[0].shape }; })} |`);
}

// 本番の取得処理（scripts/ingest-skillcorner.mjs）が使う、役割ごとの平均位置（重心からの相対、m）
//   保持時（data/skillcorner-role-prior.json）：保持時の形の推定に使う
//   非保持時（data/skillcorner-role-prior-base.json）：基本フォーメーション（参考値）の推定に使う
function writePrior() {
  const cases = loadCases();
  const matches = new Set(cases.map((c) => c.id)).size;
  for (const [ph, file, what] of [['ip', 'skillcorner-role-prior.json', '保持時'], ['oop', 'skillcorner-role-prior-base.json', '非保持時']]) {
    const prior = buildRolePrior(roleSamples(cases, ph));
    const roles = Object.fromEntries([...prior].sort((a, b) => a[0].localeCompare(b[0])).map(([r, [n, x, y]]) => [r, [n, +x.toFixed(4), +y.toFixed(4)]]));
    const out = fileURLToPath(new URL(`../../data/${file}`, import.meta.url));
    writeFileSync(out, JSON.stringify({
      note: `SkillCorner Open Data の試合を、トラッキングによる推定（prototypes/skillcorner/shapes.mjs）で正解づけし、役割ごとの${what}の平均位置を集計したもの。値は [件数, x の合計, y の合計]（重心からの相対、m、+x が攻撃方向、+y が左）。node prototypes/skillcorner/opendata.mjs prior で作り直せる`,
      source: 'https://github.com/SkillCorner/opendata', matches, roles,
    }, null, 1) + '\n');
    console.log(`${out} に ${Object.keys(roles).length} 役割（${matches} 試合）を書きました`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) { // 直接実行されたときだけ（poc.mjs からの import では動かさない）
  const cmd = process.argv[2];
  if (cmd === 'truth') await buildTruth();
  else if (cmd === 'compare') compare();
  else if (cmd === 'prior') writePrior();
  else { console.log('使い方：node opendata.mjs truth | compare | prior'); process.exit(1); }
}
