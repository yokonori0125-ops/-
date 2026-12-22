// Firebase（Google Cloud）とのやり取り：ログイン、権限、レポート用データの読み込み、投入、写真。
import { initializeApp } from 'firebase/app';
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signOut as fbSignOut, onAuthStateChanged,
  connectAuthEmulator, signInWithCredential,
} from 'firebase/auth';
import {
  getFirestore, connectFirestoreEmulator, doc, getDoc, getDocs, setDoc, deleteDoc, collection,
  query, where, orderBy, limit, writeBatch, serverTimestamp, onSnapshot, arrayRemove, deleteField,
} from 'firebase/firestore';
import { buildReport } from '../shared/report.js';
import { bundleToWrites, ID_RE } from '../shared/import.js';
import { cleanNameEn, teamIdFrom } from '../skillcorner/resolve.mjs';

let auth;
let db;
let emulator = false;
let myEmail = null;

export async function initFirebase() {
  const res = await fetch('config.json', { cache: 'no-store' });
  if (!res.ok) throw new Error('config.json を読み込めません（ビルド設定を確認してください）');
  const cfg = await res.json();
  const app = initializeApp(cfg.firebase);
  auth = getAuth(app);
  // データベース ID が (default) 以外のときは config.json の firestoreDatabaseId で指定する
  db = cfg.firestoreDatabaseId ? getFirestore(app, cfg.firestoreDatabaseId) : getFirestore(app);
  if (cfg.emulator) {
    emulator = true;
    connectAuthEmulator(auth, cfg.emulator.auth, { disableWarnings: true });
    connectFirestoreEmulator(db, cfg.emulator.firestoreHost, cfg.emulator.firestorePort);
    // E2E テスト用のログイン（エミュレーター接続時だけ）
    window.__testSignIn = (email) => signInWithCredential(auth, GoogleAuthProvider.credential(JSON.stringify({ sub: email, email, email_verified: true })));
  }
  return cfg;
}

export const isEmulator = () => emulator;

export function onUser(cb) {
  return onAuthStateChanged(auth, cb);
}

export async function signIn() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  await signInWithPopup(auth, provider);
}

export const signOut = () => fbSignOut(auth);

/**
 * ログイン中の利用者の権限。'admin' | 'viewer' | null
 * オーナー（ルールに埋め込んだメールアドレス）は初回に自分を管理者として登録する。
 */
export async function accessOf(user) {
  const email = user.email.toLowerCase();
  myEmail = email;
  const ref = doc(db, 'members', email);
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) return snap.data().role;
  } catch (e) {
    if (e.code !== 'permission-denied') throw e;
  }
  try {
    await setDoc(ref, { role: 'admin', addedAt: serverTimestamp(), addedBy: email, note: 'オーナー' });
    return 'admin';
  } catch (e) {
    if (e.code === 'permission-denied') return null;
    throw e;
  }
}

const rows = (snap) => snap.docs.map((d) => d.data());

export async function listTeams() {
  const snap = await getDocs(collection(db, 'teams'));
  return rows(snap)
    .filter((t) => t.name_ja)
    .sort((a, b) => a.name_ja.localeCompare(b.name_ja, 'ja'));
}

/** レポート用データを Firestore から集め、src/shared/report.js で集計する */
/**
 * @param {{useEstimates?: boolean}} [o]  useEstimates：形の手入力がない局面は SkillCorner の推定（shapes_auto）を使う（既定 true）
 */
