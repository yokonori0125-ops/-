// SkillCorner API から対戦相手の試合を取得し、保持時・非保持時の形を推定して Firestore に登録する（GitHub Actions から実行）。
// SkillCorner のチーム ID の入力は要らない：まだ決まっていないチームは、チーム名（英字名・略称・ID）と契約している大会のチーム名を
// 突き合わせて自動で決める（src/skillcorner/resolve.mjs）。候補が絞れないときは「要確認」にして候補を返し、管理者が画面で選ぶ。
//
//   node scripts/ingest-skillcorner.mjs --project <ID> [--database <ID>] --check [--refresh-stale]
//       処理待ちの件数を数える（GITHUB_OUTPUT があれば pending=<件数> を書く）。
//       --refresh-stale：SkillCorner のチームが決まっていて最後の取得から 20 時間以上たったチームと、
//       まだ一度も依頼していないチーム（最大 --new-limit 件、既定 10）の取得依頼を作る（毎晩）。
//       30 分以上「取得中」のままの依頼は、中断したとみなして失敗にする。
//   node scripts/ingest-skillcorner.mjs --project <ID> [--database <ID>] --process [--limit 3] [--matches 15]
//       処理待ちの依頼（shapeRequests/{チーム ID} の status が pending）を処理する。1 チームにつき直近 --matches 試合。
//   node scripts/ingest-skillcorner.mjs --search <チーム名の一部>
//       SkillCorner のチーム ID を探す（確認用。結果は標準出力と、GitHub Actions の実行結果の Summary に出す）。Firebase は使わない。
//   node scripts/ingest-skillcorner.mjs --inspect <チーム名の一部>
//       API の応答にある項目と、値が入っている数を表にする（確認用。値は出さない）。Firebase は使わない。
//
// 認証：GOOGLE_APPLICATION_CREDENTIALS（Firebase）、SKILLCORNER_USERNAME・SKILLCORNER_PASSWORD（SkillCorner API の Basic 認証）。
// テスト用（エミュレーター接続時だけ有効）：環境変数 SKILLCORNER_API_BASE（模擬の API）。
import { appendFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { ID_RE } from '../src/shared/import.js';
import { createClient } from '../src/skillcorner/api.mjs';
import { METHOD_VERSION, parseCsv, rolePriorFromJson } from '../src/skillcorner/estimate.mjs';
import { competitionFor, estimateMatch, linkMatch, matchView, matchWrite, playerMatcher } from '../src/skillcorner/plan.mjs';
import { statsTable } from '../src/skillcorner/inspect.mjs';
import { contractedTeams, resolveTeam } from '../src/skillcorner/resolve.mjs';

const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const has = (n) => args.includes(n);
const projectId = opt('--project') || process.env.FIREBASE_PROJECT_ID || process.env.GCLOUD_PROJECT;
const databaseId = opt('--database') || process.env.FIRESTORE_DATABASE_ID || '(default)';
const emulator = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
const limitN = Number(opt('--limit') || 3);
const matchesN = Math.max(1, Math.min(40, Number(opt('--matches') || 15)));
const newLimit = Number(opt('--new-limit') || 10);
const STALE_HOURS = 20;
const RUNNING_TIMEOUT_MIN = 30;
let candidateCache = null; // 契約範囲のチーム一覧（1 回の実行で 1 度だけ取る）
const log = (s) => console.log(s);
const runUrl = process.env.GITHUB_RUN_ID ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}` : null;

if (process.env.SKILLCORNER_API_BASE && !emulator) {
  console.error('SKILLCORNER_API_BASE はエミュレーター接続時だけ使えます');
  process.exit(2);
}
const api = createClient(process.env, { retryDelayMs: emulator ? 10 : 2000 });

if (has('--search')) {
  await search(opt('--search'));
  process.exit(0);
}
if (has('--inspect')) {
  await inspect(opt('--inspect'));
  process.exit(0);
}
if (!projectId || (!has('--check') && !has('--process'))) {
  console.error('使い方: node scripts/ingest-skillcorner.mjs --project <ID> [--database <ID>] (--check [--refresh-stale] | --process [--limit N] [--matches N]) | --search <チーム名> | --inspect <チーム名>');
  process.exit(2);
}

initializeApp({ projectId });
const db = databaseId === '(default)' ? getFirestore() : getFirestore(databaseId);

if (has('--check')) await check();
if (has('--process')) await processPending();

// ---- チーム ID を探す ----

async function search(q) {
  if (!q) { console.error('--search にチーム名の一部を指定してください'); process.exit(2); }
  const teams = await api.getAll('/teams/', { search: q });
  const lines = ['| SkillCorner のチーム ID | 名前 | 略称 |', '| --- | --- | --- |', ...teams.map((t) => `| ${t.id} | ${String(t.name).replace(/\|/g, '/')} | ${String(t.short_name ?? '').replace(/\|/g, '/')} |`)];
  const text = `### SkillCorner のチーム検索：${q.replace(/[|<>]/g, '')}\n\n${teams.length ? lines.join('\n') : '見つかりませんでした'}\n`;
  log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
}

