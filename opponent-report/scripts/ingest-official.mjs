// 公式サイトからチーム・スタッフ・選手の情報と写真を取得し、Firestore に登録する（GitHub Actions から 5 分ごとに実行）。
//
//   node scripts/ingest-official.mjs --project <ID> [--database <ID>] --check [--refresh-stale]
//       処理待ちの件数を数える（GITHUB_OUTPUT があれば pending=<件数> を書く）。
//       --refresh-stale [--refresh-limit 4]: 公式サイトが登録されていて、最後の取得から 7 日以上たったチームのうち、
//       古い順に最大 4 件の取得依頼を作る（毎晩。生成 AI の無料枠の回数を日ごとに分散する）。
//       30 分以上「取得中」のままの依頼は、中断したとみなして失敗にする。
//   node scripts/ingest-official.mjs --project <ID> [--database <ID>] --process [--limit 3]
//       処理待ちの依頼（ingestRequests/{チーム ID} の status が pending）を処理する。
//
// 認証：GOOGLE_APPLICATION_CREDENTIALS（Firebase）、GEMINI_API_KEY（Gemini API の無料枠。既定）
//       または ANTHROPIC_API_KEY（Claude API。従量課金。GEMINI_API_KEY がないときだけ使う）。
// テスト用（エミュレーター接続時だけ有効）：--fake-extractor <モジュール>、--allow-private（127.0.0.1 の模擬サイトを読む）
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { bundleToWrites, ID_RE } from '../src/shared/import.js';
import { SiteFetcher, playwrightRenderer } from '../src/ingest/html.mjs';
import { planIngest } from '../src/ingest/plan.mjs';
import { choosePages, scoreLink } from '../src/ingest/pages.mjs';
import { extractorFromEnv } from '../src/ingest/extract.mjs';
import { fetchImage } from '../src/ingest/photos.mjs';

const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const has = (n) => args.includes(n);
const projectId = opt('--project') || process.env.FIREBASE_PROJECT_ID || process.env.GCLOUD_PROJECT;
const databaseId = opt('--database') || process.env.FIRESTORE_DATABASE_ID || '(default)';
const emulator = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
const limitN = Number(opt('--limit') || 3);
const refreshLimit = Number(opt('--refresh-limit') || 4);
const STALE_DAYS = 7;
const RUNNING_TIMEOUT_MIN = 30;

if (!projectId || (!has('--check') && !has('--process'))) {
  console.error('使い方: node scripts/ingest-official.mjs --project <ID> [--database <ID>] (--check [--refresh-stale] | --process [--limit N])');
  process.exit(2);
}
if ((opt('--fake-extractor') || has('--allow-private')) && !emulator) {
  console.error('--fake-extractor と --allow-private はエミュレーター接続時だけ使えます');
  process.exit(2);
}