export async function loadReport(teamId, asOf, windowSize, { useEstimates = true } = {}) {
  if (!ID_RE.test(teamId)) throw new Error('チームが不正です');
  const teamSnap = await getDoc(doc(db, 'teams', teamId));
  if (!teamSnap.exists()) throw new Error('チームが見つかりません');
  const team = teamSnap.data();
  const [matchSnap, rosterSnap, recordSnap, compSnap] = await Promise.all([
    getDocs(query(collection(db, 'teams', teamId, 'matches'), where('match_date', '<=', asOf), orderBy('match_date', 'desc'), limit(400))),
    getDocs(collection(db, 'teams', teamId, 'roster')),
    getDocs(collection(db, 'teams', teamId, 'seasonRecords')),
    getDocs(collection(db, 'competitions')),
  ]);
  const comps = new Map(rows(compSnap).map((c) => [c.id, c]));
  const matchDocs = rows(matchSnap);
  const memberships = rows(rosterSnap).map((m) => ({ sort_order: 0, ...m }));

  const matches = [];
  const shapes = [];
  const positions = [];
  const substitutions = [];
  const structures = [];
  const scPeople = new Map(); // 名簿と対応しなかった SkillCorner の選手（図に表記名を出すための仮の人物）
  const personIds = new Set(memberships.map((m) => m.person_id));
  for (const m of matchDocs) {
    const c = comps.get(m.competition_id);
    const { shapes: sh, substitutions: manualSubs, shapes_auto: auto, substitutions_auto: autoSubs, sc_players: _players, ...rest } = m;
    matches.push({
      goals_for: null, goals_against: null, decided_in: 'regular', ...rest,
      competition_category: c?.category ?? null, competition_name: c?.name_ja ?? m.competition_id, competition_short: c?.short_name ?? null,
    });
    for (const [phase, s] of Object.entries(sh || {})) {
      shapes.push({ match_id: m.id, phase, formation: s.formation, source: 'manual' });
      for (const [slot, pid] of Object.entries(s.positions || {})) {
        positions.push({ match_id: m.id, phase, slot, person_id: pid });
        personIds.add(pid);
      }
    }
    // SkillCorner の推定：手入力のない局面だけに使う
    for (const phase of useEstimates ? ['base', 'in_possession', 'out_of_possession'] : []) {
      const s = auto?.[phase];
      if (sh?.[phase] || !s?.formation) continue;
      shapes.push({ match_id: m.id, phase, formation: s.formation, source: 'auto' });
      for (const [slot, sp] of Object.entries(s.players || {})) {
        let pid = s.positions?.[slot];
        if (pid) personIds.add(pid);
        else if (sp?.id != null) {
          pid = `sc-${sp.id}`;
          personIds.add(pid);
          scPeople.set(pid, { id: pid, name_ja: sp.name || pid, sc_number: sp.number ?? null });
        }
        if (pid) positions.push({ match_id: m.id, phase, slot, person_id: pid });
      }
      if (phase === 'out_of_possession' && s.dist?.length) structures.push({ match_id: m.id, moments: s.moments, dist: s.dist });
    }
    // 交代：手入力がなければ、SkillCorner の出場時間から作ったものを使う
    const subs = manualSubs?.length ? manualSubs : autoSubs || [];
    subs.forEach((s, i) => {
      substitutions.push({ match_id: m.id, seq: i + 1, minute: s.minute, player_out_id: s.out, player_in_id: s.in, source: manualSubs?.length ? 'manual' : 'auto' });
      personIds.add(s.out);
      personIds.add(s.in);
    });
  }
  const people = (await Promise.all([...personIds].filter((id) => ID_RE.test(id)).map((id) => getDoc(doc(db, 'people', id)))))
    .filter((s) => s.exists())
    .map((s) => s.data());
  const known = new Set(people.map((p) => p.id));
  people.push(...[...scPeople.values()].filter((p) => !known.has(p.id)));
  const careers = people.flatMap((p) => (p.coaching_career || []).map((c, i) => ({ person_id: p.id, seq: i + 1, ...c })));
  const notes = Object.entries(team.notes || {}).map(([key, body]) => ({ key, body }));
  return buildReport({
    team, asOf, window: windowSize, matches, shapes, positions, substitutions, structures,
    memberships, people, seasonRecords: rows(recordSnap), careers, notes,
  });
}

