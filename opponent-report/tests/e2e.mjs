// ブラウザで画面を操作し、ログイン・権限・データ投入・PPTX/PDF 出力を確かめる。
// 事前に `node scripts/build.mjs --emulator` でビルドし、Firebase エミュレーター（auth・firestore・hosting）を
// 起動しておく（npm run test:all がまとめて行う）。
//   node tests/e2e.mjs [出力先フォルダ]
import { createRequire } from 'node:module';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import { makeMatch, startMockApi, TEAM, USER as SC_USER, PASS as SC_PASS, TWIN } from './fixtures/skillcorner-api.mjs';
import { initializeApp as adminApp } from 'firebase-admin/app';
import { getFirestore as adminFirestore, Timestamp } from 'firebase-admin/firestore';

// playwright はプロジェクトの依存に含めない（環境に入っているものを使う）
process.env.FIRESTORE_EMULATOR_HOST ||= '127.0.0.1:8080';
const adb = adminFirestore(adminApp({ projectId: 'demo-opponent-report' }, 'e2e-admin'));
const { chromium } = createRequire(import.meta.url)('playwright');

const BASE = process.env.E2E_BASE || 'http://127.0.0.1:5002/';
const root = resolve(new URL('..', import.meta.url).pathname);
const outDir = resolve(process.argv[2] || 'e2e-output');
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch();
const errors = [];
async function newPage() {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/permission|Missing or insufficient/i.test(m.text())) errors.push(m.text()); });
  return page;
}
async function signIn(page, url, email) {
  await page.goto(url);
  await page.waitForFunction(() => typeof window.__testSignIn === 'function');
  await page.evaluate((e) => window.__testSignIn(e), email);
}

// Hosting の設定：セキュリティヘッダーとキャッシュ（ソースマップを載せないことはデプロイ時に確認する）
{
  const top = await fetch(BASE);
  assert.equal(top.status, 200);
  assert.equal(top.headers.get('x-frame-options'), 'DENY');
  assert.equal(top.headers.get('x-content-type-options'), 'nosniff');
  assert.match(top.headers.get('content-security-policy') || '', /frame-ancestors 'none'/);
  assert.equal(top.headers.get('cache-control'), 'no-cache');
  assert.equal((await fetch(`${BASE}js/app.js`)).headers.get('cache-control'), 'no-cache');
  const chunk = readFileSync(resolve(root, 'public/js/app.js'), 'utf8').match(/\.\/(chunk-[A-Z0-9]+\.js)/)?.[1];
  assert.ok(chunk, 'app.js が参照する chunk が見つからない');
  assert.match((await fetch(`${BASE}js/${chunk}`)).headers.get('cache-control') || '', /immutable/);
}

// 他のサイトへの埋め込み：ヘッダーが付かない GitHub Pages を想定し、ヘッダーを外しても画面側で拒否すること
{
  const page = await newPage();
  await page.route(`${BASE}**`, async (route) => {
    const res = await route.fetch();
    const headers = { ...res.headers() };
    delete headers['x-frame-options'];
    delete headers['content-security-policy'];
    await route.fulfill({ response: res, headers });
  });
  await page.setContent(`<iframe id="f" src="${BASE}" style="width:800px;height:400px"></iframe>`);
  const frame = await (await page.waitForSelector('#f')).contentFrame();
  await frame.waitForFunction(() => document.body?.textContent.includes('埋め込んで使うことはできません'));
  assert.equal(await frame.$('#btn-signin:not([hidden])'), null);
  await page.context().close();
}

// 未ログイン：ログイン画面だけが出る
{
  const page = await newPage();
  await page.goto(BASE);
  await page.waitForSelector('#gate:not([hidden]) #btn-signin:not([hidden])');
  assert.equal(await page.isVisible('#main'), false);
  await page.context().close();
}

// 契約範囲のチーム一覧（本番では取得処理が作る）
await adb.doc('skillcornerCatalog/teams').set({ teams: [{ id: TEAM, name: 'Test Club FC', recent: true }, { id: TWIN[0], name: 'Twin City United', recent: true }], updated_at: Timestamp.now() });