// ---- API の項目を調べる ----

/** 応答にある項目と、値が入っている数だけを出す（記録は公開されるので、値は出さない） */
async function inspect(q) {
  if (!q) { console.error('--inspect にチーム名の一部を指定してください'); process.exit(2); }
  const teams = await api.getAll('/teams/', { search: q });
  if (!teams.length) throw new Error('チームが見つかりません');
  const team = teams[0];
  const optional = (path) => api.get(path).then((d) => [d], (e) => { log(`${path.replace(/\d+/g, '{id}')}: ${e.status ?? '取得できません'}`); return []; });
  const list = (await api.getAll('/matches/', { team: team.id, user: true }))
    .filter((m) => m.date_time && Date.parse(m.date_time) < Date.now())
    .sort((a, b) => Date.parse(b.date_time) - Date.parse(a.date_time)).slice(0, 5);
  const matches = [];
  for (const m of list) matches.push(await api.get(`/match/${m.id}/`));
  const ours = matches.flatMap((m) => m.players.filter((p) => p.team_id === team.id));
  const parts = [
    ['チーム一覧 /teams/', teams.slice(0, 5)],
    ['チーム /teams/{id}/', await optional(`/teams/${team.id}/`)],
    ['大会 /competition_editions/', await api.getAll('/competition_editions/', { user: true })],
    ['試合 /match/{id}/（players を除く）', matches.map(({ players, ...m }) => m)],
    ['試合の選手 /match/{id}/ の players（対象チームだけ）', ours],
    ['選手 /players/{id}/', ours.length ? await optional(`/players/${ours[0].id}/`) : []],
  ];
  const text = parts.map(([t, rows]) => statsTable(t, rows)).join('\n');
  log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
}

// ---- 確認 ----

