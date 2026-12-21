// データ管理画面：メンバー、JSON の投入・書き出し、顔写真・ロゴ（管理者のみ）
import { startSession } from './session.js';
import {
  listTeams, listRoster, importBundle, exportTeam, uploadImage, photoDataUrl,
  listMembers, addMember, removeMember, listIngest, requestIngest, registerOfficialTeam,
  listShapeRequests, requestShapes, chooseSkillcornerTeam, saveNameEnAndRematch,
} from './store.js';
import { ID_RE } from '../shared/import.js';
import { matchPhotos, MATCH_LABEL } from '../shared/photo-match.js';

const $ = (id) => document.getElementById(id);
const ROLE = { manager: '監督', coach: 'コーチ', staff: 'スタッフ', player: '選手' };
const MEMBER_ROLE = { admin: '管理者', viewer: '閲覧' };
const INGEST = { pending: '処理待ち', running: '取得中', done: '完了', review: '要確認', error: '失敗' };
const fmt = (ts) => (ts?.toDate ? ts.toDate().toLocaleString('ja-JP', { dateStyle: 'short', timeStyle: 'short' }) : '');
let me;
let roster = []; // 選んでいるチームの所属者（顔写真の一括登録の照合に使う）
let photoPlan = null; // { files: File[], rows, urls }

function status(id, text, error = false) {
  $(id).textContent = text;
  $(id).classList.toggle('error', error);
}

function cell(content, className) {
  const td = document.createElement('td');
  if (content instanceof Node) td.appendChild(content);
  else td.textContent = content ?? '';
  if (className) td.className = className;
  return td;
}

async function loadMembers() {
  const list = await listMembers();
  const body = $('members');
  body.replaceChildren();
  for (const m of list) {
    const tr = document.createElement('tr');
    const btn = Object.assign(document.createElement('button'), { type: 'button', textContent: '削除' });
    btn.disabled = m.email === me;
    btn.addEventListener('click', async () => {
      if (!confirm(`${m.email} を削除しますか？（ログインしても使えなくなります）`)) return;
      try {
        await removeMember(m.email);
        await loadMembers();
        status('member-status', `${m.email} を削除しました`);
      } catch (e) {
        status('member-status', e.message, true);
      }
    });
    tr.append(cell(m.email, 'mono'), cell(MEMBER_ROLE[m.role] || m.role), cell(m.addedBy, 'mono'), cell(btn));
    body.appendChild(tr);
  }
}

async function loadOfficial() {
  const [teams, reqs] = await Promise.all([listTeams(), listIngest()]);
  const body = $('official-list');
  body.replaceChildren();
  const official = teams.filter((t) => t.official_url);
  for (const t of official) {
    const r = reqs.get(t.id);
    const tr = document.createElement('tr');
    const link = Object.assign(document.createElement('a'), { href: t.official_url, textContent: new URL(t.official_url).hostname, target: '_blank', rel: 'noopener noreferrer' });
    const badge = Object.assign(document.createElement('span'), { className: `badge ${r?.status || ''}`, textContent: INGEST[r?.status] || '未取得' });
    const msg = document.createElement('div');
    msg.textContent = r?.message || '';
    if (r?.warnings?.length) {
      const d = document.createElement('details');
      d.append(Object.assign(document.createElement('summary'), { textContent: `注意 ${r.warnings.length} 件` }));
      d.append(Object.assign(document.createElement('pre'), { className: 'log', textContent: r.warnings.join('\n') }));
      msg.append(d);
    }
    const actions = document.createElement('div');
    const busy = r && ['pending', 'running'].includes(r.status);
    const btn = Object.assign(document.createElement('button'), { type: 'button', textContent: '今すぐ取得', disabled: busy });
    btn.addEventListener('click', () => request(t.id, false));
    actions.append(btn);
    if (r?.status === 'review') {
      const force = Object.assign(document.createElement('button'), { type: 'button', textContent: '確認して反映' });
      force.addEventListener('click', () => {
        if (confirm(`${t.name_ja}：「${r.message}」\nこのまま反映しますか？（公式サイトをもう一度読み、異常の検出を止めて反映します）`)) request(t.id, true);
      });
      actions.append(' ', force);
    }
    tr.append(cell(t.name_ja), cell(link), cell(badge), cell(fmt(t.official_fetched_at)), cell(msg), cell(actions));
    body.appendChild(tr);
  }
  if (!official.length) {
    const tr = document.createElement('tr');
    const td = cell('まだ登録されていません');
    td.colSpan = 6;
    tr.append(td);
    body.appendChild(tr);
  }
}

