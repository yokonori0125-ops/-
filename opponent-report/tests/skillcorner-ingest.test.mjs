// SkillCorner からの自動取得（scripts/ingest-skillcorner.mjs）の結合テスト。エミュレーターの中で実行する。
// 模擬の SkillCorner API を 127.0.0.1 に立てる（tests/fixtures/skillcorner-api.mjs）。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { initializeApp, getApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { makeMatch, startMockApi, TEAM, USER, PASS, TWIN } from './fixtures/skillcorner-api.mjs';

const root = resolve(new URL('..', import.meta.url).pathname);
const PROJECT = 'demo-opponent-report';
assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'エミュレーターの中で実行してください');
initializeApp({ projectId: PROJECT }, 'sc-test');
const db = getFirestore(getApp('sc-test'));

const KLEAGUE = { id: 6001, name: 'KOR - K League 1 - 2026', competition: { id: 88, area: 'KOR', name: 'K League 1' }, season: { id: 2, name: '2026' } };
// 先発の 2 人目（背番号 2・LCB）は名簿の選手と同じ人
const names = Array.from({ length: 11 }, (_, i) => (i === 1 ? ['Min-jae', 'Kim', '1996-11-15'] : null));
const matches = [
  makeMatch({ id: 501, date: '2026-11-01', opp: 901, oppName: 'Opp A', home: true, gf: 2, ga: 1, names, comp: KLEAGUE, subs: [
    { out: 9, n: 18, role: 'CF', frame: 41000, time: '01:06:40' },
    { out: 5, n: 16, role: 'RDM', frame: 41000, time: '01:06:40' },
  ] }),
  makeMatch({ id: 502, date: '2026-11-08', opp: 902, oppName: 'Opp B', home: false, gf: 0, ga: 0, names }),
  makeMatch({ id: 503, date: '2026-11-15', opp: 903, oppName: 'Opp C', home: true, gf: 3, ga: 0, names, comp: KLEAGUE }),
];
let api;

before(async () => {
  api = await startMockApi({ matches, noEvents: [503] });
  await db.doc('teams/sc-club').set({ id: 'sc-club', name_ja: 'SC クラブ', skillcorner_team_id: TEAM });
  await db.doc('teams/sc-noid').set({ id: 'sc-noid', name_ja: '名前は日本語だけ' });
  await db.doc('teams/sc-auto').set({ id: 'sc-auto', name_ja: 'テストクラブ', name_en: 'Test Club F.C.' });
  await db.doc('teams/sc-twin').set({ id: 'sc-twin', name_ja: 'ツインシティ', name_en: 'Twin City' });
  await db.doc('people/sc-club-kim').set({ id: 'sc-club-kim', name_ja: 'キム・ミンジェ', name_en: 'Kim Min-jae', birth_date: '1996-11-15' });
  await db.doc('teams/sc-club/roster/sc-club-kim__player').set({ team_id: 'sc-club', person_id: 'sc-club-kim', role: 'player', squad_number: 2 });
  // 分析担当が手で入れた試合（SkillCorner の 502 と同じ試合。日付は現地の翌日）。保持時の形は手入力がある
  await db.doc('teams/sc-club/matches/manual-1').set({
    id: 'manual-1', team_id: 'sc-club', competition_id: 'acle-x', match_date: '2026-11-09', opponent_name: '相手B', goals_for: 0, goals_against: 0,
    shapes: { in_possession: { formation: '3-4-3', positions: {} } },
  });
});
after(async () => {
  api?.server.close();
  for (const path of ['teams/sc-club', 'teams/sc-noid', 'teams/sc-auto', 'teams/sc-twin']) await db.recursiveDelete(db.doc(path));
  for (const d of (await db.collection('people').where('sc_player_id', '>', 0).get()).docs) await d.ref.delete();
  await db.doc('skillcornerCatalog/teams').delete();
  for (const id of ['people/sc-club-kim', 'competitions/sc-88', 'competitions/sc-77']) await db.doc(id).delete();
  for (const d of (await db.collection('shapeRequests').get()).docs) await d.ref.delete();
});