async function check() {
  const now = Date.now();
  const running = await db.collection('shapeRequests').where('status', '==', 'running').get();
  for (const d of running.docs) {
    const started = d.get('started_at')?.toMillis?.() ?? 0;
    if (now - started > RUNNING_TIMEOUT_MIN * 60_000) {
      await d.ref.set({ status: 'error', message: '取得処理が途中で止まりました。もう一度取得してください。', finished_at: FieldValue.serverTimestamp() }, { merge: true });
      log(`中断した依頼を失敗にしました: ${d.id}`);
    }
  }
  if (has('--refresh-stale')) {
    const [teams, reqs] = await Promise.all([db.collection('teams').get(), db.collection('shapeRequests').get()]);
    const requested = new Set(reqs.docs.map((d) => d.id));
    let fresh = 0;
    for (const t of teams.docs) {
      const scId = t.get('skillcorner_team_id');
      if (Number.isInteger(scId) && scId > 0) {
        const fetched = t.get('skillcorner_fetched_at')?.toMillis?.() ?? 0;
        if (now - fetched < STALE_HOURS * 3_600_000) continue;
      } else {
        // SkillCorner のチームがまだ決まっていないチーム：一度も依頼していなければ依頼する（要確認・失敗のものは画面か管理者の操作を待つ）
        if (requested.has(t.id) || fresh >= newLimit) continue;
        fresh += 1;
      }
      const ref = db.collection('shapeRequests').doc(t.id);
      const created = await db.runTransaction(async (tx) => {
        const cur = await tx.get(ref);
        if (cur.exists && ['pending', 'running'].includes(cur.get('status'))) return false;
        tx.set(ref, { team_id: t.id, status: 'pending', requested_by: 'schedule', requested_at: FieldValue.serverTimestamp() });
        return true;
      });
      if (created) log(`定期更新の依頼を作りました: ${t.id}`);
    }
  }
  const pending = (await db.collection('shapeRequests').where('status', '==', 'pending').get()).size;
  log(`処理待ち: ${pending} 件`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `pending=${pending}\n`);
}

// ---- 処理 ----

async function processPending() {
  const snap = await db.collection('shapeRequests').where('status', '==', 'pending').limit(limitN).get();
  if (snap.empty) { log('処理待ちの依頼はありません'); return; }
  const loadPrior = (f) => rolePriorFromJson(JSON.parse(readFileSync(fileURLToPath(new URL(`../data/${f}`, import.meta.url)), 'utf8')));
  const prior = { ip: loadPrior('skillcorner-role-prior.json'), base: loadPrior('skillcorner-role-prior-base.json') };
  for (const d of snap.docs) {
    const claimed = await db.runTransaction(async (tx) => {
      const cur = await tx.get(d.ref);
      if (!cur.exists || cur.get('status') !== 'pending') return null;
      tx.set(d.ref, { status: 'running', started_at: FieldValue.serverTimestamp(), message: 'SkillCorner から取得しています', run_url: runUrl, candidates: FieldValue.delete() }, { merge: true });
      return cur.data();
    });
    if (!claimed) continue;
    const teamId = d.id;
    log(`\n== ${teamId}`);
    try {
      if (!api.hasCredentials && !emulator) throw new Error('SkillCorner の認証情報（GitHub のシークレット SKILLCORNER_USERNAME・SKILLCORNER_PASSWORD）が登録されていません');
      const result = await ingestTeam(teamId, prior);
      await d.ref.set({ ...result, finished_at: FieldValue.serverTimestamp() }, { merge: true });
      log(`${result.status}: ${result.message}`);
    } catch (e) {
      console.error(e);
      await d.ref.set({ status: 'error', message: String(e.message || e).slice(0, 500), finished_at: FieldValue.serverTimestamp() }, { merge: true });
      await db.collection('teams').doc(teamId).set({ skillcorner_status: 'error' }, { merge: true }).catch(() => {});
    }
  }
}

