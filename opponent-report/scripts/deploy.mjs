// 本番にデプロイする（Firestore のルール・インデックスと Firebase Hosting）。
// GitHub Actions とパソコンのどちらからも、同じこのスクリプトで行う。
//
//   npm run deploy -- --project <プロジェクトID> --key <サービスアカウントの JSON キー> --admin <オーナーのメール>
//
//   --key は省略すると環境変数 GOOGLE_APPLICATION_CREDENTIALS を使う。
//   --admin は省略すると環境変数 ADMIN_EMAIL を使う。
//   --dry-run を付けると、確認とビルドまで行い、デプロイはしない。
//
// 流れ：Firebase の確認と設定（prepare-firebase.mjs）→ ビルド → ソースマップがないことの確認
//       → firebase.json に公開先サイトを一時的に書き込んでデプロイ（終わったら元に戻す）
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const project = opt('--project') || process.env.FIREBASE_PROJECT_ID;
const key = opt('--key') || process.env.GOOGLE_APPLICATION_CREDENTIALS;
const admin = opt('--admin') || process.env.ADMIN_EMAIL;
const dryRun = args.includes('--dry-run');

const problems = [];
if (!project) problems.push('--project（Firebase のプロジェクト ID）を指定してください');
if (!key) problems.push('--key（サービスアカウントの JSON キーのファイル）を指定してください');
else if (!existsSync(key)) problems.push(`JSON キーが見つかりません: ${key}`);
if (!admin) problems.push('--admin（オーナーの Google アカウントのメールアドレス）を指定してください');
if (problems.length) {
  for (const p of problems) console.error(`エラー: ${p}`);
  console.error('使い方: npm run deploy -- --project <プロジェクトID> --key <JSON キー> --admin <メール>');
  process.exit(2);
}

const env = { ...process.env, GOOGLE_APPLICATION_CREDENTIALS: resolve(key), ADMIN_EMAIL: admin };
const stop = () => { console.error('\n中止しました（原因は上の ::error:: またはエラーの行を参照）。'); process.exit(1); };
const run = (file, fileArgs, extraEnv = {}) => {
  try { execFileSync(process.execPath, [file, ...fileArgs], { cwd: root, env: { ...env, ...extraEnv }, stdio: 'inherit' }); return true; } catch { return false; }
};
const node = (script, scriptArgs = [], extraEnv = {}) => { if (!run(resolve(root, script), scriptArgs, extraEnv)) stop(); };

console.log('\n== 1/4 Firebase の確認と設定');
node('scripts/prepare-firebase.mjs', ['--project', project, '--out', 'build/web-config.json', '--site-out', 'build/site.json']);
const site = JSON.parse(readFileSync(resolve(root, 'build/site.json'), 'utf8'));

console.log('\n== 2/4 ビルド');
node('scripts/build.mjs', [], { FIREBASE_WEB_CONFIG: readFileSync(resolve(root, 'build/web-config.json'), 'utf8') });
const maps = readdirSync(resolve(root, 'public/js')).filter((f) => f.endsWith('.map'));
if (maps.length) { console.error(`エラー: 本番ビルドにソースマップが含まれています（${maps.join(', ')}）`); process.exit(1); }

console.log(`\n== 3/4 デプロイ（公開先 ${site.url}）`);
const cfgPath = resolve(root, 'firebase.json');
const original = readFileSync(cfgPath, 'utf8');
let deployed = true;
const cmd = ['deploy', '--only', 'firestore:rules,firestore:indexes,hosting', '--project', project, '--non-interactive'];
try {
  const cfg = JSON.parse(original);
  cfg.hosting.site = site.siteId;
  writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));
  if (dryRun) console.log(`（--dry-run のため実行しません）firebase ${cmd.join(' ')}  site=${site.siteId}`);
  else deployed = run(resolve(root, 'node_modules/firebase-tools/lib/bin/firebase.js'), cmd);
} finally {
  writeFileSync(cfgPath, original);
}
if (!deployed) stop();

console.log(`\n== 4/4 完了\n公開先: ${site.url}\n管理画面: ${site.url.replace(/\/$/, '')}/admin.html（オーナーのアカウントでログイン）`);
if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, `公開先: ${site.url}\n`, { flag: 'a' });