// オーナー：管理画面で投入・写真・メンバー追加
{
  const page = await newPage();
  await signIn(page, `${BASE}admin.html`, 'owner@example.com');
  await page.waitForSelector('#main:not([hidden])');
  await page.waitForSelector('#members tr');
  assert.ok((await page.textContent('#members')).includes('owner@example.com'));
  await page.setInputFiles('#import-file', resolve(root, 'data/demo.json'));
  await page.click('#btn-import');
  await page.waitForFunction(() => /投入しました|誤り|失敗/.test(document.querySelector('#import-log').textContent), null, { timeout: 60_000 });
  const log = await page.textContent('#import-log');
  assert.match(log, /投入しました/, log);
  // 不正な JSON は書き込まずに誤りを出す
  await page.setInputFiles('#import-file', { name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ teams: [{ id: 'x' }] })) });
  await page.click('#btn-import');
  await page.waitForFunction(() => document.querySelector('#import-log').textContent.includes('name_ja は必須'));
  // 写真の登録（監督）
  await page.waitForSelector('#people tr');
  const row = page.locator('#people tr', { hasText: 'mgr-benavides' });
  await row.locator('input[type=file]').setInputFiles(resolve(root, 'data/demo-images/mgr-benavides.png'));
  await page.waitForFunction(() => document.querySelector('#people-status').textContent.includes('写真を登録しました'));
  // 顔写真のフォルダ一括登録：ファイル名（人物 ID・氏名・背番号）から登録先を決め、確認して登録する
  {
    const dir = mkdtempSync(resolve(tmpdir(), 'photos-'));
    mkdirSync(resolve(dir, 'squad'));
    const src = (id) => resolve(root, `data/demo-images/${id}.png`);
    copyFileSync(src('p-ogawa'), resolve(dir, 'p-ogawa.png')); // 人物 ID
    copyFileSync(src('p-nakano'), resolve(dir, '中野 拓真.png')); // 氏名
    copyFileSync(src('p-silva'), resolve(dir, 'squad/04.png')); // 背番号（サブフォルダ）
    copyFileSync(src('p-mori'), resolve(dir, 'unknown.png')); // 決まらない → 手で選ぶ
    writeFileSync(resolve(dir, 'memo.txt'), 'not an image');
    await page.setInputFiles('#photo-folder', dir);
    await page.waitForFunction(() => document.querySelectorAll('#photo-plan tr').length === 4);
    const st = await page.textContent('#photo-bulk-status');
    assert.match(st, /写真 4 枚のうち 3 枚を登録します/, st);
    assert.match(st, /画像以外の 1 件は対象外/, st);
    const unknown = page.locator('#photo-plan tr', { hasText: 'unknown.png' });
    assert.equal(await unknown.locator('select').inputValue(), '');
    await unknown.locator('select').selectOption('p-mori');
    assert.match(await page.textContent('#photo-bulk-status'), /4 枚のうち 4 枚/);
    const ids = ['p-ogawa', 'p-nakano', 'p-silva', 'p-mori'];
    const before = Object.fromEntries(await Promise.all(ids.map(async (id) => [id, (await adb.doc(`people/${id}`).get()).data().photo_key])));
    await page.click('#btn-photo-bulk');
    await page.waitForFunction(() => /人の写真を登録しました|失敗/.test(document.querySelector('#photo-bulk-status').textContent), null, { timeout: 60_000 });
    assert.match(await page.textContent('#photo-bulk-status'), /^4 人の写真を登録しました$/);
    assert.equal(await page.isDisabled('#btn-photo-bulk'), true, '登録後は同じ写真を二重に登録できない');
    for (const id of ids) {
      const p = (await adb.doc(`people/${id}`).get()).data();
      assert.match(p.photo_key || '', new RegExp(`^p_${id}_`), id);
      assert.notEqual(p.photo_key, before[id], `${id} の写真が置き換わる`);
      assert.ok((await adb.doc(`photos/${p.photo_key}`).get()).exists, id);
    }
  }
  // メンバー追加
  await page.fill('#member-email', 'Viewer@Example.com');
  await page.selectOption('#member-role', 'viewer');
  await page.click('#btn-add-member');
  await page.waitForFunction(() => document.querySelector('#members').textContent.includes('viewer@example.com'));
  await page.fill('#member-email', 'admin2@example.com');
  await page.selectOption('#member-role', 'admin');
  await page.click('#btn-add-member');
  await page.waitForFunction(() => document.querySelector('#members').textContent.includes('admin2@example.com'));
  // SkillCorner：チーム名を選んで登録すると取得を依頼する（候補は契約範囲のチーム一覧）
  assert.equal(await page.locator('#sc-catalog option').count(), 2);
  await page.fill('#reg-name-en', '浦項');
  await page.click('#btn-register');
  await page.waitForFunction(() => document.querySelector('#sc-status').textContent.includes('英字の語を入れて'));
  await page.fill('#reg-name-en', 'Test Club FC');
  await page.fill('#reg-name-ja', 'テストクラブ');
  await page.click('#btn-register');
  await page.waitForFunction(() => /登録し、取得を依頼しました|できません|失敗/.test(document.querySelector('#sc-status').textContent));
  assert.match(await page.textContent('#sc-status'), /^テストクラブ を登録し、取得を依頼しました/);
  const reg = (await adb.doc('teams/test-club-fc').get()).data();
  assert.deepEqual([reg.name_ja, reg.name_en, reg.skillcorner_team_id, reg.skillcorner_team_name], ['テストクラブ', 'Test Club FC', TEAM, 'Test Club FC']);
  // 同じチームは二重に登録できない
  await page.fill('#reg-name-en', 'Test Club FC');
  await page.click('#btn-register');
  await page.waitForFunction(() => document.querySelector('#sc-status').textContent.includes('として登録済みです'));
  await page.locator('section', { has: page.locator('#btn-register') }).screenshot({ path: `${outDir}/admin-skillcorner.png` });
  await page.waitForFunction(() => document.querySelector('#sc-list tr[data-team="test-club-fc"]').textContent.includes('処理待ち'));
  await page.context().close();
}