const outDir = mkdtempSync(join(tmpdir(), 'sc-'));
const run = promisify(execFile); // 模擬 API はこのプロセスで動くので、同期実行にしない
// 実行の記録は公開される。--check と --process は、チーム・相手・日付・スコア・形・選手を記録に出さない
const PRIVATE = [/sc-(club|noid|auto|twin|new)/, /クラブ|ツインシティ|相手B/, /Test Club|Twin|Brand New|Opp [A-Z]/, /Player\d|P\. \d|Kim|キム/, /\d{4}-\d{2}-\d{2}/, /\b\d-\d\b/, new RegExp(`\\b(${TEAM}|50[1-3])\\b`)];
const logs = [];
async function worker(args, env = {}) {
  const out = join(outDir, `out-${Date.now()}`);
  const { stdout, stderr } = await run(process.execPath, [resolve(root, 'scripts/ingest-skillcorner.mjs'), ...args], {
    cwd: root, encoding: 'utf8',
    env: { ...process.env, GITHUB_OUTPUT: out, SKILLCORNER_API_BASE: api.base, SKILLCORNER_USERNAME: USER, SKILLCORNER_PASSWORD: PASS, ...env },
  });
  if (!args.includes('--search')) {
    logs.push(stdout + stderr);
    // スタックの行（ファイルの場所）は除いて確かめる
    const text = (stdout + stderr).split('\n').filter((l) => !/^\s+at /.test(l)).join('\n');
    for (const re of PRIVATE) assert.doesNotMatch(text, re, '公開される記録に内容が出ている');
  }
  let output = '';
  try { output = readFileSync(out, 'utf8'); } catch { /* --check 以外は書かない */ }
  return { stdout, output };
}
const request = (teamId) => db.doc(`shapeRequests/${teamId}`).set({ team_id: teamId, status: 'pending', requested_by: 'test@example.com', requested_at: Timestamp.now() });
const matchDocs = async () => new Map((await db.collection('teams/sc-club/matches').get()).docs.map((d) => [d.id, d.data()]));

test('依頼を処理して、試合を作り、手入力の試合には推定だけを足す', async () => {
  await request('sc-club');
  await request('sc-noid');
  assert.match((await worker(['--project', PROJECT, '--check'])).output, /pending=2/);
  await worker(['--project', PROJECT, '--process']);

  const req = (await db.doc('shapeRequests/sc-club').get()).data();
  assert.equal(req.status, 'done', req.message);
  assert.match(req.message, /3 試合を取り込みました（形の推定：保持時 2、非保持時 2。新規の試合 2、既存の試合に追加 1。選手 13 人、交代 2 件）/);
  assert.ok(req.warnings.some((w) => w.includes('Opp C') && w.includes('イベントデータがまだないため、形の推定を除いて登録しました')), req.warnings.join('\n'));

  const ms = await matchDocs();
  // 新規：SkillCorner の試合から作る
  const created = ms.get('sc-501');
  assert.equal(created.match_date, '2026-11-01');
  assert.equal(created.opponent_name, 'Opp A');
  assert.equal(created.venue, 'H');
  assert.equal(created.goals_for, 2);
  assert.equal(created.competition_id, 'sc-88');
  assert.equal(created.auto.created, true);
  assert.equal(created.shapes_auto.in_possession.formation, '2-4-4');
  assert.equal(created.shapes_auto.in_possession.positions.LCB, 'sc-club-kim', '名簿の選手に対応');
  assert.equal(created.shapes_auto.out_of_possession.formation, '4-4-2');
  assert.equal(created.shapes_auto.method_version, 2);
  assert.ok(created.shapes_auto.base?.formation, '基本フォーメーション（参考値）も入る');
  assert.ok(created.shapes_auto.computed_at);
  const comp = (await db.doc('competitions/sc-88').get()).data();
  assert.equal(comp.category, 'league');
  // 既存：手入力の項目はそのまま
  const manual = ms.get('manual-1');
  assert.equal(manual.sc_match_id, 502);
  assert.equal(manual.opponent_name, '相手B');
  assert.equal(manual.shapes.in_possession.formation, '3-4-3');
  assert.equal(manual.shapes_auto.in_possession.formation, '2-4-4');
  assert.equal(ms.has('sc-502'), false);
  // イベントがまだない試合は、結果だけ登録する（次回また推定を試す）
  assert.equal(ms.get('sc-503').goals_for, 3);
  assert.equal(ms.get('sc-503').shapes_auto, undefined);
  // 選手：手入力の選手はそのまま使い、ほかの選手は SkillCorner から登録する
  assert.deepEqual(created.shapes_auto.in_possession.positions.RCB, `sc-${TEAM * 100 + 2}`);
  const roster = new Map((await db.collection('teams/sc-club/roster').get()).docs.map((d) => [d.id, d.data()]));
  assert.equal(roster.size, 13, '先発 11 人（うち 1 人は手入力）と交代で入った 2 人');
  const kim = (await db.doc('people/sc-club-kim').get()).data();
  assert.deepEqual([kim.name_ja, kim.sc_player_id], ['キム・ミンジェ', TEAM * 100 + 1], '手入力の名前は変えない');
  assert.equal(roster.get('sc-club-kim__player').squad_number, 2);
  assert.equal(roster.get('sc-club-kim__player').auto.created, undefined);
  const lb = roster.get(`sc-${TEAM * 100 + 3}__player`);
  assert.deepEqual([lb.squad_number, lb.position, lb.detail_position, lb.auto.created, lb.auto.source], [4, 'DF', '左SB', true, 'skillcorner']);
  const sub = (await db.doc(`people/sc-${TEAM * 100 + 18}`).get()).data();
  assert.deepEqual([sub.name_ja, sub.name_en, sub.birth_date], [`P. ${TEAM}-18`, `First18 Player${TEAM}x18`, '2001-02-03']);
  // 交代：同時の 2 人を役割で組にする
  assert.deepEqual(created.substitutions_auto, [
    { minute: 64, out: `sc-${TEAM * 100 + 5}`, in: `sc-${TEAM * 100 + 16}` },
    { minute: 64, out: `sc-${TEAM * 100 + 9}`, in: `sc-${TEAM * 100 + 18}` },
  ]);
  const team = (await db.doc('teams/sc-club').get()).data();
  assert.deepEqual([team.name_ja, team.name_en, team.league_name, team.primary_color], ['SC クラブ', 'Test Club FC', 'K League 1', '#C8102E']);
  assert.equal(team.skillcorner_status, 'done');
  assert.ok(team.skillcorner_fetched_at);

  // ID がなく、照合に使える英字の名前もないチームは「要確認」（候補なし）
  const noid = (await db.doc('shapeRequests/sc-noid').get()).data();
  assert.equal(noid.status, 'review', noid.message);
  assert.match(noid.message, /見つかりません/);
  assert.equal((await db.doc('teams/sc-noid').get()).get('skillcorner_status'), 'review');
});

