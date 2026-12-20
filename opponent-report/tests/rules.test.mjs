// Firestore セキュリティルールのテスト（エミュレーター上で実行）
//   npm run test:rules
import { test, before, after, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, setDoc, deleteDoc, collection, writeBatch, serverTimestamp, Timestamp } from 'firebase/firestore';

const OWNER = 'owner@example.com';
let env;

const user = (email, { verified = true, provider = 'google.com' } = {}) =>
  env.authenticatedContext(email, { email, email_verified: verified, firebase: { sign_in_provider: provider } }).firestore();

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-rules-test',
    firestore: { rules: readFileSync(new URL('../build/firestore.rules', import.meta.url), 'utf8'), host: '127.0.0.1', port: 8080 },
  });
});
after(() => env.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'members/viewer@example.com'), { role: 'viewer' });
    await setDoc(doc(db, 'members/admin@example.com'), { role: 'admin' });
    await setDoc(doc(db, 'teams/t1'), { id: 't1', name_ja: 'T' });
    await setDoc(doc(db, 'teams/t1/matches/m1'), { id: 'm1', match_date: '2026-01-01' });
    await setDoc(doc(db, 'people/p1'), { id: 'p1', name_ja: 'P' });
    await setDoc(doc(db, 'photos/k1'), { mime: 'image/png', data: 'AAAA' });
  });
});

test('未ログイン・未登録・確認前・Google 以外は何も読めない', async () => {
  await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'teams/t1')));
  await assertFails(getDoc(doc(user('stranger@example.com'), 'teams/t1')));
  await assertFails(getDoc(doc(user('viewer@example.com', { verified: false }), 'teams/t1')));
  await assertFails(getDoc(doc(user('viewer@example.com', { provider: 'password' }), 'teams/t1')));
  await assertFails(getDoc(doc(user('stranger@example.com'), 'photos/k1')));
});

test('未登録の人は自分を登録できない（自分の文書の有無は確かめられる）', async () => {
  const db = user('stranger@example.com');
  await assertSucceeds(getDoc(doc(db, 'members/stranger@example.com')));
  await assertFails(setDoc(doc(db, 'members/stranger@example.com'), { role: 'admin' }));
});

test('閲覧者は読めるが書けない・メンバー一覧は見られない', async () => {
  const db = user('viewer@example.com');
  await assertSucceeds(getDoc(doc(db, 'teams/t1')));
  await assertSucceeds(getDocs(collection(db, 'teams/t1/matches')));
  await assertSucceeds(getDoc(doc(db, 'people/p1')));
  await assertSucceeds(getDoc(doc(db, 'photos/k1')));
  await assertFails(setDoc(doc(db, 'teams/t1'), { name_ja: 'X' }));
  await assertFails(setDoc(doc(db, 'teams/t1/matches/m2'), { id: 'm2' }));
  await assertFails(setDoc(doc(db, 'members/viewer@example.com'), { role: 'admin' }));
  await assertFails(getDocs(collection(db, 'members')));
  await assertFails(getDoc(doc(db, 'members/admin@example.com')));
});

test('オーナーは初回に自分を管理者として登録でき、何でも書ける', async () => {
  const db = user(OWNER);
  await assertSucceeds(setDoc(doc(db, `members/${OWNER}`), { role: 'admin', addedBy: OWNER, note: 'オーナー' }));
  await assertSucceeds(setDoc(doc(db, 'teams/t2'), { id: 't2', name_ja: 'T2' }));
  await assertSucceeds(getDocs(collection(db, 'members')));
});

test('管理者はデータとメンバーを管理できる。一括書き込み 18 件も通る', async () => {
  const db = user('admin@example.com');
  await assertSucceeds(setDoc(doc(db, 'teams/t1/matches/m2'), { id: 'm2' }));
  await assertSucceeds(setDoc(doc(db, 'members/new@example.com'), { role: 'viewer', addedBy: 'admin@example.com' }));
  await assertSucceeds(deleteDoc(doc(db, 'members/new@example.com')));
  const batch = writeBatch(db);
  for (let i = 0; i < 18; i++) batch.set(doc(db, `teams/t1/matches/b${i}`), { id: `b${i}` });
  await assertSucceeds(batch.commit());
});

test('メンバー文書の形式を守らせる', async () => {
  const db = user('admin@example.com');
  await assertFails(setDoc(doc(db, 'members/Upper@example.com'), { role: 'viewer' }));
  await assertFails(setDoc(doc(db, 'members/x@example.com'), { role: 'owner' }));
  await assertFails(setDoc(doc(db, 'members/x@example.com'), { role: 'viewer', extra: 1 }));
  await assertFails(setDoc(doc(db, 'members/not-an-email'), { role: 'viewer' }));
});

test('写真は JPEG / PNG・900KB 未満だけ', async () => {
  const db = user('admin@example.com');
  await assertSucceeds(setDoc(doc(db, 'photos/k2'), { mime: 'image/jpeg', data: 'AAAA', subject: 'person:p1' }));
  await assertFails(setDoc(doc(db, 'photos/k3'), { mime: 'image/svg+xml', data: 'AAAA' }));
  await assertFails(setDoc(doc(db, 'photos/k4'), { mime: 'image/png', data: 'A'.repeat(900000) }));
  await assertFails(setDoc(doc(db, 'photos/k5'), { mime: 'image/png', data: 'AAAA', other: 1 }));
  await assertFails(setDoc(doc(user('viewer@example.com'), 'photos/k6'), { mime: 'image/png', data: 'AAAA' }));
});