// SkillCorner の取得処理（GitHub Actions の代わりにここで 1 回実行。API は模擬）
{
  const comp = { id: 5001, name: 'AFC - Champions League - 2025/2026', competition: { id: 77, area: 'AFC', name: 'Champions League' }, season: { id: 1, name: '2025/2026' } };
  const api = await startMockApi({ matches: [1, 2, 3].map((i) => makeMatch({ id: 700 + i, date: `2026-11-0${i}`, opp: 900 + i, oppName: `Opp ${i}`, home: i % 2 === 1, gf: i, ga: 1, comp, subs: [{ out: 9, n: 18, role: 'CF', frame: 41000, time: '01:06:40' }] })) });
  try {
    const { stdout } = await promisify(execFile)(process.execPath, [resolve(root, 'scripts/ingest-skillcorner.mjs'), '--project', 'demo-opponent-report', '--process'], {
      cwd: root, encoding: 'utf8', env: { ...process.env, SKILLCORNER_API_BASE: api.base, SKILLCORNER_USERNAME: SC_USER, SKILLCORNER_PASSWORD: SC_PASS },
    });
    assert.match(stdout, /done: 3 試合を取り込みました（.*選手 12 人、交代 3 件）/, stdout);
  } finally {
    api.server.close();
  }
}

// オーナー以外の管理者も一括投入できる（ルールの get() 回数の上限に当たらない）
{
  const page = await newPage();
  await signIn(page, `${BASE}admin.html`, 'admin2@example.com');
  await page.waitForSelector('#main:not([hidden])');
  await page.setInputFiles('#import-file', resolve(root, 'data/demo.json'));
  await page.click('#btn-import');
  await page.waitForFunction(() => /投入しました|誤り|失敗/.test(document.querySelector('#import-log').textContent), null, { timeout: 60_000 });
  const log = await page.textContent('#import-log');
  assert.match(log, /投入しました/, log);
  await page.context().close();
}