test('2 回目は取り込み済みの試合を取り直さない。管理者が直した項目は上書きしない', async () => {
  await db.doc('teams/sc-club/matches/sc-501').update({ opponent_name: '相手A（手直し）', 'auto.fields': ['match_date', 'venue', 'goals_for', 'goals_against', 'competition_id', 'season', 'round_label'] });
  await db.doc(`people/sc-${TEAM * 100 + 3}`).update({ name_ja: '左 サイド', 'auto.fields': ['name_en', 'birth_date'] });
  const before = api.calls.filter((c) => c === '/match/501/').length;
  await request('sc-club');
  await worker(['--project', PROJECT, '--process']);
  const req = (await db.doc('shapeRequests/sc-club').get()).data();
  assert.equal(req.status, 'done', req.message);
  assert.match(req.message, /1 試合を取り込みました.*取り込み済み 2。/);
  assert.equal(api.calls.filter((c) => c === '/match/501/').length, before, '取り込み済みの試合は取得しない');
  assert.equal((await matchDocs()).get('sc-501').opponent_name, '相手A（手直し）');
  assert.equal((await db.doc(`people/sc-${TEAM * 100 + 3}`).get()).get('name_ja'), '左 サイド', '直した日本語名は残る');
  assert.equal((await db.collection('teams/sc-club/roster').get()).size, 13, '選手は二重に登録しない');
});

test('ID の入力なし：チーム名から SkillCorner のチームを自動で決めて取り込む。決めきれなければ候補を出し、管理者が選ぶ', async () => {
  await request('sc-auto');
  await request('sc-twin');
  await worker(['--project', PROJECT, '--process']);

  const auto = (await db.doc('shapeRequests/sc-auto').get()).data();
  assert.equal(auto.status, 'done', auto.message);
  assert.match(auto.message, /SkillCorner のチームを「Test Club FC」（一致度 100%）に自動で決めました。3 試合を取り込みました/);
  const team = (await db.doc('teams/sc-auto').get()).data();
  assert.deepEqual([team.skillcorner_team_id, team.skillcorner_team_name, team.skillcorner_matched_by, team.skillcorner_ingested_team_id], [TEAM, 'Test Club FC', 'auto', TEAM]);
  assert.equal((await db.collection('teams/sc-auto/matches').get()).size, 3);

  const twin = (await db.doc('shapeRequests/sc-twin').get()).data();
  assert.equal(twin.status, 'review');
  assert.match(twin.message, /候補が絞りきれません/);
  assert.deepEqual(twin.candidates.map((c) => c.id).sort(), [...TWIN].sort());
  const twinTeam = (await db.doc('teams/sc-twin').get()).data();
  assert.equal(twinTeam.skillcorner_team_id, undefined, '決めきれないときは書かない');
  assert.equal(twinTeam.skillcorner_candidates.length, 2);

  // 管理者が候補から選ぶ（画面は teams/{id} に skillcorner_team_id を書いて依頼する）→ そのチームで取り込む（このチームは試合なし）
  await db.doc('teams/sc-twin').set({ skillcorner_team_id: TWIN[0], skillcorner_team_name: 'Twin City United', skillcorner_matched_by: 'admin' }, { merge: true });
  await request('sc-twin');
  await worker(['--project', PROJECT, '--process']);
  const picked = (await db.doc('shapeRequests/sc-twin').get()).data();
  assert.equal(picked.status, 'error');
  assert.match(picked.message, new RegExp(`SkillCorner に試合がありません（チーム ID ${TWIN[0]}`));
  assert.equal(picked.candidates, undefined, '処理を始めたら前回の候補は消す');
});