async function request(teamId, force) {
  try {
    await requestIngest(teamId, { force });
    status('official-status', '取得を依頼しました。反映まで 5〜20 分ほどかかります');
  } catch (e) {
    status('official-status', e.code === 'permission-denied' ? '依頼できません（処理待ち・取得中の間はできません）' : e.message, true);
  }
  await loadOfficial().catch(() => {});
}

function warningsCell(r) {
  const msg = document.createElement('div');
  msg.textContent = r?.message || '';
  if (r?.warnings?.length) {
    const d = document.createElement('details');
    d.append(Object.assign(document.createElement('summary'), { textContent: `注意 ${r.warnings.length} 件` }));
    d.append(Object.assign(document.createElement('pre'), { className: 'log', textContent: r.warnings.join('\n') }));
    msg.append(d);
  }
  return msg;
}

// SkillCorner：全チームの照合と取得の状況。要確認・選び直しは候補から選ぶ（ID の入力は不要）
async function loadSkillcorner() {
  const [teams, reqs] = await Promise.all([listTeams(), listShapeRequests()]);
  const body = $('sc-list');
  body.replaceChildren();
  const done = async (msg, err = false) => { status('sc-status', msg, err); await loadSkillcorner().catch(() => {}); };
  const fail = (e) => done(e.code === 'permission-denied' ? '依頼できません（処理待ち・取得中の間はできません）' : e.message, true);
  for (const t of teams) {
    const r = reqs.get(t.id);
    const tr = document.createElement('tr');
    tr.dataset.team = t.id;
    const badge = Object.assign(document.createElement('span'), { className: `badge ${r?.status || ''}`, textContent: INGEST[r?.status] || '未取得' });
    const busy = r && ['pending', 'running'].includes(r.status);
    const how = { auto: '自動で照合', admin: '管理者が選択' }[t.skillcorner_matched_by] || (t.skillcorner_team_id ? 'ID を登録' : '');
    const who = t.skillcorner_team_id ? `${t.skillcorner_team_name || `ID ${t.skillcorner_team_id}`}${how ? `（${how}）` : ''}` : '未照合';
    const actions = document.createElement('div');
    actions.className = 'actions';
    const fetchBtn = Object.assign(document.createElement('button'), { type: 'button', textContent: '今すぐ取得', disabled: busy });
    fetchBtn.addEventListener('click', () => requestShapes(t.id).then(() => done('取得を依頼しました。反映まで 10〜25 分ほどかかります'), fail));
    actions.append(fetchBtn);
    const candidates = (r?.candidates?.length ? r.candidates : t.skillcorner_candidates) || [];
    if (!busy && (candidates.length || t.skillcorner_team_id)) {
      const sel = Object.assign(document.createElement('select'), { className: 'sc-candidates' });
      sel.setAttribute('aria-label', `${t.name_ja} の SkillCorner のチーム`);
      sel.append(...candidates.map((c) => Object.assign(document.createElement('option'), { value: String(c.id), textContent: `${c.name}（${Math.round((c.score ?? 0) * 100)}%）` })));
      if (t.skillcorner_team_id) sel.append(Object.assign(document.createElement('option'), { value: '', textContent: 'チーム名から自動で照合し直す' }));
      if (t.skillcorner_team_id && candidates.some((c) => c.id === t.skillcorner_team_id)) sel.value = String(t.skillcorner_team_id);
      const pick = Object.assign(document.createElement('button'), { type: 'button', textContent: '確定', className: 'sc-pick-btn' });
      pick.addEventListener('click', () => {
        const cand = sel.value ? candidates.find((c) => String(c.id) === sel.value) : null;
        chooseSkillcornerTeam(t.id, cand).then(() => done(`${t.name_ja}：${cand ? `「${cand.name}」に決めて` : '自動で照合し直すよう'}取得を依頼しました`), fail);
      });
      actions.append(sel, pick);
    }
    // 英字のチーム名（照合に使う）。保存すると、その名前で照合し直す
    if (!busy) {
      const row = Object.assign(document.createElement('div'), { className: 'sc-name-row' });
      const name = Object.assign(document.createElement('input'), { type: 'text', className: 'sc-name-en', value: t.name_en || '', maxLength: 100, placeholder: '英字のチーム名（例 Kyoto Sanga FC）', autocomplete: 'off' });
      name.setAttribute('aria-label', `${t.name_ja} の英字のチーム名`);
      const save = Object.assign(document.createElement('button'), { type: 'button', textContent: '英字名で照合', className: 'sc-name-btn' });
      save.addEventListener('click', () => saveNameEnAndRematch(t.id, name.value)
        .then((n) => done(`${t.name_ja}：英字のチーム名を「${n}」にして、照合と取得を依頼しました`), fail));
      row.append(name, save);
      actions.append(row);
    }
    tr.append(cell(t.name_ja), cell(who), cell(badge), cell(fmt(t.skillcorner_fetched_at)), cell(warningsCell(r)), cell(actions));
    body.appendChild(tr);
  }
  if (!teams.length) {
    const tr = document.createElement('tr');
    const td = cell('チームが登録されていません');
    td.colSpan = 6;
    tr.append(td);
    body.appendChild(tr);
  }
}

