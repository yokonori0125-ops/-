// ブラウザで画面を操作し、PPTX と PDF を実際に出力して中身を確かめる。
// 事前に `npm run dev`（ローカル D1 にデモデータを投入済み）で Worker を起動しておく。
//   node tests/e2e.mjs [出力先フォルダ]
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';

// playwright はプロジェクトの依存に含めない（環境に入っているものを使う）
const { chromium } = createRequire(import.meta.url)('playwright');

const BASE = process.env.E2E_BASE || 'http://127.0.0.1:8787';
const outDir = resolve(process.argv[2] || '.wrangler/e2e');
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

await page.goto(`${BASE}/`);
await page.waitForSelector('.slide-frame');
await page.fill('#asOf', '2026-12-09');
await page.dispatchEvent('#asOf', 'change');
await page.fill('#matchLabel', 'ACLE ラウンド16 第1戦');
await page.fill('#matchDate', '2027-02-17');
await page.fill('#author', '分析担当');
await page.check('#sec-appendix');
await page.waitForFunction(() => document.querySelector('#status').textContent.includes('サンプル・ユナイテッド'));
await page.waitForTimeout(600);
const count = await page.locator('.slide-frame').count();
console.log(`preview: ${count} slides`);
assert.ok(count >= 8, 'スライドが足りません');
assert.equal(await page.inputValue('#note-system_summary') !== '', true, 'メモの初期値が入っていません');
await page.screenshot({ path: `${outDir}/preview.png`, fullPage: false });

async function exportFile(button, ext) {
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.click(button)]);
  const path = `${outDir}/report.${ext}`;
  await dl.saveAs(path);
  assert.match(dl.suggestedFilename(), new RegExp(`_対戦相手レポート_2026-12-09\\.${ext}$`));
  return path;
}

const pptxPath = await exportFile('#btn-pptx', 'pptx');
const zip = await JSZip.loadAsync(readFileSync(pptxPath));
const slideFiles = Object.keys(zip.files).filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f));
console.log(`pptx: ${slideFiles.length} slides`);
assert.equal(slideFiles.length, count);
const s2 = await zip.file('ppt/slides/slide2.xml').async('string');
assert.ok(s2.includes('直近5試合の戦績'), 'PPTX に見出しがありません');
assert.ok(s2.includes('<a:tbl>'), 'PPTX の表が編集可能な表になっていません');

const pdfPath = await exportFile('#btn-pdf', 'pdf');
const pdf = await PDFDocument.load(readFileSync(pdfPath));
console.log(`pdf: ${pdf.getPageCount()} pages`);
assert.equal(pdf.getPageCount(), count);

// API の入力チェック
const bad = await page.request.get(`${BASE}/api/report?team=../x&asOf=2026-12-09`);
assert.equal(bad.status(), 400);
const unauth = await page.request.post(`${BASE}/api/admin/import`, { data: {} });
assert.equal(unauth.status(), 401);

assert.deepEqual(errors, [], `ブラウザでエラー: ${errors.join('\n')}`);
await browser.close();
console.log(`ok — 出力: ${outDir}`);