// 閲覧メンバー：レポートを出力できる。管理画面は使えない
let count;
{
  const page = await newPage();
  await signIn(page, BASE, 'viewer@example.com');
  await page.waitForSelector('.slide-frame', { timeout: 60_000 });
  assert.equal(await page.isVisible('#nav-admin'), false);
  await page.fill('#asOf', '2026-12-09');
  await page.dispatchEvent('#asOf', 'change');
  await page.fill('#matchLabel', 'ACLE ラウンド16 第1戦');
  await page.fill('#matchDate', '2027-02-17');
  await page.fill('#author', '分析担当');
  await page.check('#sec-appendix');
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('サンプル・ユナイテッド'));
  await page.waitForTimeout(800);
  count = await page.locator('.slide-frame').count();
  console.log(`preview: ${count} slides`);
  assert.ok(count >= 8, 'スライドが足りません');
  assert.notEqual(await page.inputValue('#note-system_summary'), '', 'メモの初期値が入っていません');
  await page.screenshot({ path: `${outDir}/preview.png` });

  const exportFile = async (button, ext) => {
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.click(button)]);
    const path = `${outDir}/report.${ext}`;
    await dl.saveAs(path);
    assert.match(dl.suggestedFilename(), new RegExp(`_対戦相手レポート_2026-12-09\\.${ext}$`));
    return path;
  };
  const zip = await JSZip.loadAsync(readFileSync(await exportFile('#btn-pptx', 'pptx')));
  const slideFiles = Object.keys(zip.files).filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f));
  console.log(`pptx: ${slideFiles.length} slides`);
  assert.equal(slideFiles.length, count);
  const s2 = await zip.file('ppt/slides/slide2.xml').async('string');
  assert.ok(s2.includes('直近5試合の戦績') && s2.includes('<a:tbl>'));
  const pdf = await PDFDocument.load(readFileSync(await exportFile('#btn-pdf', 'pdf')));
  console.log(`pdf: ${pdf.getPageCount()} pages`);
  assert.equal(pdf.getPageCount(), count);

  // SkillCorner から登録したチームを選ぶ（閲覧者には再取得のボタンは出ない）
  await page.selectOption('#team', 'test-club-fc');
  // SkillCorner の推定：試合と形が入り、③に推定として出る（基本フォーメーションも先発の役割からの参考値で入る）
  await page.waitForFunction(() => document.querySelector('#sc-status').textContent.includes('SkillCorner から取得済み：Test Club FC'));
  assert.equal(await page.isVisible('#btn-sc'), false);
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('形の推定（SkillCorner）基本 3・保持 3・非保持 3 試合'));
  await page.waitForTimeout(500);
  const preview = await page.textContent('#preview');
  assert.ok(preview.includes('最も多く使われた基本フォーメーション（うち推定 3試合）'), 'サマリーに推定の基本フォーメーション');
  assert.ok(preview.includes('先発選手の役割から推定した基本布陣（参考値'), '①の基本布陣に推定の脚注');
  assert.ok(preview.includes('18 P. 900-18（CF）') && preview.includes('3回'), '交代の組み合わせ');
  assert.ok(preview.includes('交代は SkillCorner の出場時間から作成'));
  assert.ok(preview.includes('選手一覧') && preview.includes('左SB'), '付録の選手一覧も SkillCorner の選手で出る');
  await page.screenshot({ path: `${outDir}/skillcorner-only.png` });
  for (const i of await page.locator('.slide-frame').all().then((x) => x.keys())) await page.locator('.slide-frame').nth(i).screenshot({ path: `${outDir}/sc-${i + 1}.png` });
  assert.ok(preview.includes('うち推定 3'), '保持時・非保持時に推定の試合数');
  assert.ok(preview.includes('守備ブロックの内訳（3試合'), '非保持時の守備ブロックの内訳');
  await page.locator('.slide-frame').last().screenshot({ path: `${outDir}/preview-skillcorner-phases.png` });
  // 推定を使わない設定にすると、形の記録がない状態になる
  await page.uncheck('#useEstimates');
  await page.waitForFunction(() => !document.querySelector('#status').textContent.includes('形の推定'));
  await page.waitForTimeout(500);
  assert.ok(!(await page.textContent('#preview')).includes('うち推定'));

  await page.goto(`${BASE}admin.html`);
  await page.waitForFunction(() => document.querySelector('#gate-msg')?.textContent.includes('管理者だけ'));
  await page.context().close();
}