async function loadTeams() {
  const teams = await listTeams();
  const sel = $('team');
  const prev = sel.value;
  sel.replaceChildren(...teams.map((t) => Object.assign(document.createElement('option'), { value: t.id, textContent: t.name_ja })));
  if (prev && teams.some((t) => t.id === prev)) sel.value = prev;
  await loadPeople();
}

async function loadPeople() {
  const team = $('team').value;
  const body = $('people');
  body.replaceChildren();
  if (!team) { roster = []; status('people-status', 'チームがありません。JSON を投入してください'); return; }
  roster = await listRoster(team);
  for (const r of roster) {
    const p = r.person;
    const tr = document.createElement('tr');
    const img = document.createElement('img');
    img.alt = '';
    if (p.photo_key) photoDataUrl(p.photo_key).then((u) => { if (u) img.src = u; });
    const input = Object.assign(document.createElement('input'), { type: 'file', accept: 'image/jpeg,image/png,image/webp' });
    input.setAttribute('aria-label', `${p.name_ja} の写真`);
    input.addEventListener('change', async () => {
      const f = input.files[0];
      if (!f) return;
      try {
        const res = await uploadImage('person', p.id, f);
        img.src = res.dataUrl;
        status('people-status', `${p.name_ja} の写真を登録しました`);
      } catch (e) {
        status('people-status', `${p.name_ja}：${e.message}`, true);
      }
      input.value = '';
    });
    tr.append(cell(img), cell(ROLE[r.role] + (r.title ? `（${r.title}）` : '')), cell(r.squad_number ?? ''), cell(p.name_ja), cell(p.id, 'mono'), cell(input));
    body.appendChild(tr);
  }
  status('people-status', `${roster.length} 人`);
}

// ---- 顔写真のフォルダ一括登録 ----

function personLabel(r) {
  return `${ROLE[r.role]}${r.role === 'player' && r.squad_number != null ? ` ${r.squad_number}` : ''}　${r.person.name_ja}`;
}

