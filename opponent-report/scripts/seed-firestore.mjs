// JSON バンドルと画像フォルダを Firestore に一括投入する（firebase-admin。ルールを通らないので取り扱い注意）。
//
//   エミュレーター: FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 node scripts/seed-firestore.mjs --project demo-opponent-report data/demo.json --images data/demo-images
//   本番:           GOOGLE_APPLICATION_CREDENTIALS=sa.json node scripts/seed-firestore.mjs --project <プロジェクトID> --database <データベースID> team.json --images photos/
//                   （--database を省略すると環境変数 FIRESTORE_DATABASE_ID、なければ (default)）
//
// 画像フォルダのファイル名は <person_id>.(jpg|png)。チームのロゴは team-<team_id>.png。1 枚 600KB 以下。
import { readFileSync, readdirSync } from 'node:fs';
import { resolve, extname, basename } from 'node:path';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { bundleToWrites } from '../src/shared/import.js';

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const projectId = opt('--project') || process.env.GCLOUD_PROJECT;
const imagesDir = opt('--images');
const databaseId = opt('--database') || process.env.FIRESTORE_DATABASE_ID || '(default)';
const file = args.find((a, i) => !a.startsWith('--') && !['--images', '--project', '--database'].includes(args[i - 1]));
if (!file || !projectId) {
  console.error('使い方: node scripts/seed-firestore.mjs --project <ID> [--database <ID>] <bundle.json> [--images <dir>]');
  process.exit(2);
}
console.log(`投入先: ${process.env.FIRESTORE_EMULATOR_HOST ? `エミュレーター ${process.env.FIRESTORE_EMULATOR_HOST}` : `本番 ${projectId}`}（データベース ${databaseId}）`);

initializeApp({ projectId });
const db = databaseId === '(default)' ? getFirestore() : getFirestore(databaseId);
const bundle = JSON.parse(readFileSync(resolve(file), 'utf8'));
const { writes, errors, warnings, counts } = bundleToWrites(bundle);
for (const w of warnings) console.warn('注意:', w);
if (errors.length) {
  for (const e of errors) console.error('誤り:', e);
  process.exit(1);
}

const all = writes.map((w) => ({ ...w, data: { ...w.data, updated_at: FieldValue.serverTimestamp() }, fields: [...w.fields, 'updated_at'] }));

if (imagesDir) {
  const TYPES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png' };
  const people = new Set((bundle.people || []).map((p) => p.id));
  const teams = new Set((bundle.teams || []).map((t) => t.id));
  const stamp = Date.now().toString(36);
  let n = 0;
  for (const f of readdirSync(imagesDir)) {
    const mime = TYPES[extname(f).toLowerCase()];
    if (!mime) { console.warn(`注意: ${f} は JPEG / PNG ではないのでスキップ`); continue; }
    const name = basename(f, extname(f));
    const isTeam = name.startsWith('team-') && teams.has(name.slice(5));
    if (!isTeam && !people.has(name)) { console.warn(`注意: ${f} に対応する人物・チームがバンドルにありません（スキップ）`); continue; }
    const data = readFileSync(resolve(imagesDir, f)).toString('base64');
    if (data.length >= 900000) { console.error(`誤り: ${f} が大きすぎます（600KB 以下に縮小してください）`); process.exit(1); }
    const id = isTeam ? name.slice(5) : name;
    const key = `${isTeam ? 't' : 'p'}_${id}_${stamp}`;
    all.push({ path: `photos/${key}`, data: { mime, data, subject: `${isTeam ? 'logo' : 'person'}:${id}`, updated_at: FieldValue.serverTimestamp() }, fields: null });
    all.push({ path: isTeam ? `teams/${id}` : `people/${id}`, data: { [isTeam ? 'logo_key' : 'photo_key']: key }, fields: [isTeam ? 'logo_key' : 'photo_key'] });
    n++;
  }
  console.log(`画像 ${n} 件`);
}

for (let i = 0; i < all.length; i += 200) {
  const batch = db.batch();
  for (const w of all.slice(i, i + 200)) {
    if (w.fields) batch.set(db.doc(w.path), w.data, { mergeFields: w.fields });
    else batch.set(db.doc(w.path), w.data);
  }
  await batch.commit();
}
console.log('投入しました:', counts);
