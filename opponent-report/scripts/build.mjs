// 画面（public/）を組み立てる。Firebase Hosting にはこの public/ をそのまま載せる（*.map は載せない）。
//
//   node scripts/build.mjs                 FIREBASE_WEB_CONFIG（JSON）から public/config.json を作る
//                                          （FIRESTORE_DATABASE_ID が (default) 以外なら、そのデータベースにつなぐ）
//   node scripts/build.mjs --emulator      ローカルのエミュレーター用の config.json を作る
//
// あわせて Firestore のルール build/firestore.rules を作る（ADMIN_EMAIL を埋め込む）。
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const emulator = process.argv.includes('--emulator');

execFileSync(process.execPath, [resolve(root, 'scripts/fetch-fonts.mjs')], { stdio: 'inherit' });

rmSync(resolve(root, 'public/js'), { recursive: true, force: true }); // 古い chunk・ソースマップを残さない
await build({
  entryPoints: [resolve(root, 'src/client/app.js'), resolve(root, 'src/client/admin.js')],
  bundle: true,
  splitting: true,
  format: 'esm',
  minify: true,
  sourcemap: emulator, // 本番ではソースマップを作らない
  target: 'es2022',
  outdir: resolve(root, 'public/js'),
  logLevel: 'warning',
});

const configPath = resolve(root, 'public/config.json');
if (emulator) {
  writeFileSync(configPath, JSON.stringify({
    firebase: { apiKey: 'demo-key', authDomain: 'demo-opponent-report.firebaseapp.com', projectId: 'demo-opponent-report', appId: 'demo-app' },
    emulator: { auth: 'http://127.0.0.1:9099', firestoreHost: '127.0.0.1', firestorePort: 8080 },
  }, null, 2));
} else if (process.env.FIREBASE_WEB_CONFIG) {
  const cfg = JSON.parse(process.env.FIREBASE_WEB_CONFIG);
  for (const k of ['apiKey', 'authDomain', 'projectId', 'appId']) if (!cfg[k]) throw new Error(`FIREBASE_WEB_CONFIG に ${k} がありません`);
  const databaseId = process.env.FIRESTORE_DATABASE_ID || '(default)';
  if (databaseId !== '(default)' && !/^[a-z][a-z0-9-]{2,61}[a-z0-9]$/.test(databaseId)) throw new Error(`FIRESTORE_DATABASE_ID の形式が不正です: ${databaseId}`);
  writeFileSync(configPath, JSON.stringify({ firebase: cfg, ...(databaseId !== '(default)' ? { firestoreDatabaseId: databaseId } : {}) }, null, 2));
} else if (!existsSync(configPath)) {
  console.warn('注意: public/config.json がありません（FIREBASE_WEB_CONFIG を渡すか --emulator を付けてください）');
}

const adminEmail = (process.env.ADMIN_EMAIL || (emulator ? 'owner@example.com' : '')).trim().toLowerCase();
if (adminEmail) {
  if (!/^[^@\s'"\\]+@[^@\s'"\\]+$/.test(adminEmail)) throw new Error('ADMIN_EMAIL の形式が不正です');
  mkdirSync(resolve(root, 'build'), { recursive: true });
  const rules = readFileSync(resolve(root, 'firestore.rules'), 'utf8').replaceAll('__ADMIN_EMAIL__', adminEmail);
  writeFileSync(resolve(root, 'build/firestore.rules'), rules);
}
console.log(`built public/ ${emulator ? '(emulator)' : ''}${adminEmail ? ' and build/firestore.rules' : ''}`);