/** 選んだファイルを今のチームの所属者と照合し、確認用の一覧を出す */
function planPhotos(fileList) {
  const files = [...fileList];
  for (const u of photoPlan?.urls || []) URL.revokeObjectURL(u);
  const { rows, ignored } = matchPhotos(files.map((f) => ({ name: f.name, path: f.webkitRelativePath || f.name })), roster);
  photoPlan = { files, rows, urls: [] };
  const body = $('photo-plan');
  body.replaceChildren();
  for (const row of rows) {
    const tr = document.createElement('tr');
    tr.className = row.personId ? '' : 'unmatched';
    const img = document.createElement('img');
    img.alt = '';
    const url = URL.createObjectURL(files[row.index]);
    photoPlan.urls.push(url);
    img.src = url;
    const sel = document.createElement('select');
    sel.setAttribute('aria-label', `${row.file} の登録先`);
    sel.append(Object.assign(document.createElement('option'), { value: '', textContent: '登録しない' }));
    for (const r of roster) {
      const label = personLabel(r) + (r.person.photo_key ? '（写真あり・置き換え）' : '');
      sel.append(Object.assign(document.createElement('option'), { value: r.person.id, textContent: label }));
    }
    sel.value = row.personId || '';
    const how = cell(row.personId ? MATCH_LABEL[row.by] : (row.note || ''));
    const result = cell('');
    result.className = 'result';
    sel.addEventListener('change', () => {
      row.personId = sel.value || null;
      row.by = sel.value ? 'manual' : null;
      how.textContent = row.personId ? MATCH_LABEL.manual : '登録しない';
      tr.className = row.personId ? '' : 'unmatched';
      updatePhotoSummary();
    });
    row.result = result;
    tr.append(cell(img), cell(row.file, 'mono'), cell(sel), how, result);
    body.appendChild(tr);
  }
  $('photo-plan-table').hidden = !rows.length;
  photoPlan.ignored = ignored;
  updatePhotoSummary();
}

function updatePhotoSummary() {
  if (!photoPlan) return;
  const targets = photoPlan.rows.filter((r) => r.personId);
  const dup = targets.length - new Set(targets.map((r) => r.personId)).size;
  const parts = [`写真 ${photoPlan.rows.length} 枚のうち ${targets.length} 枚を登録します`];
  if (photoPlan.rows.length - targets.length) parts.push(`${photoPlan.rows.length - targets.length} 枚は登録しません（登録先を選ぶと登録できます）`);
  if (photoPlan.ignored?.length) parts.push(`画像以外の ${photoPlan.ignored.length} 件は対象外`);
  if (dup) parts.push('同じ人に 2 枚以上を選んでいます。1 人 1 枚にしてください');
  if (!roster.length) parts.push('このチームには所属者がいません。先に JSON を投入してください');
  status('photo-bulk-status', parts.join('。'), !!dup);
  $('btn-photo-bulk').disabled = !targets.length || !!dup;
}

async function registerPhotos() {
  if (!photoPlan) return;
  const targets = photoPlan.rows.filter((r) => r.personId);
  const names = new Map(roster.map((r) => [r.person.id, r.person.name_ja]));
  $('btn-photo-bulk').disabled = true;
  let ok = 0;
  const failed = [];
  for (const [i, row] of targets.entries()) {
    status('photo-bulk-status', `登録しています… ${i + 1} / ${targets.length}`);
    try {
      await uploadImage('person', row.personId, photoPlan.files[row.index]);
      row.result.textContent = '登録しました';
      row.result.classList.remove('error');
      ok += 1;
    } catch (e) {
      row.result.textContent = e.message;
      row.result.classList.add('error');
      failed.push(`${names.get(row.personId) || row.personId}（${row.file}）：${e.message}`);
    }
  }
  await loadPeople().catch((e) => status('people-status', e.message, true));
  // 結果は一覧に残す。同じ写真をもう一度登録しないよう、ボタンは次にファイルを選ぶまで押せない
  status('photo-bulk-status', `${ok} 人の写真を登録しました${failed.length ? `。${failed.length} 枚は失敗しました：${failed.join('、')}` : ''}`, !!failed.length);
  for (const s of $('photo-plan').querySelectorAll('select')) s.disabled = true;
}

