// Excel の部品の試験（npm run test:xlsx）。アプリが読み込む URL から実物を取得し、内容の一致と、日付・数値の読み取りを確かめる
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const src = readFileSync(new URL('../src/template.html', import.meta.url), 'utf8');
const pick = (re, name) => { const m = src.match(re); assert.ok(m, `template.html に ${name} が見つかりません`); return m[1]; };

if (process.argv[2]) {
  // 子プロセス：指定したタイムゾーンで、アプリと同じ手順（書き出し・読み込み・日付の変換）を行う
  const XLSX = createRequire(import.meta.url)(process.argv[2]);
  const clean = v => (v == null ? '' : String(v).replace(/\s+/g, ' ').trim());
  const toISODate = new Function('clean', `${pick(/(function toISODate\(v\) \{[\s\S]*?\n\})/, 'toISODate')}; return toISODate;`)(clean);
  const options = new Function(`return ${pick(/XLSX\.read\(new Uint8Array\(await f\.arrayBuffer\(\)\), (\{.*?\})\)/, 'XLSX.read の設定')};`)();
  const ws = XLSX.utils.aoa_to_sheet([['日付', '試合', 'xG'], [null, 'A - B', 1.25], ['2026-07-01', 'C - D', 0]]);
  ws.A2 = { t: 'n', v: 46096, z: 'yyyy-mm-dd' };   // Excel の日付（2026-03-15）
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'S');
  const back = XLSX.read(new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })), options);
  const aoa = XLSX.utils.sheet_to_json(back.Sheets.S, { header: 1, raw: true, defval: null, blankrows: true })
    .map(r => r.map(v => (Object.prototype.toString.call(v) === '[object Date]' ? toISODate(v) : v)));
  assert.deepEqual(aoa, [['日付', '試合', 'xG'], ['2026-03-15', 'A - B', 1.25], ['2026-07-01', 'C - D', 0]]);
  process.exit(0);
}

const url = pick(/const XLSX_URL = '([^']+)'/, 'XLSX_URL');
const sri = pick(/const XLSX_SRI = '([^']*)'/, 'XLSX_SRI');
const res = await fetch(url);
assert.equal(res.status, 200, `${url} を取得できません（${res.status}）`);
const body = Buffer.from(await res.arrayBuffer());
const actual = `sha384-${createHash('sha384').update(body).digest('base64')}`;
assert.equal(res.headers.get('access-control-allow-origin'), '*', '別のサイトからの読み込み（CORS）が許可されていません');
assert.equal(sri, actual, `部品の内容が XLSX_SRI と一致しません（取得した内容：${actual}）`);
const file = join(mkdtempSync(join(tmpdir(), 'xlsx-')), 'xlsx.full.min.cjs');
writeFileSync(file, body);
for (const TZ of ['Asia/Tokyo', 'UTC', 'America/New_York']) {
  execFileSync(process.execPath, [fileURLToPath(import.meta.url), file], { env: { ...process.env, TZ }, stdio: 'inherit' });
  console.log(`OK  日付と数値の読み取り（${TZ}）`);
}
