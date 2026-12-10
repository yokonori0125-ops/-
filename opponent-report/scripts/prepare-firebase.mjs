// デプロイ前に Firebase プロジェクトを確認・設定し、Web アプリの設定（公開情報）を出力する。
// GitHub Actions からサービスアカウント（GOOGLE_APPLICATION_CREDENTIALS）で実行する。
//
//   node scripts/prepare-firebase.mjs --project <ID> --domain <owner>.github.io --out build/web-config.json
//
// 1. Firestore のデータベースがあるか確認する
// 2. Authentication で Google ログインが有効か確認する
// 3. 承認済みドメインに GitHub Pages のドメインを追加する
// 4. Web アプリがなければ作り、その設定（apiKey など）を書き出す
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { GoogleAuth } from 'google-auth-library';

const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const project = opt('--project');
const domain = (opt('--domain') || '').toLowerCase();
const out = opt('--out');
if (!project || !domain || !out) {
  console.error('使い方: node scripts/prepare-firebase.mjs --project <ID> --domain <host> --out <file>');
  process.exit(2);
}

const client = await new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform', 'https://www.googleapis.com/auth/firebase'] }).getClient();
async function api(url, { method = 'GET', body, allow404 = false } = {}) {
  try {
    const res = await client.request({ url, method, data: body });
    return res.data;
  } catch (e) {
    if (allow404 && e.response?.status === 404) return null;
    const msg = e.response?.data?.error?.message || e.message;
    throw new Error(`${method} ${url.replace(/\?.*$/, '')}: ${e.response?.status ?? ''} ${msg}`);
  }
}
const fail = (lines) => {
  for (const l of lines) console.error(`::error::${l}`);
  process.exit(1);
};

// 1. Firestore
const fsdb = await api(`https://firestore.googleapis.com/v1/projects/${project}/databases/(default)`, { allow404: true }).catch((e) => fail([e.message]));
if (!fsdb) fail(['Firestore のデータベースがありません。Firebase コンソール → Firestore Database → データベースを作成（本番環境モード、場所 asia-northeast1 推奨）してから再実行してください。']);
console.log(`Firestore: ${fsdb.locationId} (${fsdb.type})`);

// 2. Google ログイン
const idp = await api(`https://identitytoolkit.googleapis.com/admin/v2/projects/${project}/defaultSupportedIdpConfigs/google.com`, { allow404: true }).catch((e) => fail([e.message]));
if (!idp?.enabled) fail(['Google ログインが有効になっていません。Firebase コンソール → Authentication → ログイン方法 → Google を有効にしてから再実行してください。']);
console.log('Authentication: Google ログイン有効');

// 3. 承認済みドメイン
const authCfg = await api(`https://identitytoolkit.googleapis.com/admin/v2/projects/${project}/config`);
const domains = authCfg.authorizedDomains || [];
if (!domains.includes(domain)) {
  await api(`https://identitytoolkit.googleapis.com/admin/v2/projects/${project}/config?updateMask=authorizedDomains`, { method: 'PATCH', body: { authorizedDomains: [...domains, domain] } });
  console.log(`承認済みドメインに ${domain} を追加しました`);
} else {
  console.log(`承認済みドメイン: ${domain} は登録済み`);
}

// 4. Web アプリと設定
const list = await api(`https://firebase.googleapis.com/v1beta1/projects/${project}/webApps`);
let app = (list.apps || []).find((a) => a.state === 'ACTIVE' && a.displayName === 'opponent-report') || (list.apps || []).find((a) => a.state === 'ACTIVE');
if (!app) {
  let op = await api(`https://firebase.googleapis.com/v1beta1/projects/${project}/webApps`, { method: 'POST', body: { displayName: 'opponent-report' } });
  for (let i = 0; i < 30 && !op.done; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    op = await api(`https://firebase.googleapis.com/v1beta1/${op.name}`);
  }
  if (!op.done || op.error) fail([`Web アプリを作れませんでした: ${JSON.stringify(op.error || 'timeout')}`]);
  app = op.response;
  console.log(`Web アプリを作成しました: ${app.appId}`);
}
const cfg = await api(`https://firebase.googleapis.com/v1beta1/projects/${project}/webApps/${app.appId}/config`);
const web = { apiKey: cfg.apiKey, authDomain: cfg.authDomain || `${project}.firebaseapp.com`, projectId: cfg.projectId, appId: cfg.appId, messagingSenderId: cfg.messagingSenderId };
mkdirSync(dirname(resolve(out)), { recursive: true });
writeFileSync(out, JSON.stringify(web));
console.log(`Web アプリの設定を ${out} に書き出しました（appId ${web.appId}）`);