/** photos/{key} を data URL にする（なければ null） */
export async function photoDataUrl(key) {
  if (!key || !ID_RE.test(key)) return null;
  const snap = await getDoc(doc(db, 'photos', key));
  if (!snap.exists()) return null;
  const p = snap.data();
  return `data:${p.mime};base64,${p.data}`;
}

// ---- 管理 ----

export async function importBundle(bundle, onProgress = () => {}) {
  const { writes, errors, warnings, counts } = bundleToWrites(bundle);
  if (errors.length) return { ok: false, errors, warnings, counts };
  // ルールの評価は 1 回の一括書き込みあたり文書参照 20 回まで。管理者の確認が 1 書き込みにつき 1 回なので 18 件ずつ
  const CHUNK = 18;
  for (let i = 0; i < writes.length; i += CHUNK) {
    const batch = writeBatch(db);
    for (const w of writes.slice(i, i + CHUNK)) {
      // 手で入れた項目は、SkillCorner からの自動取得で上書きしないよう auto.fields から外す
      const data = { ...w.data, updated_at: serverTimestamp(), auto: { fields: arrayRemove(...w.fields) } };
      batch.set(doc(db, w.path), data, { mergeFields: [...w.fields, 'updated_at', 'auto.fields'] });
    }
    await batch.commit();
    onProgress(Math.min(writes.length, i + CHUNK), writes.length);
  }
  return { ok: true, errors, warnings, counts, writes: writes.length };
}

export async function exportTeam(teamId) {
  const teamSnap = await getDoc(doc(db, 'teams', teamId));
  if (!teamSnap.exists()) throw new Error('チームが見つかりません');
  // 自動取得の管理情報は書き出さない（再投入できる形にする）
  const strip = ({ updated_at, auto, official_url, official_fetched_at, official_status, shapes_auto, substitutions_auto, sc_match_id, sc_version, sc_players, sc_player_id, skillcorner_fetched_at, skillcorner_status, skillcorner_team_name, skillcorner_matched_by, skillcorner_candidates, skillcorner_ingested_team_id, ...rest }) => Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== null && v !== undefined));
  const { notes = {}, ...team } = strip(teamSnap.data());
  const [rosterSnap, matchSnap, recordSnap, compSnap] = await Promise.all([
    getDocs(collection(db, 'teams', teamId, 'roster')),
    getDocs(query(collection(db, 'teams', teamId, 'matches'), orderBy('match_date'))),
    getDocs(collection(db, 'teams', teamId, 'seasonRecords')),
    getDocs(collection(db, 'competitions')),
  ]);
  const memberships = rows(rosterSnap).map(strip);
  const matches = rows(matchSnap).map(strip);
  const usedComps = new Set(matches.map((m) => m.competition_id));
  const people = (await Promise.all([...new Set(memberships.map((m) => m.person_id))].map((id) => getDoc(doc(db, 'people', id)))))
    .filter((s) => s.exists()).map((s) => strip(s.data()));
  return {
    version: 1,
    teams: [team],
    competitions: rows(compSnap).filter((c) => usedComps.has(c.id)).map(strip),
    people,
    memberships,
    matches,
    manager_season_records: rows(recordSnap).map(strip),
    team_notes: Object.entries(notes).map(([key, body]) => ({ team_id: teamId, key, body })),
  };
}

export async function listRoster(teamId) {
  const roster = rows(await getDocs(collection(db, 'teams', teamId, 'roster')));
  const people = await Promise.all(roster.map((m) => getDoc(doc(db, 'people', m.person_id))));
  const order = { manager: 0, coach: 1, staff: 2, player: 3 };
  return roster
    .map((m, i) => ({ ...m, person: people[i].exists() ? people[i].data() : { id: m.person_id, name_ja: m.person_id } }))
    .sort((a, b) => order[a.role] - order[b.role] || (a.sort_order ?? 0) - (b.sort_order ?? 0) || (a.squad_number ?? 999) - (b.squad_number ?? 999));
}

