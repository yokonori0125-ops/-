// デプロイ前に Firebase プロジェクトを確認・設定し、Web アプリの設定（公開情報）を出力する。
// GitHub Actions からサービスアカウント（GOOGLE_APPLICATION_CREDENTIALS）で実行する。
//
//   GitHub Pages に置く場合:   --project <ID> --out build/web-config.json --domain <owner>.github.io
//   （共通）--database <ID>    Firestore のデータベース ID。既定は (default)
//   Firebase Hosting の場合:   --project <ID> --out build/web-config.json --site-out build/site.json
//
// 1. Firestore のデータベース（--database）があり、ネイティブ モードか確認する
// 2. Authentication で Google ログインが有効か確認する
// 3. （--site-out のとき）Hosting のサイトを確認する（なければプロジェクト ID と同じ名前で作る）
// 4. ログインを許可するドメインに、画面のドメイン（--domain、Hosting のサイト）があるか確認する（なければ追加）
// 5. Web アプリがなければ作り、その設定（apiKey など）を書き出す
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { GoogleAuth } from 'google-auth-library';

const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const project = opt('--project');
const out = opt('--out');
const siteOut = opt('--site-out');
const domain = (opt('--domain') || '').toLowerCase();
const database = opt('--database') || '(default)';
if (!project || !out || (!siteOut && !domain)) {
  console.error('使い方: node scripts/prepare-firebase.mjs --project <ID> [--database <ID>] --out <file> (--domain <host> | --site-out <file>)');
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
const fsdb = await api(`https://firestore.googleapis.com/v1/projects/${project}/databases/${encodeURIComponent(database)}`, { allow404: true }).catch((e) => fail([e.message]));
if (!fsdb) {
  const others = ((await api(`https://firestore.googleapis.com/v1/projects/${project}/databases`).catch(() => null))?.databases || [])
    .map((d) => `${d.name.split('/').pop()}（${d.locationId}、${d.type}）`);
  fail([
    `プロジェクト ${project} に Firestore のデータベース ${database} がありません。`,
    others.length ? `このプロジェクトにあるデータベース: ${others.join(' / ')}。使うデータベースの ID を指定してください（GitHub の変数 OPPONENT_FIRESTORE_DATABASE_ID、またはパソコンからは --database）。` : 'このプロジェクトには Firestore のデータベースが 1 つもありません。',
    'データベースを作る場合：Firebase コンソール → Firestore Database → データベースを作成（本番環境モード、場所 asia-northeast1 推奨）。',
  ]);
}
if (fsdb.type && fsdb.type !== 'FIRESTORE_NATIVE') fail([`データベース ${database} はネイティブ モードではありません（${fsdb.type}）。ネイティブ モードのデータベースを指定してください。`]);
console.log(`Firestore: ${database}（${fsdb.locationId}、${fsdb.type}）`);

// 2. Google ログイン
const idp = await api(`https://identitytoolkit.googleapis.com/admin/v2/projects/${project}/defaultSupportedIdpConfigs/google.com`, { allow404: true }).catch((e) => fail([e.message]));
if (!idp?.enabled) fail(['Google ログインが有効になっていません。Firebase コンソール → Authentication → ログイン方法 → Google を有効にしてから再実行してください。']);
console.log('Authentication: Google ログイン有効');

// 3. Hosting のサイト（Firebase Hosting に置く場合だけ）
let siteId = null;
let siteUrl = null;
if (siteOut) {
  const HOSTING = `https://firebasehosting.googleapis.com/v1beta1/projects/${project}/sites`;
  const sites = (await api(HOSTING).catch((e) => fail([e.message]))).sites || [];
  let site = sites.find((x) => x.type === 'DEFAULT_SITE') || sites[0];
  if (!site) {
    site = await api(`${HOSTING}?siteId=${encodeURIComponent(project)}`, { method: 'POST', body: {} })
      .catch((e) => fail([`Hosting のサイトを作れませんでした（${e.message}）。Firebase コンソール → Hosting →「始める」でサイトを作ってから再実行してください。`]));
    console.log(`Hosting のサイトを作成しました: ${site.name}`);
  }
  siteId = site.name.split('/').pop();
  siteUrl = site.defaultUrl || `https://${siteId}.web.app`;
  console.log(`Hosting: ${siteUrl}`);
}

// 4. ログインを許可するドメイン
const authCfg = await api(`https://identitytoolkit.googleapis.com/admin/v2/projects/${project}/config`);
const domains = authCfg.authorizedDomains || [];
const wanted = [...(domain ? [domain] : []), ...(siteId ? [`${siteId}.web.app`, `${siteId}.firebaseapp.com`] : [])];
const need = [...new Set(wanted)].filter((d) => !domains.includes(d));
if (need.length) {
  await api(`https://identitytoolkit.googleapis.com/admin/v2/projects/${project}/config?updateMask=authorizedDomains`, { method: 'PATCH', body: { authorizedDomains: [...domains, ...need] } });
  console.log(`ログインを許可するドメインに追加しました: ${need.join(', ')}`);
} else {
  console.log('ログインを許可するドメイン: 登録済み');
}

// 5. Web アプリと設定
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
for (const f of [out, siteOut].filter(Boolean)) mkdirSync(dirname(resolve(f)), { recursive: true });
writeFileSync(out, JSON.stringify(web));
if (siteOut) writeFileSync(siteOut, JSON.stringify({ siteId, url: siteUrl }));
console.log(`Web アプリの設定を ${out} に書き出しました（appId ${web.appId}）`);
