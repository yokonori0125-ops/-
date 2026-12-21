// エミュレーターの中で実行する：デモデータを入れて、ルールのテストと E2E を走らせる。
// 画面は Hosting エミュレーター（firebase.json の hosting 設定そのまま）が配信する。
//   firebase emulators:exec --only auth,firestore,hosting --project demo-opponent-report "node tests/run-e2e.mjs"
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const root = resolve(new URL('..', import.meta.url).pathname);
const env = { ...process.env, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8', FIRESTORE_EMULATOR_HOST: process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080' };
execFileSync(process.execPath, [resolve(root, 'scripts/seed-firestore.mjs'), '--project', 'demo-opponent-report', 'data/demo.json', '--images', 'data/demo-images'], { cwd: root, env, stdio: 'inherit' });
execFileSync(process.execPath, ['--test', 'tests/rules.test.mjs'], { cwd: root, env, stdio: 'inherit' });
execFileSync(process.execPath, ['--test', 'tests/ingest.test.mjs'], { cwd: root, env, stdio: 'inherit' });
execFileSync(process.execPath, ['--test', 'tests/skillcorner-ingest.test.mjs'], { cwd: root, env, stdio: 'inherit' });
execFileSync(process.execPath, [resolve(root, 'tests/e2e.mjs'), ...process.argv.slice(2)], { cwd: root, env, stdio: 'inherit' });
