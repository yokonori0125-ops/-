// SkillCorner API の最小クライアント（取得処理と試作で共用）
// 認証：環境変数 SKILLCORNER_USERNAME・SKILLCORNER_PASSWORD があれば Basic 認証を付ける（GitHub Actions・手元のコンピューター）。
// なければ何も付けず、クラウド環境の Network secret（プロキシが Basic 認証を付ける）に任せる。
// SKILLCORNER_API_BASE は結合テストの模擬サーバー用（取得処理はエミュレーター接続時だけ受け付ける）
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createClient(env = process.env, { retryDelayMs = 2000 } = {}) {
  const base = (env.SKILLCORNER_API_BASE || 'https://skillcorner.com/api').replace(/\/$/, '');
  const { SKILLCORNER_USERNAME: user, SKILLCORNER_PASSWORD: pass } = env;
  const auth = user && pass ? { authorization: 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64') } : {};

  async function get(path, params = {}, { raw = false, tries = 4 } = {}) {
    const u = new URL(base + path);
    for (const [k, v] of Object.entries(params)) if (v !== undefined) u.searchParams.set(k, Array.isArray(v) ? v.join(',') : String(v));
    for (let i = 0; ; i++) {
      const res = await fetch(u, { headers: { accept: raw ? '*/*' : 'application/json', ...auth } });
      if ((res.status === 429 || res.status >= 500) && i < tries - 1) { await sleep(retryDelayMs * 2 ** i); continue; }
      if (!res.ok) {
        const body = (await res.text()).slice(0, 300);
        const e = new Error(`SkillCorner API ${res.status} ${u.pathname}${u.search}: ${body}`);
        e.status = res.status;
        throw e;
      }
      return raw ? res : res.json();
    }
  }

  // limit/offset のページを全部たどる（results/next 形式）。配列がそのまま返る場合はそれを使う
  async function getAll(path, params = {}) {
    const out = []; let offset = 0; const limit = params.limit ?? 100;
    for (;;) {
      const d = await get(path, { ...params, limit, offset });
      if (Array.isArray(d)) return d;
      out.push(...d.results);
      if (!d.next || d.results.length === 0) return out;
      offset += d.results.length;
    }
  }

  return { get, getAll, hasCredentials: Boolean(user && pass), base };
}
