// JSON バンドルを D1 に投入する（wrangler 経由）。画像フォルダを渡すと R2 にも入れる。
//
//   node scripts/seed.mjs --local  data/demo.json [--images data/demo-images]
//   node scripts/seed.mjs --remote data/xxx.json  [--images path/to/photos]
//
// 画像フォルダのファイル名は <person_id>.(jpg|png|webp)。チームのロゴは team-<team_id>.(…)。
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { resolve, dirname, extname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundleToStatements, toSqlScript } from '../src/shared/import.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const target = args.includes('--remote') ? '--remote' : '--local';
const imgIdx = args.indexOf('--images');
const imagesDir = imgIdx >= 0 ? resolve(args[imgIdx + 1]) : null;
const file = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--images');
if (!file) {
  console.error('使い方: node scripts/seed.mjs --local|--remote <bundle.json> [--images <dir>]');
  process.exit(2);
}

const config = readFileSync(resolve(root, 'wrangler.jsonc'), 'utf8');
const bucket = config.match(/"bucket_name"\s*:\s*"([^"]+)"/)[1];
const wrangler = (...a) => execFileSync('npx', ['wrangler', ...a], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] }).toString();

const bundle = JSON.parse(readFileSync(resolve(file), 'utf8'));
const { statements, errors, warnings, counts } = bundleToStatements(bundle);
for (const w of warnings) console.warn('注意:', w);
if (errors.length) {
  for (const e of errors) console.error('誤り:', e);
  process.exit(1);
}

const TYPES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
const imageUpdates = [];
if (imagesDir) {
  const personIds = new Set((bundle.people || []).map((p) => p.id));
  const teamIds = new Set((bundle.teams || []).map((t) => t.id));
  for (const f of readdirSync(imagesDir)) {
    const ext = extname(f).toLowerCase();
    if (!TYPES[ext]) continue;
    const name = basename(f, extname(f));
    const isTeam = name.startsWith('team-') && teamIds.has(name.slice(5));
    if (!isTeam && !personIds.has(name)) { console.warn(`注意: ${f} に対応する人物・チームがバンドルにありません（スキップ）`); continue; }
    const key = isTeam ? `teams/${name.slice(5)}${ext}` : `people/${name}${ext}`;
    wrangler('r2', 'object', 'put', `${bucket}/${key}`, '--file', resolve(imagesDir, f), '--content-type', TYPES[ext], target);
    imageUpdates.push(isTeam
      ? { sql: 'UPDATE teams SET logo_key = ? WHERE id = ?', params: [key, name.slice(5)] }
      : { sql: 'UPDATE people SET photo_key = ? WHERE id = ?', params: [key, name] });
  }
  console.log(`R2 に画像 ${imageUpdates.length} 件を入れました`);
}

mkdirSync(resolve(root, '.wrangler'), { recursive: true });
const sqlFile = resolve(root, '.wrangler/seed.sql');
writeFileSync(sqlFile, toSqlScript([...statements, ...imageUpdates]));
wrangler('d1', 'execute', 'DB', target, '--file', sqlFile, '--yes');
console.log(`D1（${target.slice(2)}）に投入しました:`, counts);