test('管理者が SkillCorner のチームを選び直すと、前のチームの試合を片付ける（手入力の試合は推定だけ外す）', async () => {
  await db.doc('teams/sc-club').set({ skillcorner_team_id: TWIN[1], skillcorner_team_name: 'Twin City Athletic', skillcorner_matched_by: 'admin' }, { merge: true });
  await request('sc-club');
  await worker(['--project', PROJECT, '--process']);
  const ms = await matchDocs();
  assert.deepEqual([...ms.keys()], ['manual-1'], '自動で作った試合は消える');
  const manual = ms.get('manual-1');
  assert.equal(manual.sc_match_id, undefined);
  assert.equal(manual.shapes_auto, undefined);
  assert.equal(manual.sc_players, undefined);
  assert.deepEqual((await db.collection('teams/sc-club/roster').get()).docs.map((d) => d.id), ['sc-club-kim__player'], '自動で登録した選手は名簿から消え、手入力の選手は残る');
  assert.equal(manual.shapes.in_possession.formation, '3-4-3', '手入力の形は残る');
  // 元に戻すと、取り込み直す
  await db.doc('teams/sc-club').set({ skillcorner_team_id: TEAM }, { merge: true });
  await request('sc-club');
  await worker(['--project', PROJECT, '--process']);
  assert.equal((await db.doc('shapeRequests/sc-club').get()).get('status'), 'done');
  assert.equal((await matchDocs()).size, 3);
});

test('毎晩の更新：チームが決まったチームと、まだ依頼していないチームに依頼を作る。止まった依頼は失敗にする。認証情報がなければ失敗にする', async () => {
  await db.doc('teams/sc-club').update({ skillcorner_fetched_at: Timestamp.fromMillis(Date.now() - 21 * 3_600_000) });
  await db.doc('shapeRequests/sc-noid').set({ team_id: 'sc-noid', status: 'running', started_at: Timestamp.fromMillis(Date.now() - 31 * 60_000) });
  await db.doc('teams/sc-new').set({ id: 'sc-new', name_ja: '新しいチーム', name_en: 'Brand New' });
  const { output } = await worker(['--project', PROJECT, '--check', '--refresh-stale']);
  assert.match(output, /pending=\d+/);
  const catalog = (await db.doc('skillcornerCatalog/teams').get()).data();
  assert.deepEqual(catalog.teams.find((t) => t.id === TEAM), { id: TEAM, name: 'Test Club FC', recent: true }, '登録画面の候補');
  assert.equal((await db.doc('shapeRequests/sc-club').get()).get('requested_by'), 'schedule');
  assert.equal((await db.doc('shapeRequests/sc-new').get()).get('requested_by'), 'schedule', 'まだ依頼していないチーム');
  assert.equal((await db.doc('shapeRequests/sc-auto').get()).get('status'), 'done', '取得したばかりのチームは依頼しない');
  assert.equal((await db.doc('shapeRequests/sc-noid').get()).get('status'), 'error');
  // この後の確認のため、sc-club 以外の処理待ちは片付ける
  for (const d of (await db.collection('shapeRequests').where('status', '==', 'pending').get()).docs) if (d.id !== 'sc-club') await d.ref.delete();
  await db.recursiveDelete(db.doc('teams/sc-new'));

  await worker(['--project', PROJECT, '--process'], { SKILLCORNER_USERNAME: '', SKILLCORNER_PASSWORD: '' });
  const req = (await db.doc('shapeRequests/sc-club').get()).data();
  assert.equal(req.status, 'error');
  assert.match(req.message, /401/);
});

test('公開される記録には、件数と状態だけが残る', () => {
  const all = logs.join('\n');
  assert.match(all, /== 依頼 1\/\d/);
  assert.match(all, /done: 3 試合を取り込みました（.*）。確認事項 \d+ 件/);
  assert.match(all, /review: SkillCorner のチームを自動で決められませんでした（候補 \d+ 件）/);
  assert.match(all, /error: SkillCorner API 401/);
  assert.match(all, /中断した依頼を失敗にしました: 1 件/);
  assert.match(all, /定期更新の依頼を作りました: \d+ 件/);
});

test('チーム ID の検索', async () => {
  const { stdout } = await worker(['--search', 'test club']);
  assert.match(stdout, new RegExp(`\\| ${TEAM} \\| Test Club FC \\| Test Club \\|`));
});