/** 画像を縮小して base64 にする。写真は JPEG（最大 600×750）、ロゴは PNG（最大 512） */
async function encodeImage(file, kind) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, ng) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = () => ng(new Error('画像として読めません'));
      i.src = url;
    });
    const [maxW, maxH] = kind === 'logo' ? [512, 512] : [600, 750];
    const s = Math.min(1, maxW / img.naturalWidth, maxH / img.naturalHeight);
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * s);
    c.height = Math.round(img.naturalHeight * s);
    const ctx = c.getContext('2d');
    const mime = kind === 'logo' ? 'image/png' : 'image/jpeg';
    if (mime === 'image/jpeg') { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); }
    ctx.drawImage(img, 0, 0, c.width, c.height);
    const dataUrl = c.toDataURL(mime, 0.85);
    return { mime, data: dataUrl.slice(dataUrl.indexOf(',') + 1) };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** kind: 'person' | 'logo' */
export async function uploadImage(kind, id, file) {
  if (!ID_RE.test(id)) throw new Error('ID が不正です');
  const ref = kind === 'logo' ? doc(db, 'teams', id) : doc(db, 'people', id);
  const snap = await getDoc(ref);
  if (!snap.exists()) throw new Error('対象が見つかりません。先にデータを投入してください');
  const field = kind === 'logo' ? 'logo_key' : 'photo_key';
  const old = snap.data()[field];
  const { mime, data } = await encodeImage(file, kind);
  if (data.length >= 900000) throw new Error('画像が大きすぎます');
  const key = `${kind === 'logo' ? 't' : 'p'}_${id}_${Date.now().toString(36)}`;
  const batch = writeBatch(db);
  batch.set(doc(db, 'photos', key), { mime, data, subject: `${kind}:${id}`, updated_at: serverTimestamp() });
  batch.set(ref, { [field]: key, auto: { fields: arrayRemove(field) }, updated_at: serverTimestamp() }, { merge: true });
  if (old && old !== key && ID_RE.test(old)) batch.delete(doc(db, 'photos', old));
  await batch.commit();
  return { key, dataUrl: `data:${mime};base64,${data}` };
}

// ---- SkillCorner からの自動取得 ----

/** 取得を依頼する（取得処理は GitHub Actions が 10 分ごとに確認して実行する） */
export async function requestShapes(teamId) {
  if (!ID_RE.test(teamId)) throw new Error('チームが不正です');
  await setDoc(doc(db, 'shapeRequests', teamId), { team_id: teamId, status: 'pending', requested_by: myEmail, requested_at: serverTimestamp() });
}

/** 取得の状況を見張る。cb(依頼の内容 | null) */
export function watchShapes(teamId, cb, onError = () => {}) {
  return onSnapshot(doc(db, 'shapeRequests', teamId), (s) => cb(s.exists() ? s.data() : null), onError);
}

export async function listShapeRequests() {
  const snap = await getDocs(collection(db, 'shapeRequests'));
  return new Map(snap.docs.map((d) => [d.id, d.data()]));
}

/**
 * 管理者が、候補から SkillCorner のチームを選んで取得を依頼する（ID の入力は不要）。
 * candidate が null なら選択を外し、チーム名から自動で照合し直す。
 * @param {{id:number, name:string}|null} candidate
 */
export async function chooseSkillcornerTeam(teamId, candidate) {
  if (!ID_RE.test(teamId)) throw new Error('チームが不正です');
  if (!(await getTeam(teamId))) throw new Error('チームが見つかりません');
  const data = candidate
    ? { skillcorner_team_id: Number(candidate.id), skillcorner_team_name: String(candidate.name || ''), skillcorner_matched_by: 'admin' }
    : { skillcorner_team_id: deleteField(), skillcorner_team_name: deleteField(), skillcorner_matched_by: deleteField() };
  if (candidate && !(Number.isInteger(data.skillcorner_team_id) && data.skillcorner_team_id > 0)) throw new Error('SkillCorner のチームが不正です');
  await setDoc(doc(db, 'teams', teamId), { ...data, skillcorner_status: deleteField(), updated_at: serverTimestamp() }, { merge: true });
  await requestShapes(teamId);
}