initializeApp({ projectId });
const db = databaseId === '(default)' ? getFirestore() : getFirestore(databaseId);
const log = (s) => console.log(s);
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' }); // YYYY-MM-DD（日本時間）
const runUrl = process.env.GITHUB_RUN_ID ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}` : null;

if (has('--check')) await check();
if (has('--process')) await processPending();

// ---- 確認 ----

async function check() {
  const now = Date.now();
  // 中断した依頼を失敗にする
  const running = await db.collection('ingestRequests').where('status', '==', 'running').get();
  for (const d of running.docs) {
    const started = d.get('started_at')?.toMillis?.() ?? 0;
    if (now - started > RUNNING_TIMEOUT_MIN * 60_000) {
      await d.ref.set({ status: 'error', message: '取得処理が途中で止まりました。もう一度取得してください。', finished_at: FieldValue.serverTimestamp() }, { merge: true });
      log(`中断した依頼を失敗にしました: ${d.id}`);
    }
  }
  if (has('--refresh-stale')) {
    const teams = await db.collection('teams').where('official_url', '>', '').get();
    const stale = teams.docs
      .map((t) => ({ t, fetched: t.get('official_fetched_at')?.toMillis?.() ?? 0 }))
      .filter((x) => now - x.fetched >= STALE_DAYS * 86_400_000)
      .sort((a, b) => a.fetched - b.fetched);
    let made = 0;
    for (const { t } of stale) {
      if (made >= refreshLimit) { log(`今夜の定期更新は ${refreshLimit} 件までにしました（残りは翌日以降）`); break; }
      const ref = db.collection('ingestRequests').doc(t.id);
      const created = await db.runTransaction(async (tx) => {
        const cur = await tx.get(ref);
        if (cur.exists && ['pending', 'running', 'review'].includes(cur.get('status'))) return false;
        tx.set(ref, { team_id: t.id, status: 'pending', requested_by: 'schedule', requested_at: FieldValue.serverTimestamp() });
        return true;
      });
      if (created) { made += 1; log(`定期更新の依頼を作りました: ${t.id}`); }
    }
  }
  const pending = (await db.collection('ingestRequests').where('status', '==', 'pending').get()).size;
  log(`処理待ち: ${pending} 件`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `pending=${pending}\n`);
}

// ---- 処理 ----

async function makeExtractor() {
  const fake = opt('--fake-extractor');
  if (fake) {
    const mod = await import(pathToFileURL(resolve(fake)).href);
    return new mod.FakeExtractor();
  }
  return extractorFromEnv(process.env, log);
}

async function processPending() {
  const snap = await db.collection('ingestRequests').where('status', '==', 'pending').limit(limitN).get();
  if (snap.empty) { log('処理待ちの依頼はありません'); return; }
  const extractor = await makeExtractor();
  const render = emulator ? null : await playwrightRenderer(log);
  try {
    for (const d of snap.docs) {
      const claimed = await db.runTransaction(async (tx) => {
        const cur = await tx.get(d.ref);
        if (!cur.exists || cur.get('status') !== 'pending') return null;
        tx.set(d.ref, { status: 'running', started_at: FieldValue.serverTimestamp(), message: '公式サイトから取得しています', run_url: runUrl }, { merge: true });
        return cur.data();
      });
      if (!claimed) continue;
      const teamId = d.id;
      log(`\n== ${teamId}`);
      try {
        if (!extractor) throw new Error('生成 AI の API キー（GitHub のシークレット GEMINI_API_KEY）が登録されていません');
        const result = await ingestTeam(teamId, { extractor, render, force: claimed.force === true });
        await d.ref.set({ ...result, finished_at: FieldValue.serverTimestamp(), force: FieldValue.delete() }, { merge: true });
        log(`${result.status}: ${result.message}`);
      } catch (e) {
        console.error(e);
        await d.ref.set({ status: 'error', message: String(e.message || e).slice(0, 500), finished_at: FieldValue.serverTimestamp(), force: FieldValue.delete() }, { merge: true });
        await db.collection('teams').doc(teamId).set({ official_status: 'error' }, { merge: true }).catch(() => {});
      }
    }
  } finally {
    await render?.close?.();
  }
}

async function ingestTeam(teamId, { extractor, render, force }) {
  if (!ID_RE.test(teamId)) throw new Error('チーム ID が不正です');
  const teamRef = db.collection('teams').doc(teamId);
  const teamSnap = await teamRef.get();
  if (!teamSnap.exists) throw new Error('チームが登録されていません');
  const team = teamSnap.data();
  const officialUrl = team.official_url;
  if (!officialUrl || !/^https?:\/\//.test(officialUrl)) throw new Error('公式サイトの URL が登録されていません（データ管理画面で登録してください）');

  // 1. ページの取得と選択
  const fetcher = new SiteFetcher({ render, log, delayMs: emulator ? 0 : 1000 });
  const home = await fetcher.page(officialUrl);
  const warnings = [];
  // 読むページを規則で選ぶ（生成 AI は使わない）。選手一覧が見つからなければ、チームのページからもう 1 段たどる
  const pages = [];
  const visited = new Set([home.url, officialUrl]);
  const fetchPage = async (url) => {
    visited.add(url);
    try {
      const p = await fetcher.page(url);
      pages.push(p);
      return p;
    } catch (e) {
      warnings.push(`ページを読めませんでした: ${e.message}`);
      return null;
    }
  };
  const picked = choosePages(home, officialUrl);
  for (const p of picked) await fetchPage(p.url);
  // 登録した URL 自体が選手一覧のページのこともある
  let squadFound = scoreLink({ text: home.title, url: home.url }).squad >= 4 || picked.some((p) => p.kind === 'squad' && p.strong);
  if (!squadFound) {
    for (const from of [...pages]) {
      const next = choosePages(from, officialUrl, { exclude: visited, max: 4 }).find((p) => p.kind === 'squad' && p.strong);
      if (next && await fetchPage(next.url)) { squadFound = true; break; }
    }
  }
  if (!squadFound) {
    warnings.push('選手一覧のページが見つかりませんでした。選手一覧のページの URL を公式サイトとして登録すると、そのページを直接読みます');
  }
  // 登録した URL のページ（エンブレム・チームカラーなどがあることが多い）も必ず含める。文字数の上限では選んだページを優先する
  pages.push(home);
  log(`読んだページ: ${pages.map((p) => `${p.url}${p.rendered ? '（描画）' : ''}`).join(', ')}`);

  // 2. 既存のデータ
  const rosterSnap = await teamRef.collection('roster').get();
  const roster = rosterSnap.docs.map((x) => x.data());
  const people = new Map();
  await loadPeople(people, roster.map((m) => m.person_id));

  // 3. 取り出し
  const existingNames = [...people.values()].map((p) => p.name_ja).filter(Boolean);
  const extracted = await extractor.extractTeam(pages, { teamName: team.name_ja, existingNames });

  // 4. 書き込み内容を決める（新しい人物 ID に既存の文書があれば、それも見てから決め直す）
  let plan = planIngest({ teamId, extracted, existing: { team, roster, people }, today: today(), force });
  const unseen = plan.bundle.people.map((p) => p.id).filter((id) => !people.has(id));
  if (await loadPeople(people, unseen)) plan = planIngest({ teamId, extracted, existing: { team, roster, people }, today: today(), force });
  warnings.push(...plan.warnings);
  const usage = extractor.usage ? { ...extractor.usage } : null;
  if (plan.anomalies.length) {
    await teamRef.set({ official_status: 'review' }, { merge: true });
    return { status: 'review', message: `確認が必要です：${plan.anomalies.join(' / ')}`, warnings: warnings.slice(0, 40), summary: plan.summary, usage };
  }

  // 5. 検証（既存の取り込みと同じ検証）。必須の name_ja は既存の値で補う（書き換えにはならない）
  for (const row of plan.bundle.teams) if (!row.name_ja) row.name_ja = team.name_ja;
  for (const row of plan.bundle.people) if (!row.name_ja) row.name_ja = people.get(row.id)?.name_ja;
  const { writes, errors } = bundleToWrites(plan.bundle);
  if (errors.length) throw new Error(`取得結果の検証で誤りがありました：${errors.slice(0, 5).join(' / ')}`);

  // 6. 書き込み
  const fetchedAt = FieldValue.serverTimestamp();
  let batch = db.batch();
  let n = 0;
  for (const w of writes) {
    const meta = plan.auto.get(w.path);
    const data = { ...w.data, updated_at: FieldValue.serverTimestamp() };
    const fields = [...w.fields, 'updated_at'];
    if (meta) {
      data.auto = { fetched_at: fetchedAt, source_url: meta.source_url || officialUrl };
      fields.push('auto.fetched_at', 'auto.source_url');
      if (meta.fields.length) { data.auto.fields = FieldValue.arrayUnion(...meta.fields); fields.push('auto.fields'); }
      if (meta.created) { data.auto.created = true; fields.push('auto.created'); }
    }
    batch.set(db.doc(w.path), data, { mergeFields: fields });
    if (++n % 400 === 0) { await batch.commit(); batch = db.batch(); }
  }
  await batch.commit();

  // 7. 写真・エンブレム
  let photos = 0;
  for (const job of plan.photoJobs) {
    try {
      const img = await fetchImage(job.url, job.kind, { allowPrivate: has('--allow-private') });
      const ref = job.kind === 'logo' ? teamRef : db.collection('people').doc(job.id);
      const field = job.kind === 'logo' ? 'logo_key' : 'photo_key';
      const old = (await ref.get()).get(field);
      const key = `${job.kind === 'logo' ? 't' : 'p'}_${job.id}_${Date.now().toString(36)}`;
      const b = db.batch();
      b.set(db.collection('photos').doc(key), { mime: img.mime, data: img.data, subject: `${job.kind === 'logo' ? 'logo' : 'person'}:${job.id}`, updated_at: FieldValue.serverTimestamp() });
      b.set(ref, {
        [field]: key,
        auto: { fields: FieldValue.arrayUnion(field), [job.kind === 'logo' ? 'crest_url' : 'photo_url']: job.url },
        updated_at: FieldValue.serverTimestamp(),
      }, { merge: true });
      if (old && old !== key && ID_RE.test(old)) b.delete(db.collection('photos').doc(old));
      await b.commit();
      photos += 1;
    } catch (e) {
      warnings.push(`写真を取得できませんでした（${job.id}）: ${e.message}`);
    }
  }

  await teamRef.set({ official_fetched_at: FieldValue.serverTimestamp(), official_status: 'done' }, { merge: true });
  const s = plan.summary;
  const message = `選手 ${s.players} 人、スタッフ ${s.staff} 人を反映しました（写真 ${photos} 枚を更新${s.departed ? `、${s.departed} 人を退団扱い` : ''}）`;
  return { status: 'done', message, warnings: warnings.slice(0, 40), summary: { ...s, photos }, usage: usage ? { ...usage, provider: extractor.provider || null } : null, pages: pages.map((p) => p.url) };
}

/** 人物の文書を読み込む（新しく読み込んだものがあれば true） */
async function loadPeople(map, ids) {
  const want = [...new Set(ids)].filter((id) => ID_RE.test(id) && !map.has(id));
  let added = false;
  for (let i = 0; i < want.length; i += 100) {
    const refs = want.slice(i, i + 100).map((id) => db.collection('people').doc(id));
    for (const s of await db.getAll(...refs)) if (s.exists) { map.set(s.id, s.data()); added = true; }
  }
  return added;
}
