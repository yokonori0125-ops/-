// 公式サイトの写真・エンブレムを取得し、縮小して Firestore の photos に入る形（base64）にする（Node.js 専用）。
import { isIP } from 'node:net';
import sharp from 'sharp';
import { USER_AGENT } from './html.mjs';

const MAX_DOWNLOAD = 8 * 1024 * 1024;
const MAX_BASE64 = 900_000; // Firestore のルールと同じ上限

/** 取得してよい URL か（http/https で、localhost・内部アドレスではない） */
export function publicUrl(url, { allowPrivate = false } = {}) {
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
  if (allowPrivate) return true;
  const h = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return false;
  if (isIP(h) === 4) {
    const [a, b] = h.split('.').map(Number);
    if (a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)) return false;
  }
  if (isIP(h) === 6 && (h === '::1' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80') || h.startsWith('::ffff:'))) return false;
  return true;
}

/**
 * 画像を取得して縮小する。
 * @param {string} url
 * @param {'person'|'logo'} kind
 * @returns {Promise<{mime:string, data:string, width:number, height:number}>}
 */
export async function fetchImage(url, kind, { fetchImpl = fetch, allowPrivate = false } = {}) {
  if (!publicUrl(url, { allowPrivate })) throw new Error(`取得できない URL です: ${url}`);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20_000);
  let buf;
  try {
    const res = await fetchImpl(url, { headers: { 'user-agent': USER_AGENT, accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8' }, redirect: 'follow', signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (res.url && !publicUrl(res.url, { allowPrivate })) throw new Error('転送先が取得できない URL です');
    const type = res.headers.get('content-type') || '';
    if (type && !type.startsWith('image/')) throw new Error(`画像ではありません（${type}）`);
    const len = Number(res.headers.get('content-length') || 0);
    if (len > MAX_DOWNLOAD) throw new Error('画像が大きすぎます');
    buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_DOWNLOAD) throw new Error('画像が大きすぎます');
  } finally {
    clearTimeout(timer);
  }

  const img = sharp(buf, { failOn: 'error', limitInputPixels: 40_000_000 }).rotate();
  const meta = await img.metadata();
  if (!meta.width || !meta.height) throw new Error('画像として読めません');
  if (meta.width < 60 || meta.height < 60) throw new Error(`画像が小さすぎます（${meta.width}×${meta.height}）`);
  let out;
  if (kind === 'logo') {
    out = await img.resize(512, 512, { fit: 'inside', withoutEnlargement: true }).png({ compressionLevel: 9 }).toBuffer({ resolveWithObject: true });
  } else {
    out = await img.resize(600, 750, { fit: 'inside', withoutEnlargement: true }).flatten({ background: '#ffffff' }).jpeg({ quality: 84, mozjpeg: true }).toBuffer({ resolveWithObject: true });
  }
  const data = out.data.toString('base64');
  if (data.length >= MAX_BASE64) throw new Error('縮小しても大きすぎます');
  return { mime: kind === 'logo' ? 'image/png' : 'image/jpeg', data, width: out.info.width, height: out.info.height };
}