/**
 * 英字のチーム名を保存し、その名前で SkillCorner のチームを照合し直すよう依頼する（管理者のみ）。
 * 決まっていた SkillCorner のチームは外す（処理係が新しい名前で照合し、違うチームなら前のチームの試合を片付ける）
 */
export async function saveNameEnAndRematch(teamId, nameEn) {
  if (!ID_RE.test(teamId)) throw new Error('チームが不正です');
  const name_en = cleanNameEn(nameEn);
  if (!(await getTeam(teamId))) throw new Error('チームが見つかりません');
  await setDoc(doc(db, 'teams', teamId), {
    name_en,
    skillcorner_team_id: deleteField(), skillcorner_team_name: deleteField(), skillcorner_matched_by: deleteField(),
    skillcorner_status: deleteField(), updated_at: serverTimestamp(), auto: { fields: arrayRemove('name_en') },
  }, { merge: true });
  await requestShapes(teamId);
  return name_en;
}

export async function getTeam(teamId) {
  const s = await getDoc(doc(db, 'teams', teamId));
  return s.exists() ? s.data() : null;
}

/** SkillCorner の契約範囲のチーム（登録するときの候補）。処理係がまだ一覧を作っていなければ空 */
export async function listSkillcornerCatalog() {
  const s = await getDoc(doc(db, 'skillcornerCatalog', 'teams'));
  return (s.exists() ? s.data().teams || [] : []).sort((a, b) => Number(b.recent) - Number(a.recent) || a.name.localeCompare(b.name));
}

/**
 * SkillCorner のチーム名でチームを登録し、取得を依頼する。候補（catalog）の名前と同じなら、その SkillCorner のチームに決める。
 * 候補にない名前は、処理係がチーム名から照合する
 * @returns {Promise<{id:string, name_ja:string, matched:boolean}>}
 */
export async function registerTeam({ nameEn, nameJa, catalog = [] }) {
  const name_en = cleanNameEn(nameEn);
  const cand = catalog.find((c) => c.name.toLowerCase() === name_en.toLowerCase()) || null;
  const id = teamIdFrom(name_en);
  if (!ID_RE.test(id)) throw new Error('英字のチーム名からチーム ID を作れません');
  const teams = rows(await getDocs(collection(db, 'teams')));
  const dup = teams.find((t) => t.id === id || (cand && t.skillcorner_team_id === cand.id));
  if (dup) throw new Error(`このチームは「${dup.name_ja}」として登録済みです。下の一覧の「今すぐ取得」を押してください`);
  const name_ja = String(nameJa || '').trim() || cand?.name || name_en;
  const r = await importBundle({ teams: [{ id, name_ja, name_en: cand?.name || name_en, ...(cand ? { skillcorner_team_id: cand.id } : {}) }] });
  if (!r.ok) throw new Error(r.errors.join(' / '));
  if (cand) await setDoc(doc(db, 'teams', id), { skillcorner_team_name: cand.name, skillcorner_matched_by: 'admin' }, { merge: true });
  await requestShapes(id);
  return { id, name_ja, matched: Boolean(cand) };
}

export async function listMembers() {
  const snap = await getDocs(collection(db, 'members'));
  return snap.docs.map((d) => ({ email: d.id, ...d.data() })).sort((a, b) => a.email.localeCompare(b.email));
}

export async function addMember(email, role, by) {
  const e = email.trim().toLowerCase();
  if (!/^[^@/\s]+@[^@/\s]+$/.test(e)) throw new Error('メールアドレスの形式が不正です');
  await setDoc(doc(db, 'members', e), { role, addedAt: serverTimestamp(), addedBy: by });
}

export const removeMember = (email) => deleteDoc(doc(db, 'members', email));