async function ingestTeam(teamId, prior) {
  if (!ID_RE.test(teamId)) throw new Error('チーム ID が不正です');
  const teamRef = db.collection('teams').doc(teamId);
  const teamSnap = await teamRef.get();
  if (!teamSnap.exists) throw new Error('チームが登録されていません');
  let scTeamId = teamSnap.get('skillcorner_team_id');
  let resolvedNote = '';
  if (!Number.isInteger(scTeamId) || scTeamId <= 0) {
    // 0. SkillCorner のチームをチーム名から決める
    const r = resolveTeam({ id: teamId, ...teamSnap.data() }, await candidates());
    if (r.status !== 'matched') {
      await teamRef.set({ skillcorner_status: 'review', skillcorner_candidates: r.candidates }, { merge: true });
      log(`要確認: ${r.reason}`);
      return { status: 'review', message: `SkillCorner のチームを自動で決められませんでした：${r.reason}`, candidates: r.candidates };
    }
    scTeamId = r.team.id;
    await teamRef.set({ skillcorner_team_id: scTeamId, skillcorner_team_name: r.team.name, skillcorner_matched_by: 'auto', skillcorner_candidates: r.candidates }, { merge: true });
    resolvedNote = `SkillCorner のチームを「${r.team.name}」（一致度 ${Math.round(r.team.score * 100)}%）に自動で決めました。`;
    log(resolvedNote);
  }

  // 前回と違う SkillCorner のチームが選ばれた（管理者の選び直し）：前のチームの試合として自動で作った試合を消し、
  // 手入力の試合に足した推定を外す
  const prevScTeam = teamSnap.get('skillcorner_ingested_team_id');
  let removed = 0;
  if (Number.isInteger(prevScTeam) && prevScTeam !== scTeamId) {
    const batch = db.batch();
    for (const m of (await teamRef.collection('matches').where('sc_match_id', '>', 0).get()).docs.map((x) => x.data())) {
      const ref = teamRef.collection('matches').doc(m.id);
      if (m.auto?.created && m.auto?.source === 'skillcorner') batch.delete(ref);
      else batch.update(ref, { sc_match_id: FieldValue.delete(), shapes_auto: FieldValue.delete() });
      removed += 1;
    }
    batch.set(teamRef, { skillcorner_ingested_team_id: scTeamId, skillcorner_fetched_at: FieldValue.delete() }, { merge: true });
    await batch.commit();
    log(`前の SkillCorner のチーム（${prevScTeam}）の試合 ${removed} 件を片付けました`);
  }

  // 1. SkillCorner の試合一覧（契約で使える大会だけ）。終わった試合の新しい順に
  const list = (await api.getAll('/matches/', { team: scTeamId, user: true }))
    .filter((m) => m.date_time && Date.parse(m.date_time) < Date.now())
    .sort((a, b) => Date.parse(b.date_time) - Date.parse(a.date_time))
    .slice(0, matchesN);
  if (!list.length) throw new Error(`SkillCorner に試合がありません（チーム ID ${scTeamId}。契約の大会に含まれているか確認してください）`);

  // 2. 既存のデータ
  const [matchSnap, rosterSnap] = await Promise.all([teamRef.collection('matches').get(), teamRef.collection('roster').get()]);
  const existing = matchSnap.docs.map((x) => x.data());
  const roster = rosterSnap.docs.map((x) => x.data());
  const people = new Map();
  const ids = [...new Set(roster.filter((m) => m.role === 'player').map((m) => m.person_id))].filter((id) => ID_RE.test(id));
  for (let i = 0; i < ids.length; i += 100) {
    for (const s of await db.getAll(...ids.slice(i, i + 100).map((id) => db.collection('people').doc(id)))) if (s.exists) people.set(s.id, s.data());
  }
  const knownComps = new Set();

  // 3. 試合ごとに取得・推定して書き込む
  const warnings = [];
  const summary = { matches: 0, reused: 0, created: 0, linked: 0, in_possession: 0, out_of_possession: 0, unmapped: 0 };
  for (const item of list) {
    const scId = item.id;
    const prev = existing.find((m) => m.sc_match_id === scId);
    if (prev?.shapes_auto?.method_version === METHOD_VERSION) { summary.reused += 1; continue; } // 推定済み（方法が同じなら計算し直さない）
    let match;
    try {
      match = await api.get(`/match/${scId}/`);
    } catch (e) {
      warnings.push(`試合 ${scId} を取得できませんでした: ${e.message}`);
      continue;
    }
    const view = matchView(match, scTeamId);
    if (view.gf == null) { warnings.push(`${view.date} ${view.opponent}：スコアがまだありません`); continue; }
    let events = null;
    try {
      const res = await api.get(`/match/${scId}/dynamic_events/`, { file_format: 'csv' }, { raw: true });
      events = parseCsv(await res.text());
    } catch (e) {
      warnings.push(`${view.date} ${view.opponent}：イベントデータがまだないため、試合結果だけを登録しました（${e.status ?? e.message}。次回の取得で推定します）`);
    }
    const linked = linkMatch(existing, view, scId);
    let est = null;
    if (events) {
      est = estimateMatch({ match, events, scTeamId, prior: prior.ip, basePrior: prior.base, mapPerson: playerMatcher(roster, people, view.date) });
      est.shapes_auto.computed_at = FieldValue.serverTimestamp();
      for (const n of est.notes) warnings.push(`${view.date} ${view.opponent}：${n}`);
    }
    const comp = competitionFor(match.competition_edition);
    const w = matchWrite({ teamId, view, scMatchId: scId, competitionId: comp.id, linked, shapesAuto: est?.shapes_auto ?? null });

    const batch = db.batch();
    if (w.created && !knownComps.has(comp.id)) {
      // 大会：まだなければ作る（既にあれば、管理者が付けた名前・区分を変えない）
      const cref = db.collection('competitions').doc(comp.id);
      if (!(await cref.get()).exists) batch.set(cref, { ...comp, auto: { created: true, source: 'skillcorner' }, updated_at: FieldValue.serverTimestamp() });
      knownComps.add(comp.id);
    }
    const data = { ...w.data, updated_at: FieldValue.serverTimestamp() };
    const fields = [...w.fields, 'updated_at'];
    if (w.created) { data.auto = { created: true, source: 'skillcorner', fields: w.autoFields }; fields.push('auto'); }
    else if (w.autoFields.length) { data.auto = { fields: FieldValue.arrayUnion(...w.autoFields) }; fields.push('auto.fields'); }
    batch.set(db.doc(w.path), data, { mergeFields: fields });
    await batch.commit();
    if (w.created) existing.push({ ...w.data, auto: { created: true } });
    else Object.assign(linked, { sc_match_id: scId });

    summary.matches += 1;
    summary[w.created ? 'created' : 'linked'] += 1;
    if (est?.shapes_auto.in_possession) summary.in_possession += 1;
    if (est?.shapes_auto.out_of_possession) summary.out_of_possession += 1;
    summary.unmapped += est?.unmapped ?? 0;
    log(`${view.date} ${view.venue} ${view.opponent} ${view.gf}-${view.ga}：保持 ${est?.shapes_auto.in_possession?.formation ?? '—'}／非保持 ${est?.shapes_auto.out_of_possession?.formation ?? '—'}${w.created ? '（試合を新規作成）' : ''}`);
  }
  if (summary.unmapped) warnings.push(`選手名簿と対応しなかった選手が延べ ${summary.unmapped} 人います（図には SkillCorner の表記名を出します。公式サイトからの取得や JSON で選手を登録すると対応します）`);

  await teamRef.set({ skillcorner_fetched_at: FieldValue.serverTimestamp(), skillcorner_status: 'done', skillcorner_ingested_team_id: scTeamId }, { merge: true });
  if (removed) warnings.unshift(`SkillCorner のチームが変わったため、前のチームの試合 ${removed} 件を片付けました`);
  const message = resolvedNote + (summary.matches
    ? `${summary.matches} 試合を取り込みました（形の推定：保持時 ${summary.in_possession}、非保持時 ${summary.out_of_possession}。新規の試合 ${summary.created}、既存の試合に追加 ${summary.linked}${summary.reused ? `、推定済み ${summary.reused}` : ''}）`
    : `新しい試合はありません（推定済み ${summary.reused} 試合）`);
  return { status: 'done', message, warnings: warnings.slice(0, 40), summary };
}

/** 契約している大会のチーム（1 回の実行で 1 度だけ読む） */
async function candidates() {
  candidateCache ||= contractedTeams(api).catch((e) => { candidateCache = null; throw e; });
  return candidateCache;
}
