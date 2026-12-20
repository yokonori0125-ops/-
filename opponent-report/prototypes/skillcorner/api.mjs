// SkillCorner API の最小クライアント
// 認証：環境変数 SKILLCORNER_USERNAME・SKILLCORNER_PASSWORD があれば Basic 認証を付ける（手元のコンピューター向け）。
// なければ何も付けず、クラウド環境の Network secret（プロキシが Basic 認証を付ける）に任せる
const BASE = 'https://skillcorner.com/api';
const { SKILLCORNER_USERNAME: USER, SKILLCORNER_PASSWORD: PASS } = process.env;
const AUTH = USER && PASS ? { authorization: 'Basic ' + Buffer.from(`${USER}:${PASS}`).toString('base64') } : {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function get(path, params = {}, { raw = false, tries = 4 } = {}) {
  const u = new URL(BASE + path);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) u.searchParams.set(k, Array.isArray(v) ? v.join(',') : String(v));
  for (let i = 0; ; i++) {
    const res = await fetch(u, { headers: { accept: raw ? '*/*' : 'application/json', ...AUTH } });
    if ((res.status === 429 || res.status >= 500) && i < tries - 1) { await sleep(2000 * 2 ** i); continue; }
    if (!res.ok) { const body = (await res.text()).slice(0, 300); const e = new Error(`${res.status} ${u.pathname}${u.search}: ${body}`); e.status = res.status; throw e; }
    return raw ? res : res.json();
  }
}

// limit/offset のページを全部たどる（results/next 形式）。配列がそのまま返る場合はそれを使う
export async function getAll(path, params = {}) {
  const out = []; let offset = 0; const limit = params.limit ?? 100;
  for (;;) {
    const d = await get(path, { ...params, limit, offset });
    if (Array.isArray(d)) return d;
    out.push(...d.results);
    if (!d.next || d.results.length === 0) return out;
    offset += d.results.length;
  }
}