async function init({ user }) {
  me = user.email.toLowerCase();
  $('btn-add-member').addEventListener('click', async () => {
    try {
      await addMember($('member-email').value, $('member-role').value, me);
      status('member-status', `${$('member-email').value.trim()} を追加しました。この Google アカウントでログインすると使えます`);
      $('member-email').value = '';
      await loadMembers();
    } catch (e) {
      status('member-status', e.code === 'permission-denied' ? '追加できません（権限がないか、メールアドレスの形式が不正です）' : e.message, true);
    }
  });

  $('btn-import').addEventListener('click', async () => {
    const f = $('import-file').files[0];
    const log = $('import-log');
    log.hidden = false;
    if (!f) { log.textContent = 'JSON ファイルを選んでください'; return; }
    let bundle;
    try {
      bundle = JSON.parse(await f.text());
    } catch {
      log.textContent = 'JSON として読めません';
      return;
    }
    log.textContent = '投入しています…';
    try {
      const r = await importBundle(bundle, (done, total) => { log.textContent = `投入しています… ${done} / ${total}`; });
      if (!r.ok) {
        log.textContent = `入力に誤りがあります。何も書き込んでいません\n\n${r.errors.join('\n')}${r.warnings.length ? `\n\n注意:\n${r.warnings.join('\n')}` : ''}`;
        return;
      }
      log.textContent = `投入しました（${r.writes} 件）\n${JSON.stringify(r.counts, null, 2)}${r.warnings.length ? `\n\n注意:\n${r.warnings.join('\n')}` : ''}`;
      await Promise.all([loadTeams(), loadSkillcorner()]);
    } catch (e) {
      log.textContent = `書き込みに失敗しました：${e.message}（途中まで書き込まれている可能性があります。同じファイルをもう一度投入すると揃います）`;
    }
  });

  $('btn-export').addEventListener('click', async () => {
    const team = $('team').value;
    if (!team) return;
    try {
      const data = await exportTeam(team);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      a.download = `${team}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    } catch (e) {
      status('people-status', e.message, true);
    }
  });

  $('logo-file').addEventListener('change', async () => {
    const f = $('logo-file').files[0];
    if (!f || !$('team').value) return;
    try {
      await uploadImage('logo', $('team').value, f);
      status('people-status', 'ロゴを登録しました');
    } catch (e) {
      status('people-status', e.message, true);
    }
    $('logo-file').value = '';
  });

  $('official-url').addEventListener('change', () => {
    if ($('official-id').value) return;
    try {
      const host = new URL($('official-url').value).hostname.replace(/^www\./, '');
      $('official-id').value = host.split('.')[0].toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 60);
    } catch { /* URL 入力中 */ }
  });
  $('btn-official-register').addEventListener('click', async () => {
    const id = $('official-id').value.trim();
    const name = $('official-name').value.trim();
    const url = $('official-url').value.trim();
    if (!ID_RE.test(id)) { status('official-status', 'チーム ID は英数字・-・_ で入力してください', true); return; }
    if (!name) { status('official-status', 'チーム名を入力してください', true); return; }
    try {
      await registerOfficialTeam({ id, name_ja: name, official_url: url });
      status('official-status', `${name} を登録し、取得を依頼しました。反映まで 5〜20 分ほどかかります`);
      for (const k of ['official-id', 'official-name', 'official-url']) $(k).value = '';
      await Promise.all([loadOfficial(), loadTeams(), loadSkillcorner()]);
    } catch (e) {
      status('official-status', e.code === 'permission-denied' ? '登録できません（処理待ち・取得中の間は依頼できません）' : e.message, true);
    }
  });


  // チームを変えたら、選んでいる写真をそのチームの所属者と照合し直す
  $('team').addEventListener('change', () => loadPeople().then(() => { if (photoPlan) planPhotos(photoPlan.files); }));
  for (const id of ['photo-folder', 'photo-files']) {
    $(id).addEventListener('change', () => {
      const files = $(id).files;
      if (!files?.length) return;
      $(id === 'photo-folder' ? 'photo-files' : 'photo-folder').value = '';
      planPhotos(files);
    });
  }
  $('btn-photo-bulk').addEventListener('click', () => registerPhotos().catch((e) => status('photo-bulk-status', e.message, true)));
  await Promise.all([
    loadOfficial().catch((e) => status('official-status', e.message, true)),
    loadSkillcorner().catch((e) => status('sc-status', e.message, true)),
    loadMembers().catch((e) => status('member-status', e.message, true)),
    loadTeams().catch((e) => status('people-status', e.message, true)),
  ]);
}

startSession({ requireAdmin: true, onReady: init });
