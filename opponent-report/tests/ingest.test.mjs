// 公式サイトからの自動取得（scripts/ingest-official.mjs）の結合テスト。エミュレーターの中で実行する。
// 模擬のクラブサイトを 127.0.0.1 に立て、Claude の代わりに tests/fixtures/fake-extractor.mjs を使う。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';

const root = resolve(new URL('..', import.meta.url).pathname);
const PROJECT = 'demo-opponent-report';
assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'エミュレーターの中で実行してください');
initializeApp({ projectId: PROJECT }, 'ingest-test');
const db = getFirestore((await import('firebase-admin/app')).getApp('ingest-test'));

let players = 12;
let server;
let base;
const png = await sharp({ create: { width: 240, height: 300, channels: 3, background: '#3366aa' } }).png().toBuffer();
const tiny = await sharp({ create: { width: 20, height: 20, channels: 3, background: '#000' } }).png().toBuffer();

before(async () => {
  server = createServer((req, res) => {
    const html = (body) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><html><head><title>Fake Club</title></head><body>${body}</body></html>`); };
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/robots.txt') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('User-agent: *\nDisallow: /private\n'); }
    if (u.pathname === '/') return html('<img src="/img/crest.png" alt="crest"><a href="/squad">選手一覧</a> <a href="/staff">スタッフ</a> <a href="/private/x">非公開</a> <a href="/news/1">選手のニュース</a> <a href="https://outside.example/squad">選手一覧（外部）</a>');
    if (u.pathname === '/squad') {
      const items = Array.from({ length: players }, (_, i) => `<li>P#${i + 1}|Player ${String.fromCharCode(65 + i)}|選手${i + 1}|${['GK', 'DF', 'MF', 'FW'][i % 4]} <img src="/img/${i === 3 ? 'tiny' : `p${i}`}.png" alt="選手${i + 1}"></li>`).join('');
      return html(`<ul>${items}</ul>`);
    }
    if (u.pathname === '/staff') return html('<p>M|Coach Fake|フェイク監督</p>');
    if (u.pathname.startsWith('/img/')) { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(u.pathname === '/img/tiny.png' ? tiny : png); }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/`;
  await db.doc('teams/fake-club').set({ id: 'fake-club', name_ja: '手入力クラブ', official_url: base });
  await db.doc('teams/no-url').set({ id: 'no-url', name_ja: 'URL なし' });
});
after(async () => {
  server?.close();
  // 後に続く E2E に影響しないよう片付ける
  for (const path of ['teams/fake-club', 'teams/no-url']) await db.recursiveDelete(db.doc(path));
  for (const d of (await db.collection('people').where('id', '>=', 'fake-club-').where('id', '<', 'fake-club.').get()).docs) await d.ref.delete();
  for (const d of (await db.collection('ingestRequests').get()).docs) await d.ref.delete();
  for (const d of (await db.collection('photos').get()).docs) if (/^[pt]_fake-club/.test(d.id)) await d.ref.delete();
});

const outDir = mkdtempSync(join(tmpdir(), 'ingest-'));
// 模擬サイトはこのプロセスで動くので、同期実行（execFileSync）にしない
const run = promisify(execFile);
async function worker(...args) {
  const out = join(outDir, `out-${Date.now()}`);
  const { stdout } = await run(process.execPath, [resolve(root, 'scripts/ingest-official.mjs'), '--project', PROJECT, ...args], {
    cwd: root, env: { ...process.env, GITHUB_OUTPUT: out, ANTHROPIC_API_KEY: '', GEMINI_API_KEY: '' }, encoding: 'utf8',
  });
  let output = '';
  try { output = readFileSync(out, 'utf8'); } catch { /* --check 以外は書かない */ }
  return { stdout, output };
}
const fake = ['--fake-extractor', 'tests/fixtures/fake-extractor.mjs', '--allow-private'];
const request = (teamId, extra = {}) => db.doc(`ingestRequests/${teamId}`).set({ team_id: teamId, status: 'pending', requested_by: 'test@example.com', requested_at: Timestamp.now(), ...extra });
const roster = async () => (await db.collection('teams/fake-club/roster').get()).docs.map((d) => d.data());

test('取得依頼を処理して、チーム・選手・監督・写真を登録する', async () => {
  await request('fake-club');
  await request('no-url');
  assert.match((await worker('--check')).output, /pending=2/);
  await worker('--process', ...fake);

  const req = (await db.doc('ingestRequests/fake-club').get()).data();
  assert.equal(req.status, 'done', req.message);
  assert.match(req.message, /選手 12 人、スタッフ 1 人/);
  assert.ok(req.warnings.some((w) => w.includes('写真を取得できませんでした') && w.includes('小さすぎ')), '小さすぎる画像は警告');
  assert.deepEqual(req.pages, [`${base}squad`, `${base}staff`, base], '規則で選んだページだけを読む（外部・ニュース・robots.txt で禁止のページは読まない）');
  assert.equal(req.usage.provider, 'fake');
  assert.equal(req.force, undefined);

  const team = (await db.doc('teams/fake-club').get()).data();
  assert.equal(team.name_ja, '手入力クラブ', '手で入れた名前は上書きしない');
  assert.equal(team.name_en, 'Fake Club FC');
  assert.equal(team.primary_color, '#123456');
  assert.equal(team.official_status, 'done');
  assert.ok(team.official_fetched_at);
  assert.ok(team.auto.fields.includes('name_en') && !team.auto.fields.includes('name_ja'));
  assert.ok(team.logo_key);
  const logo = (await db.doc(`photos/${team.logo_key}`).get()).data();
  assert.equal(logo.mime, 'image/png');

  const r = await roster();
  assert.equal(r.filter((m) => m.role === 'player').length, 12);
  assert.equal(r.filter((m) => m.role === 'manager').length, 1);
  const pa = (await db.doc('people/fake-club-player-a').get()).data();
  assert.equal(pa.name_ja, '選手1');
  assert.equal(pa.birth_date, '2001-02-03');
  const photo = (await db.doc(`photos/${pa.photo_key}`).get()).data();
  assert.equal(photo.mime, 'image/jpeg');
  assert.ok(photo.data.length < 900_000);

  const err = (await db.doc('ingestRequests/no-url').get()).data();
  assert.equal(err.status, 'error');
  assert.match(err.message, /公式サイトの URL が登録されていません/);
});

test('選手が急に減ったら要確認にして書き込まない。確認して反映すると退団扱いにする', async () => {
  // 管理者が手で直した項目は、以後の自動取得で上書きしない
  await db.doc('people/fake-club-player-a').update({ name_ja: '手直しした名前', 'auto.fields': ['name_en', 'birth_date', 'nationality', 'photo_key'] });
  players = 5;
  await request('fake-club');
  await worker('--process', ...fake);
  let req = (await db.doc('ingestRequests/fake-club').get()).data();
  assert.equal(req.status, 'review', req.message);
  assert.match(req.message, /選手が 5 人しか取れませんでした/);
  assert.equal((await db.doc('teams/fake-club').get()).get('official_status'), 'review');
  assert.equal((await roster()).filter((m) => m.role === 'player' && !m.end_date).length, 12);

  await request('fake-club', { force: true });
  await worker('--process', ...fake);
  req = (await db.doc('ingestRequests/fake-club').get()).data();
  assert.equal(req.status, 'done', req.message);
  assert.match(req.message, /7 人を退団扱い/);
  const r = await roster();
  assert.equal(r.filter((m) => m.role === 'player' && !m.end_date).length, 5);
  assert.equal(r.filter((m) => m.role === 'player' && m.end_date).length, 7);
  assert.equal((await db.doc('people/fake-club-player-a').get()).get('name_ja'), '手直しした名前');
});

test('毎晩の更新：古くなったチームに依頼を作る。止まった依頼は失敗にする', async () => {
  await db.doc('teams/fake-club').update({ official_fetched_at: Timestamp.fromMillis(Date.now() - 8 * 86_400_000) });
  await db.doc('ingestRequests/no-url').set({ team_id: 'no-url', status: 'running', started_at: Timestamp.fromMillis(Date.now() - 31 * 60_000) });
  const { output } = await worker('--check', '--refresh-stale');
  assert.match(output, /pending=1/);
  const req = (await db.doc('ingestRequests/fake-club').get()).data();
  assert.equal(req.status, 'pending');
  assert.equal(req.requested_by, 'schedule');
  assert.equal((await db.doc('ingestRequests/no-url').get()).get('status'), 'error');

  // API キーがなければ、分かるメッセージで失敗にする
  await worker('--process');
  assert.match((await db.doc('ingestRequests/fake-club').get()).get('message'), /GEMINI_API_KEY/);
});
