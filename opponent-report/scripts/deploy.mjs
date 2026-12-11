// 本番にデプロイする。GitHub Actions とパソコンのどちらからも、同じこのスクリプトで行う。
//
//   npm run deploy -- --project <プロジェクトID> --key <JSON キー> --admin <オーナーのメール> [--target pages|hosting]
//
//   --target pages（既定）: GitHub Pages に置く。Firestore のルールを反映し、公開する画面を public/ に作る。
//                            画面の公開（GitHub Pages へのアップロード）は GitHub Actions が行う。
//                            --pages-domain（既定は環境変数 GITHUB_REPOSITORY_OWNER から <owner>.github.io）を
//                            Google ログインの許可ドメインに加える。
//   --target hosting       : Firebase Hosting に置く。ルールと画面をまとめて Firebase にデプロイする。
//   --key は省略すると環境変数 GOOGLE_APPLICATION_CREDENTIALS、--admin は ADMIN_EMAIL を使う。
//   --dry-run を付けると、確認とビルドまで行い、Firebase へのデプロイはしない。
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
const target = opt('--target') || 'pages';
const owner = (process.env.GITHUB_REPOSITORY_OWNER || '').toLowerCase();
const pagesDomain = (opt('--pages-domain') || (owner ? `${owner}.github.io` : '')).toLowerCase();
const dryRun = args.includes('--dry-run');

const problems = [];
if (!project) problems.push('--project（Firebase のプロジェクト ID）を指定してください');
if (!key) problems.push('--key（サービスアカウントの JSON キーのファイル）を指定してください');
else if (!existsSync(key)) problems.push(`JSON キーが見つかりません: ${key}`);
if (!admin) problems.push('--admin（オーナーの Google アカウントのメールアドレス）を指定してください');
if (!['pages', 'hosting'].includes(target)) problems.push('--target は pages か hosting です');
if (target === 'pages' && !pagesDomain) problems.push('--pages-domain（例 yokonori0125-ops.github.io）を指定してください');
if (problems.length) {
  for (const p of problems) console.error(`エラー: ${p}`);
  console.error('使い方: npm run deploy -- --project プロジェクトID --key JSONキーの場所 --admin メール [--target pages|hosting]');
  process.exit(2);
}

const env = { ...process.env, GOOGLE_APPLICATION_CREDENTIALS: resolve(key), ADMIN_EMAIL: admin };
const stop = () => { console.error('\n中止しました（原因は上の ::error:: またはエラーの行を参照）。'); process.exit(1); };
const run = (file, fileArgs, extraEnv = {}) => {
  try { execFileSync(process.execPath, [file, ...fileArgs], { cwd: root, env: { ...env, ...extraEnv }, stdio: 'inherit' }); return true; } catch { return false; }
};
const node = (script, scriptArgs = [], extraEnv = {}) => { if (!run(resolve(root, script), scriptArgs, extraEnv)) stop(); };
const firebase = (cmd) => run(resolve(root, 'node_modules/firebase-tools/lib/bin/firebase.js'), cmd);

console.log(`\n== 1/4 Firebase の確認と設定（公開先: ${target === 'pages' ? `GitHub Pages ${pagesDomain}` : 'Firebase Hosting'}）`);
node('scripts/prepare-firebase.mjs', ['--project', project, '--out', 'build/web-config.json',
  ...(target === 'pages' ? ['--domain', pagesDomain] : ['--site-out', 'build/site.json'])]);

console.log('\n== 2/4 ビルド');
node('scripts/build.mjs', [], { FIREBASE_WEB_CONFIG: readFileSync(resolve(root, 'build/web-config.json'), 'utf8') });
const maps = readdirSync(resolve(root, 'public/js')).filter((f) => f.endsWith('.map'));
if (maps.length) { console.error(`エラー: 本番ビルドにソースマップが含まれています（${maps.join(', ')}）`); process.exit(1); }

let url;
let ok = true;
if (target === 'pages') {
  console.log('\n== 3/4 Firestore のルールを反映');
  const cmd = ['deploy', '--only', 'firestore:rules,firestore:indexes', '--project', project, '--non-interactive'];
  if (dryRun) console.log(`（--dry-run のため実行しません）firebase ${cmd.join(' ')}`);
  else ok = firebase(cmd);
  const repo = (process.env.GITHUB_REPOSITORY || '').split('/')[1];
  url = `https://${pagesDomain}/${repo ? `${repo}/` : ''}`;
} else {
  const site = JSON.parse(readFileSync(resolve(root, 'build/site.json'), 'utf8'));
  url = site.url;
  console.log(`\n== 3/4 デプロイ（公開先 ${url}）`);
  const cfgPath = resolve(root, 'firebase.json');
  const original = readFileSync(cfgPath, 'utf8');
  const cmd = ['deploy', '--only', 'firestore:rules,firestore:indexes,hosting', '--project', project, '--non-interactive'];
  try {
    const cfg = JSON.parse(original);
    cfg.hosting.site = site.siteId;
    writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));
    if (dryRun) console.log(`（--dry-run のため実行しません）firebase ${cmd.join(' ')}  site=${site.siteId}`);
    else ok = firebase(cmd);
  } finally {
    writeFileSync(cfgPath, original);
  }
}
if (!ok) stop();

console.log(`\n== 4/4 完了${dryRun ? '（--dry-run）' : ''}`);
if (target === 'pages') console.log(`画面（public/）の GitHub Pages への公開は GitHub Actions が行います。公開先: ${url}`);
else console.log(`公開先: ${url}\n管理画面: ${url.replace(/\/$/, '')}/admin.html（オーナーのアカウントでログイン）`);
if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, `公開先: ${url}\n`, { flag: 'a' });