test('公式サイトからの取得依頼：メンバーは依頼できるが、状態の書き換え・連打・強制反映はできない', async () => {
  const req = (email, extra = {}) => ({ team_id: 't1', status: 'pending', requested_by: email, requested_at: serverTimestamp(), ...extra });
  const viewer = user('viewer@example.com');
  const admin = user('admin@example.com');
  await assertFails(setDoc(doc(user('stranger@example.com'), 'ingestRequests/t1'), req('stranger@example.com')));
  await assertFails(setDoc(doc(viewer, 'ingestRequests/t1'), req('viewer@example.com', { status: 'done' })));
  await assertFails(setDoc(doc(viewer, 'ingestRequests/t1'), req('admin@example.com')));
  await assertFails(setDoc(doc(viewer, 'ingestRequests/t1'), req('viewer@example.com', { force: true })));
  await assertFails(setDoc(doc(viewer, 'ingestRequests/t1'), req('viewer@example.com', { message: 'x' })));
  await assertFails(setDoc(doc(viewer, 'ingestRequests/nope'), { ...req('viewer@example.com'), team_id: 'nope' }));
  await assertFails(setDoc(doc(viewer, 'ingestRequests/t1'), { ...req('viewer@example.com'), requested_at: Timestamp.fromMillis(0) }));
  await assertSucceeds(setDoc(doc(viewer, 'ingestRequests/t1'), req('viewer@example.com')));
  await assertSucceeds(getDoc(doc(viewer, 'ingestRequests/t1')));
  // 処理待ちの間はもう一度依頼できない（管理者も）
  await assertFails(setDoc(doc(admin, 'ingestRequests/t1'), req('admin@example.com')));
  await assertFails(deleteDoc(doc(viewer, 'ingestRequests/t1')));

  // 取得が終わった直後：閲覧者は 10 分待つ。管理者はすぐ依頼でき、強制反映もできる
  await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'ingestRequests/t1'), { team_id: 't1', status: 'review', requested_by: 'viewer@example.com', requested_at: Timestamp.now() }));
  await assertFails(setDoc(doc(viewer, 'ingestRequests/t1'), req('viewer@example.com')));
  await assertSucceeds(setDoc(doc(admin, 'ingestRequests/t1'), req('admin@example.com', { force: true })));
  await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'ingestRequests/t1'), { team_id: 't1', status: 'done', requested_by: 'viewer@example.com', requested_at: Timestamp.fromMillis(Date.now() - 11 * 60_000) }));
  await assertSucceeds(setDoc(doc(viewer, 'ingestRequests/t1'), req('viewer@example.com')));
  await assertSucceeds(deleteDoc(doc(admin, 'ingestRequests/t1')));
});

test('SkillCorner からの推定の依頼：メンバーは依頼できるが、状態の書き換え・連打はできない', async () => {
  const req = (email, extra = {}) => ({ team_id: 't1', status: 'pending', requested_by: email, requested_at: serverTimestamp(), ...extra });
  const viewer = user('viewer@example.com');
  const admin = user('admin@example.com');
  await assertFails(setDoc(doc(user('stranger@example.com'), 'shapeRequests/t1'), req('stranger@example.com')));
  await assertFails(setDoc(doc(viewer, 'shapeRequests/t1'), req('viewer@example.com', { status: 'done' })));
  await assertFails(setDoc(doc(viewer, 'shapeRequests/t1'), req('admin@example.com')));
  await assertFails(setDoc(doc(viewer, 'shapeRequests/t1'), req('viewer@example.com', { summary: { matches: 1 } })));
  await assertFails(setDoc(doc(viewer, 'shapeRequests/nope'), { ...req('viewer@example.com'), team_id: 'nope' }));
  await assertSucceeds(setDoc(doc(viewer, 'shapeRequests/t1'), req('viewer@example.com')));
  await assertSucceeds(getDoc(doc(viewer, 'shapeRequests/t1')));
  await assertFails(setDoc(doc(admin, 'shapeRequests/t1'), req('admin@example.com')));
  await assertFails(deleteDoc(doc(viewer, 'shapeRequests/t1')));
  await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'shapeRequests/t1'), { team_id: 't1', status: 'done', requested_by: 'viewer@example.com', requested_at: Timestamp.now() }));
  await assertFails(setDoc(doc(viewer, 'shapeRequests/t1'), req('viewer@example.com')));
  await assertSucceeds(setDoc(doc(admin, 'shapeRequests/t1'), req('admin@example.com')));
  // 推定結果（shapes_auto）は管理者なら書けるが、閲覧者は書けない（通常は取得処理だけが書く）
  await assertFails(setDoc(doc(viewer, 'teams/t1/matches/m1'), { shapes_auto: {} }, { merge: true }));
  await assertSucceeds(deleteDoc(doc(admin, 'shapeRequests/t1')));
});