// 画面はサーバーへの書き込みが終わる前に表示を変えるので、サーバー側の値がそろうまで待つ
async function waitForStatus(teamId, want) {
  let got;
  for (let i = 0; i < 50; i++) {
    got = (await adb.doc(`shapeRequests/${teamId}`).get()).get('status');
    if (got === want) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(got, want);
}

// 管理者：SkillCorner のチームを自動で決められなかったとき、レポート作成画面で候補から選ぶ（ID の入力は不要）
{
  const candidates = [{ id: TWIN[0], name: 'Twin City United', score: 0.85 }, { id: TWIN[1], name: 'Twin City Athletic', score: 0.85 }];
  await adb.doc('shapeRequests/test-club-fc').set({ team_id: 'test-club-fc', status: 'review', message: '候補が絞りきれません', candidates, requested_by: 'x', requested_at: Timestamp.now(), finished_at: Timestamp.now() });
  await adb.doc('teams/test-club-fc').set({ skillcorner_status: 'review', skillcorner_candidates: candidates }, { merge: true });
  const page = await newPage();
  await signIn(page, `${BASE}?team=test-club-fc`, 'admin2@example.com');
  await page.waitForFunction(() => document.querySelector('#sc-status').textContent.includes('候補から選ぶか'));
  assert.equal(await page.isVisible('#sc-pick'), true);
  await page.selectOption('#sc-candidates', String(TWIN[1]));
  await page.click('#btn-sc-pick');
  await page.waitForFunction(() => document.querySelector('#sc-status').textContent.includes('取得を待っています'));
  const team = (await adb.doc('teams/test-club-fc').get()).data();
  assert.deepEqual([team.skillcorner_team_id, team.skillcorner_team_name, team.skillcorner_matched_by], [TWIN[1], 'Twin City Athletic', 'admin']);
  await waitForStatus('test-club-fc', 'pending');
  await page.context().close();
}

// 管理者：英字のチーム名がなく候補も出ないとき、レポート作成画面で英字名を入れて照合し直す
{
  await adb.doc('shapeRequests/test-club-fc').set({ team_id: 'test-club-fc', status: 'review', message: 'SkillCorner のチームを自動で決められませんでした：英字のチーム名が登録されていません', candidates: [], requested_by: 'x', requested_at: Timestamp.now(), finished_at: Timestamp.now() });
  await adb.doc('teams/test-club-fc').set({ skillcorner_status: 'review', skillcorner_candidates: [] }, { merge: true });
  const page = await newPage();
  await signIn(page, `${BASE}?team=test-club-fc`, 'admin2@example.com');
  await page.waitForFunction(() => document.querySelector('#sc-status').textContent.includes('英字のチーム名が登録されていません'));
  assert.equal(await page.isVisible('#sc-name-en'), true, '英字名の入力欄');
  assert.equal(await page.isVisible('#sc-candidates'), false, '候補がなければ選択欄は出さない');
  await page.fill('#sc-name-en', '1');
  await page.click('#btn-sc-name');
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('英字の語を入れて'));
  await page.fill('#sc-name-en', '  Twin City  Athletic ');
  await page.click('#btn-sc-name');
  await page.waitForFunction(() => document.querySelector('#sc-status').textContent.includes('取得を待っています'));
  const team = (await adb.doc('teams/test-club-fc').get()).data();
  assert.equal(team.name_en, 'Twin City Athletic');
  assert.deepEqual([team.skillcorner_team_id, team.skillcorner_matched_by, team.skillcorner_status], [undefined, undefined, undefined], '決まっていたチームを外して照合し直す');
  await waitForStatus('test-club-fc', 'pending');
  await page.context().close();
}

// 登録されていないアカウント：使えない
{
  const page = await newPage();
  await signIn(page, BASE, 'stranger@example.com');
  await page.waitForFunction(() => document.querySelector('#gate-msg')?.textContent.includes('登録されていません'));
  assert.equal(await page.isVisible('#main'), false);
  await page.context().close();
}

assert.deepEqual(errors, [], `ブラウザでエラー: ${errors.join('\n')}`);
await browser.close();
console.log(`ok — 出力: ${outDir}`);
