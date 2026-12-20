// 公式サイトのページを取得し、Claude に渡す読み取り用のテキストに変換する（Node.js 専用）。
//
// - robots.txt を守る（User-agent: * と、このツールの名前のグループの Disallow / Allow）
// - 1 ページ 3MB まで、タイムアウト 20 秒。リダイレクトは 5 回まで
// - 画像は [IMG alt="…" src="絶対URL"]、リンクは [LINK 文字](絶対URL) の形で残す（写真の URL とページの候補に使う）
// - 埋め込みの JSON（__NEXT_DATA__、application/ld+json など）は選手一覧を含むことが多いので、一部を残す
// - 文字が少なすぎるページ（画面を JavaScript で描くサイト）は、Playwright があれば描画してから読む

export const USER_AGENT = 'OpponentReportBot/1.0 (internal football analysis; low-frequency)';
const MAX_BYTES = 3 * 1024 * 1024;
const TIMEOUT_MS = 20_000;

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** http(s) の絶対 URL にする。それ以外（javascript:、data: など）は null */
export function absoluteUrl(href, base) {
  if (!href) return null;
  try {
    const u = new URL(decodeEntities(href.trim()), base);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    u.hash = '';
    return u.href;
  } catch {
    return null;
  }
}

const attr = (tag, name) => {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  return m ? (m[2] ?? m[3] ?? m[4] ?? '') : null;
};

/** srcset から一番大きい候補を選ぶ */
function bestFromSrcset(srcset) {
  if (!srcset) return null;
  let best = null;
  let bestW = -1;
  for (const part of srcset.split(',')) {
    const [url, size] = part.trim().split(/\s+/);
    const w = size ? parseFloat(size) : 0;
    if (url && w >= bestW) { best = url; bestW = w; }
  }
  return best;
}

/**
 * HTML を読み取り用のテキストにする。
 * @returns {{text:string, links:{text:string,url:string}[], images:string[], title:string}}
 */
export function htmlToText(html, baseUrl) {
  const links = [];
  const images = [];
  let h = String(html);
  const title = decodeEntities((h.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '').replace(/\s+/g, ' ').trim());
  const base = absoluteUrl(h.match(/<base\s[^>]*href\s*=\s*["']([^"']+)["']/i)?.[1], baseUrl) || baseUrl;

  // 埋め込みの JSON は残す（長すぎるものは切る）
  const embedded = [];
  h = h.replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, (m, attrs, body) => {
    if (/type\s*=\s*["']?application\/(ld\+)?json|id\s*=\s*["']?__NEXT_DATA__|id\s*=\s*["']?__NUXT_DATA__/i.test(attrs) && body.trim()) {
      embedded.push(body.trim().slice(0, 60_000));
    }
    return ' ';
  });
  h = h.replace(/<(style|noscript|svg|template|iframe)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ');

  h = h.replace(/<img\b[^>]*>/gi, (tag) => {
    const src = attr(tag, 'data-src') || attr(tag, 'data-lazy-src') || attr(tag, 'data-original')
      || bestFromSrcset(attr(tag, 'data-srcset') || attr(tag, 'srcset')) || attr(tag, 'src');
    const url = absoluteUrl(src, base);
    if (!url) return ' ';
    images.push(url);
    const alt = decodeEntities(attr(tag, 'alt') || '').replace(/\s+/g, ' ').trim();
    return ` [IMG alt="${alt.replace(/"/g, "'")}" src="${url}"] `;
  });
  // 背景画像として指定された写真
  h = h.replace(/style\s*=\s*"[^"]*background(?:-image)?\s*:\s*url\(\s*['"]?([^'")]+)['"]?\s*\)[^"]*"/gi, (m, u) => {
    const url = absoluteUrl(u, base);
    if (url) images.push(url);
    return url ? ` data-bg="${url}"` : m;
  });
  h = h.replace(/<[^>]*\sdata-bg="([^"]+)"[^>]*>/gi, (m, u) => `${m} [IMG alt="" src="${u}"] `);

  h = h.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (m, attrs, inner) => {
    const url = absoluteUrl(attr(`<a ${attrs}>`, 'href'), base);
    const text = decodeEntities(inner.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    if (!url) return ` ${inner} `;
    links.push({ text: text.slice(0, 80), url });
    return ` [LINK ${inner}](${url}) `;
  });
  h = h.replace(/<(br|\/p|\/div|\/li|\/tr|\/h[1-6]|\/section|\/article|\/td|\/th|\/dt|\/dd)\b[^>]*>/gi, '\n');
  h = h.replace(/<[^>]+>/g, ' ');
  let text = decodeEntities(h)
    .replace(/[ \t\f\v\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (embedded.length) text += `\n\n[EMBEDDED DATA]\n${embedded.join('\n---\n')}`;
  return { text, links: dedupeLinks(links), images: [...new Set(images)], title };
}

function dedupeLinks(links) {
  const seen = new Map();
  for (const l of links) {
    if (!seen.has(l.url) || (!seen.get(l.url).text && l.text)) seen.set(l.url, l);
  }
  return [...seen.values()];
}

// ---- robots.txt ----

/** robots.txt を解釈し、path を取得してよいか判定する関数を返す */
export function parseRobots(body, agent = 'OpponentReportBot') {
  const groups = [];
  let cur = null;
  let lastWasAgent = false;
  for (const raw of String(body || '').split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const value = m[2].trim();
    if (key === 'user-agent') {
      if (!lastWasAgent || !cur) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else {
      lastWasAgent = false;
      if (cur && (key === 'allow' || key === 'disallow')) cur.rules.push({ allow: key === 'allow', path: value });
    }
  }
  const name = agent.toLowerCase();
  const mine = groups.filter((g) => g.agents.some((a) => a !== '*' && name.includes(a)));
  const rules = (mine.length ? mine : groups.filter((g) => g.agents.includes('*'))).flatMap((g) => g.rules);
  const toRe = (p) => new RegExp(`^${p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$')}`);
  return (path) => {
    let best = null;
    for (const r of rules) {
      if (!r.path) continue; // 「Disallow:」（空）は全許可
      if (toRe(r.path).test(path) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
    }
    return !best || best.allow;
  };
}

// ---- 取得 ----

async function fetchLimited(url, { fetchImpl = fetch, accept = 'text/html,application/xhtml+xml', maxBytes = MAX_BYTES } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, { headers: { 'user-agent': USER_AGENT, accept, 'accept-language': 'ja,en;q=0.8,*;q=0.5' }, redirect: 'follow', signal: ctrl.signal });
    const reader = res.body?.getReader?.();
    if (!reader) {
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > maxBytes) throw new Error(`大きすぎます（${url}）`);
      return { res, buf };
    }
    const chunks = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBytes) { ctrl.abort(); throw new Error(`大きすぎます（${url}）`); }
      chunks.push(value);
    }
    return { res, buf: Buffer.concat(chunks.map((c) => Buffer.from(c))) };
  } finally {
    clearTimeout(timer);
  }
}

