// 資料用フォント（BIZ UDPゴシック、SIL Open Font License 1.1）を public/fonts に取得する。
// PDF への埋め込みと、プレビューの表示に使う。取得後に SHA-256 を照合する。
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = resolve(dirname(fileURLToPath(import.meta.url)), '../public/fonts');
const BASE = 'https://raw.githubusercontent.com/google/fonts/main/ofl/bizudpgothic';
const FILES = {
  'BIZUDPGothic-Regular.ttf': '258d7156c165f2ff774b6efee637c22c3b950de0d8a10e501137061bc8085d01',
  'BIZUDPGothic-Bold.ttf': '30eba52fc837e8b62c97d4b82e6706583149fb7294e3712dd71a655eaea80a90',
  'OFL.txt': null,
};
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
mkdirSync(dir, { recursive: true });
for (const [name, hash] of Object.entries(FILES)) {
  const path = resolve(dir, name);
  if (existsSync(path) && (!hash || sha(readFileSync(path)) === hash)) continue;
  const res = await fetch(`${BASE}/${name}`);
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (hash && sha(buf) !== hash) throw new Error(`${name}: SHA-256 が一致しません（上流のファイルが更新された可能性）`);
  writeFileSync(path, buf);
  console.log(`fetched ${name}`);
}

// PDF 用のフォント絞り込み（HarfBuzz hb-subset、MIT）。npm の harfbuzzjs から配置する
copyFileSync(resolve(dir, '../../node_modules/harfbuzzjs/dist/harfbuzz-subset.wasm'), resolve(dir, 'hb-subset.wasm'));
