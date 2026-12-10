// public/ をローカルで配信する（GitHub Pages と同じく /<リポジトリ名>/ の下に置く）。
//   node scripts/serve.mjs [port] [basePath]   既定: 5173 /-/
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, dirname, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../public');
const port = Number(process.argv[2] || 5173);
const base = process.argv[3] || '/-/';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.map': 'application/json', '.txt': 'text/plain; charset=utf-8' };

createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (path === base.slice(0, -1)) { res.writeHead(301, { location: base }).end(); return; }
  if (!path.startsWith(base)) { res.writeHead(404).end('not found'); return; }
  let rel = path.slice(base.length) || 'index.html';
  if (rel.endsWith('/')) rel += 'index.html';
  const file = normalize(resolve(root, rel));
  if (!file.startsWith(root + sep)) { res.writeHead(403).end(); return; }
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' }).end(body);
  } catch {
    res.writeHead(404).end('not found');
  }
}).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}${base}`));