export class SiteFetcher {
  /**
   * @param {{fetchImpl?:typeof fetch, delayMs?:number, render?:(url:string)=>Promise<string|null>, log?:(s:string)=>void}} [o]
   */
  constructor({ fetchImpl = fetch, delayMs = 1000, render = null, log = () => {} } = {}) {
    this.fetchImpl = fetchImpl;
    this.delayMs = delayMs;
    this.render = render;
    this.log = log;
    this.robots = new Map();
    this.last = 0;
  }

  async wait() {
    const d = this.last + this.delayMs - Date.now();
    if (d > 0) await new Promise((r) => setTimeout(r, d));
    this.last = Date.now();
  }

  async allowed(url) {
    const u = new URL(url);
    if (!this.robots.has(u.origin)) {
      let check = () => true;
      try {
        await this.wait();
        const { res, buf } = await fetchLimited(`${u.origin}/robots.txt`, { fetchImpl: this.fetchImpl, accept: 'text/plain', maxBytes: 512 * 1024 });
        if (res.ok) check = parseRobots(buf.toString('utf8'));
      } catch { /* robots.txt がなければ制限なし */ }
      this.robots.set(u.origin, check);
    }
    return this.robots.get(u.origin)(u.pathname + u.search);
  }

  /** @returns {Promise<{url:string, text:string, links:{text:string,url:string}[], images:string[], title:string, rendered:boolean}>} */
  async page(url) {
    if (!(await this.allowed(url))) throw new Error(`robots.txt で取得が禁止されています: ${url}`);
    await this.wait();
    const { res, buf } = await fetchLimited(url, { fetchImpl: this.fetchImpl });
    if (!res.ok) throw new Error(`取得できません（HTTP ${res.status}）: ${url}`);
    const type = res.headers.get('content-type') || '';
    if (type && !/html|xml|text\/plain/i.test(type)) throw new Error(`HTML ではありません（${type}）: ${url}`);
    const finalUrl = res.url || url;
    let page = { url: finalUrl, ...htmlToText(decode(buf, type), finalUrl), rendered: false };
    if (this.render && thin(page)) {
      this.log(`文字が少ないため描画して読み直します: ${finalUrl}`);
      try {
        const html = await this.render(finalUrl);
        if (html) {
          const r = htmlToText(html, finalUrl);
          if (r.text.length > page.text.length) page = { url: finalUrl, ...r, rendered: true };
        }
      } catch (e) {
        this.log(`描画に失敗しました（${e.message}）`);
      }
    }
    return page;
  }
}

const thin = (p) => p.text.length < 2500 || p.images.length < 3;

function decode(buf, contentType) {
  const fromHeader = contentType.match(/charset=([\w-]+)/i)?.[1];
  const fromMeta = buf.subarray(0, 4096).toString('latin1').match(/<meta[^>]+charset\s*=\s*["']?([\w-]+)/i)?.[1];
  for (const enc of [fromHeader, fromMeta, 'utf-8']) {
    if (!enc) continue;
    try { return new TextDecoder(enc.toLowerCase()).decode(buf); } catch { /* 次の候補 */ }
  }
  return buf.toString('utf8');
}

/** Playwright（入っていれば）でページを描画して HTML を返す関数。入っていなければ null */
export async function playwrightRenderer(log = () => {}) {
  let chromium;
  try {
    ({ chromium } = await import('playwright'));
  } catch {
    return null;
  }
  let browser = null;
  const render = async (url) => {
    browser ??= await chromium.launch();
    const ctx = await browser.newContext({ userAgent: USER_AGENT, locale: 'ja-JP' });
    try {
      const page = await ctx.newPage();
      await page.goto(url, { waitUntil: 'networkidle', timeout: 45_000 });
      // 遅延読み込みの写真を出すため、下まで送る
      await page.evaluate(async () => {
        for (let y = 0; y < document.body.scrollHeight; y += 800) { window.scrollTo(0, y); await new Promise((r) => setTimeout(r, 150)); }
      });
      await page.waitForTimeout(800);
      return await page.content();
    } finally {
      await ctx.close();
    }
  };
  render.close = async () => { if (browser) await browser.close(); };
  log('Playwright で描画できます');
  return render;
}
