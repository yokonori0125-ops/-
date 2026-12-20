// 以前の公開先（GitHub Pages）に置く「移転のお知らせ」ページを作る。データや設定は含めない。
//   node scripts/pages-redirect.mjs build/site.json build/pages-redirect
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [siteFile, outDir] = process.argv.slice(2);
if (!siteFile || !outDir) {
  console.error('使い方: node scripts/pages-redirect.mjs <site.json> <出力フォルダ>');
  process.exit(2);
}
const { url } = JSON.parse(readFileSync(siteFile, 'utf8'));
const u = new URL(url);
if (u.protocol !== 'https:' || !/\.(web\.app|firebaseapp\.com)$/.test(u.hostname)) {
  console.error(`公開先の URL が想定外です: ${url}`);
  process.exit(1);
}
const base = `${u.origin}/`;
const esc = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const page = (target) => `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<meta http-equiv="refresh" content="0; url=${esc(target)}">
<title>移転しました</title>
</head>
<body>
<p>このページは移転しました。<a href="${esc(target)}">新しいページを開く</a></p>
</body>
</html>
`;
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'index.html'), page(base));
writeFileSync(join(outDir, 'admin.html'), page(`${base}admin.html`));
writeFileSync(join(outDir, '404.html'), page(base));
writeFileSync(join(outDir, 'robots.txt'), 'User-agent: *\nDisallow: /\n');
console.log(`移転のお知らせを作りました（${base}）`);
