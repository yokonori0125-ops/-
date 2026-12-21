// 画面：入力を受けてレポート JSON を取り、プレビューを描き、PPTX / PDF を出力する。
import { buildSlides, imageUrls, SLIDE_W } from './slides.js';
import { renderSlideHTML, FONT } from './render-html.js';
import { canvasMeasurer } from './text.js';
import { ImageStore } from './images.js';
import { listTeams, loadReport as fetchReport, photoDataUrl, requestIngest, watchIngest, getTeam, requestShapes, watchShapes, chooseSkillcornerTeam, saveNameEnAndRematch } from './store.js';
import { startSession } from './session.js';

const $ = (id) => document.getElementById(id);
const NOTE_KEYS = ['personality', 'system_summary', 'in_possession', 'out_of_possession'];
const SECTION_KEYS = ['recentAcle', 'recentAll', 'manager', 'system', 'appendix'];
const images = new ImageStore(photoDataUrl);
let measure;
let report = null;
let notesTeam = null;
let reqSeq = 0;
let myRole = null;
const STALE_DAYS = 7;

function localToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function setStatus(text, error = false) {
  const s = $('status');
  s.textContent = text;
  s.classList.toggle('error', error);
}

function options() {
  return {
    sections: Object.fromEntries(SECTION_KEYS.map((k) => [k, $(`sec-${k}`).checked])),
    matchLabel: $('matchLabel').value.trim(),
    matchDate: $('matchDate').value,
    author: $('author').value.trim(),
    classification: $('classification').value.trim(),
    createdOn: localToday(),
    notes: Object.fromEntries(NOTE_KEYS.map((k) => [k, $(`note-${k}`).value.trim()])),
  };
}

async function slidesNow() {
  const opts = options();
  await images.preload(imageUrls(report, opts));
  return { opts, slides: buildSlides(report, opts, { measure, images }) };
}

let renderTimer;
function schedulePreview() {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(renderPreview, 150);
}

async function renderPreview() {
  const box = $('preview');
  if (!report) return;
  const { slides } = await slidesNow();
  box.replaceChildren();
  for (const s of slides) {
    const frame = document.createElement('div');
    frame.className = 'slide-frame';
    const inner = renderSlideHTML(s, 72);
    frame.appendChild(inner);
    box.appendChild(frame);
  }
  $('slide-count').textContent = `${slides.length} 枚`;
  fitPreview();
}

function fitPreview() {
  for (const frame of document.querySelectorAll('.slide-frame')) {
    const inner = frame.firstElementChild;
    if (inner) inner.style.transform = `scale(${frame.clientWidth / (SLIDE_W * 72)})`;
  }
}

// ---- 公式サイトからの自動取得 ----
// チームを選ぶと、公式サイトが登録されていて最後の取得から 7 日以上たっていれば取得を依頼する。
// 取得処理（GitHub Actions、5 分ごと）が終わると、この画面が自動で読み込み直す。
let unwatch = null;
let watchedTeam = null;
let lastFinished = null;

const STATE = {
  pending: '公式サイトからの取得を待っています（反映まで 5〜20 分ほど）',
  running: '公式サイトから取得しています…',
};
const fmt = (ts) => (ts?.toDate ? ts.toDate().toLocaleString('ja-JP', { dateStyle: 'short', timeStyle: 'short' }) : '');

function showOfficial(req, team) {
  const el = $('official-status');
  const status = req?.status;
  el.classList.toggle('error', status === 'error');
  el.classList.toggle('busy', status === 'pending' || status === 'running');
  if (status === 'pending' || status === 'running') el.textContent = STATE[status];
  else if (status === 'error') el.textContent = `公式サイトからの取得に失敗しました：${req.message || ''}`;
  else if (status === 'review') el.textContent = `公式サイトの取得結果に確認が必要です（管理者がデータ管理画面で確認します）：${req.message || ''}`;
  else if (team?.official_fetched_at) el.textContent = `公式サイトから取得済み（${fmt(team.official_fetched_at)}）`;
  else el.textContent = '公式サイトからはまだ取得していません';
  $('btn-official').hidden = myRole !== 'admin' || status === 'pending' || status === 'running';
}

async function watchOfficial(teamId) {
  if (watchedTeam === teamId) return;
  unwatch?.();
  unwatch = null;
  watchedTeam = teamId;
  lastFinished = null;
  const team = await getTeam(teamId).catch(() => null);
  if (watchedTeam !== teamId) return;
  $('official-box').hidden = !team?.official_url;
  if (!team?.official_url) return;
  let first = true;
  let current = team;
  unwatch = watchIngest(teamId, async (req) => {
    const finished = req?.finished_at?.toMillis?.() ?? null;
    if (first) {
      first = false;
      lastFinished = finished;
      const fetched = team.official_fetched_at?.toMillis?.() ?? 0;
      const busy = req && ['pending', 'running', 'review'].includes(req.status);
      if (!busy && Date.now() - fetched > STALE_DAYS * 86_400_000) {
        // 10 分以内に別の人が依頼していればルールで拒否される（そのまま現状を表示）
        requestIngest(teamId).catch(() => {});
      }
    } else if (finished && finished !== lastFinished && req.status === 'done') {
      lastFinished = finished;
      current = (await getTeam(teamId).catch(() => null)) || current;
      if (watchedTeam === teamId && $('team').value === teamId) {
        setStatus('公式サイトから取得した内容で読み込み直しています…');
        notesTeam = null;
        await loadReport();
      }
    }
    if (watchedTeam === teamId) showOfficial(req, current);
  }, () => { $('official-box').hidden = true; });
}

// ---- SkillCorner からの形の推定 ----
// チームを選ぶだけで使える（SkillCorner のチーム ID の入力は不要）。前回の取得から 20 時間以上たっていれば（未取得なら）依頼し、
// GitHub Actions がチーム名から SkillCorner のチームを照合して、試合を取得し形を推定する。終わるとこの画面が自動で読み込み直す。
// 照合の候補が絞れないときは「要確認」になり、管理者がここで候補から選ぶ。
const SC_STALE_MS = 20 * 3_600_000;
const SC_ERROR_RETRY_MS = 6 * 3_600_000;
let unwatchSc = null;
let watchedScTeam = null;
let scTeamDoc = null;
let scReq = null;
let scPicking = false;
const SC_STATE = {
  pending: 'SkillCorner からの取得を待っています（反映まで 10〜25 分ほど）',
  running: 'SkillCorner から取得して形を推定しています…',
};

function showSkillcorner(req = scReq, team = scTeamDoc) {
  const el = $('sc-status');
  const status = req?.status;
  const busy = status === 'pending' || status === 'running';
  const isAdmin = myRole === 'admin';
  el.classList.toggle('error', status === 'error');
  el.classList.toggle('busy', busy);
  const who = team?.skillcorner_team_name
    ? `${team.skillcorner_team_name}（${team.skillcorner_matched_by === 'admin' ? '管理者が選択' : team.skillcorner_matched_by === 'auto' ? 'チーム名から自動で照合' : 'ID を登録'}）`
    : team?.skillcorner_team_id ? `ID ${team.skillcorner_team_id}` : '';
  if (busy) el.textContent = SC_STATE[status];
  else if (status === 'review') {
    const hasCand = Boolean(req?.candidates?.length || team?.skillcorner_candidates?.length);
    el.textContent = isAdmin
      ? `${req.message || 'SkillCorner のチームを自動で決められませんでした'}${hasCand ? '。候補から選ぶか、英字のチーム名を直してください' : ''}`
      : `SkillCorner のチームを自動で決められませんでした（管理者が${hasCand ? '候補から選ぶか、' : ''}英字のチーム名を入れると取得されます）`;
  } else if (status === 'error') el.textContent = `SkillCorner からの取得に失敗しました：${req.message || ''}`;
  else if (team?.skillcorner_fetched_at) el.textContent = `SkillCorner の推定：${who ? `${who}、` : ''}${fmt(team.skillcorner_fetched_at)} に更新${req?.message ? `（${req.message}）` : ''}`;
  else el.textContent = 'SkillCorner からはまだ取得していません';

  // 管理者：候補から選ぶ（要確認のとき、または「変更」を押したとき）
  const candidates = (req?.candidates?.length ? req.candidates : team?.skillcorner_candidates) || [];
  const picking = isAdmin && !busy && (status === 'review' || scPicking);
  $('sc-pick').hidden = !picking;
  if (picking) {
    // 英字のチーム名（入力中の値は消さない）
    const nameEl = $('sc-name-en');
    if (document.activeElement !== nameEl && !nameEl.dataset.dirty) nameEl.value = team?.name_en || '';
    const sel = $('sc-candidates');
    sel.replaceChildren(...candidates.map((c) => Object.assign(document.createElement('option'), {
      value: String(c.id), textContent: `${c.name}（一致度 ${Math.round((c.score ?? 0) * 100)}%）`,
    })));
    if (status !== 'review') sel.appendChild(Object.assign(document.createElement('option'), { value: '', textContent: 'チーム名から自動で照合し直す' }));
    if (team?.skillcorner_team_id && candidates.some((c) => c.id === team.skillcorner_team_id)) sel.value = String(team.skillcorner_team_id);
    $('btn-sc-pick').disabled = !sel.options.length;
    $('sc-pick-list').hidden = !sel.options.length;
  }
  $('btn-sc').hidden = !isAdmin || busy || status === 'review';
  $('btn-sc-change').hidden = !isAdmin || busy || picking;
  $('btn-sc-change').textContent = team?.skillcorner_team_id ? 'SkillCorner のチームを変更' : '英字のチーム名を入れて照合';
}

async function watchSkillcorner(teamId) {
  if (watchedScTeam === teamId) return;
  unwatchSc?.();
  unwatchSc = null;
  watchedScTeam = teamId;
  scPicking = false;
  scReq = null;
  delete $('sc-name-en').dataset.dirty;
  const team = await getTeam(teamId).catch(() => null);
  if (watchedScTeam !== teamId) return;
  scTeamDoc = team;
  $('sc-box').hidden = !team;
  if (!team) return;
  let first = true;
  let last = null;
  unwatchSc = watchShapes(teamId, async (req) => {
    const finished = req?.finished_at?.toMillis?.() ?? null;
    if (first) {
      first = false;
      last = finished;
      // 古ければ（未取得なら）自動で依頼する。10 分以内に別の人が依頼していればルールで拒否される（そのまま現状を表示）
      const fetched = team.skillcorner_fetched_at?.toMillis?.() ?? 0;
      const waiting = req && ['pending', 'running', 'review'].includes(req.status);
      const recentError = req?.status === 'error' && finished && Date.now() - finished < SC_ERROR_RETRY_MS;
      if (!waiting && !recentError && Date.now() - fetched > SC_STALE_MS) requestShapes(teamId).catch(() => {});
    } else if (finished && finished !== last && ['done', 'review'].includes(req.status)) {
      last = finished;
      scTeamDoc = (await getTeam(teamId).catch(() => null)) || scTeamDoc;
      if (req.status === 'done' && watchedScTeam === teamId && $('team').value === teamId) {
        setStatus('SkillCorner の推定を反映して読み込み直しています…');
        await loadReport();
      }
    }
    if (watchedScTeam === teamId) {
      scReq = req;
      showSkillcorner();
    }
  }, () => { $('sc-box').hidden = true; });
}

async function loadReport() {
  const team = $('team').value;
  if (!team) return;
  watchOfficial(team);
  watchSkillcorner(team);
  const seq = ++reqSeq;
  setStatus('データを読み込んでいます…');
  try {
    const r = await fetchReport(team, $('asOf').value, Number($('window').value) || 10, { useEstimates: $('useEstimates').checked });
    if (seq !== reqSeq) return;
    report = r;
    if (notesTeam !== team) {
      notesTeam = team;
      $('note-personality').value = r.manager?.personality || '';
      for (const k of NOTE_KEYS.slice(1)) $(`note-${k}`).value = r.notes[k] || '';
    }
    const est = r.system.base.estimated || r.system.inPossession.estimated || r.system.outOfPossession.estimated
      ? `、形の推定（SkillCorner）基本 ${r.system.base.estimated}・保持 ${r.system.inPossession.estimated}・非保持 ${r.system.outOfPossession.estimated} 試合` : '';
    setStatus(`${r.team.name}：直近の公式戦 ${r.recent.all.summary.played} 試合、監督 ${r.manager ? r.manager.name : '未登録'}${est}`);
    await renderPreview();
  } catch (e) {
    if (seq !== reqSeq) return;
    report = null;
    $('preview').replaceChildren();
    setStatus(`読み込みに失敗しました：${e.message}`, true);
  }
}

function fileBase() {
  const t = report.team;
  const safe = (t.short_name || t.name).replace(/[\\/:*?"<>|\s]+/g, '_');
  return `${safe}_対戦相手レポート_${report.asOf}`;
}

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

async function exportAs(kind) {
  if (!report) return;
  const buttons = [$('btn-pptx'), $('btn-pdf')];
  buttons.forEach((b) => { b.disabled = true; });
  setStatus(`${kind.toUpperCase()} を作成しています…`);
  try {
    const { opts, slides } = await slidesNow();
    const meta = { title: `${report.team.name} 対戦相手 基礎情報レポート（基準日 ${report.asOf}）`, author: opts.author };
    if (kind === 'pptx') {
      const { renderPptx } = await import('./render-pptx.js');
      download(await renderPptx(slides, meta), `${fileBase()}.pptx`);
    } else {
      const { renderPdf } = await import('./render-pdf.js');
      const bytes = await renderPdf(slides, meta);
      download(new Blob([bytes], { type: 'application/pdf' }), `${fileBase()}.pdf`);
    }
    setStatus(`${kind.toUpperCase()} を出力しました（${slides.length} 枚）`);
  } catch (e) {
    console.error(e);
    setStatus(`出力に失敗しました：${e.message}`, true);
  } finally {
    buttons.forEach((b) => { b.disabled = false; });
  }
}

async function init({ role }) {
  myRole = role;
  $('nav-admin').hidden = role !== 'admin';
  $('btn-official').addEventListener('click', async () => {
    try {
      await requestIngest($('team').value);
    } catch (e) {
      setStatus(e.code === 'permission-denied' ? '少し時間をおいてから再取得してください（同じチームは 10 分に 1 回まで）' : e.message, true);
    }
  });
  const scError = (e) => setStatus(e.code === 'permission-denied' ? '少し時間をおいてから再取得してください（同じチームは 10 分に 1 回まで）' : e.message, true);
  $('btn-sc').addEventListener('click', () => requestShapes($('team').value).catch(scError));
  $('btn-sc-change').addEventListener('click', () => {
    scPicking = true;
    showSkillcorner();
  });
  $('sc-name-en').addEventListener('input', (e) => { e.target.dataset.dirty = '1'; });
  $('btn-sc-name').addEventListener('click', async () => {
    const teamId = $('team').value;
    try {
      const name = await saveNameEnAndRematch(teamId, $('sc-name-en').value);
      delete $('sc-name-en').dataset.dirty;
      scPicking = false;
      scTeamDoc = (await getTeam(teamId).catch(() => null)) || scTeamDoc;
      setStatus(`英字のチーム名を「${name}」にして、SkillCorner のチームの照合を依頼しました（反映まで 10〜25 分ほど）`);
      showSkillcorner();
    } catch (e) {
      scError(e);
    }
  });
  $('btn-sc-pick').addEventListener('click', async () => {
    const sel = $('sc-candidates');
    const candidates = (scReq?.candidates?.length ? scReq.candidates : scTeamDoc?.skillcorner_candidates) || [];
    const cand = sel.value ? candidates.find((c) => String(c.id) === sel.value) : null;
    scPicking = false;
    try {
      await chooseSkillcornerTeam($('team').value, cand);
      scTeamDoc = (await getTeam($('team').value).catch(() => null)) || scTeamDoc;
      showSkillcorner();
    } catch (e) {
      scError(e);
    }
  });
  $('asOf').value = localToday();
  await Promise.all([document.fonts.load(`400 12px "${FONT}"`), document.fonts.load(`700 12px "${FONT}"`)]);
  measure = canvasMeasurer(FONT);
  try {
    const teams = await listTeams();
    const sel = $('team');
    if (!teams.length) {
      $('preview').innerHTML = `<p class="empty">チームが登録されていません。${role === 'admin' ? '「データ管理」からデータを投入してください。' : '管理者にデータの投入を依頼してください。'}</p>`;
      setStatus('');
      return;
    }
    for (const t of teams) {
      const o = document.createElement('option');
      o.value = t.id;
      o.textContent = `${t.name_ja}${t.league_name ? `（${t.league_name}）` : ''}`;
      sel.appendChild(o);
    }
    const fromUrl = new URLSearchParams(location.search).get('team');
    if (fromUrl && teams.some((t) => t.id === fromUrl)) sel.value = fromUrl;
  } catch (e) {
    setStatus(`チーム一覧を読み込めません：${e.message}`, true);
    return;
  }
  for (const id of ['team', 'asOf', 'window', 'useEstimates']) $(id).addEventListener('change', loadReport);
  for (const id of ['matchLabel', 'matchDate', 'author', 'classification', ...NOTE_KEYS.map((k) => `note-${k}`), ...SECTION_KEYS.map((k) => `sec-${k}`)]) {
    $(id).addEventListener('input', schedulePreview);
  }
  $('btn-pptx').addEventListener('click', () => exportAs('pptx'));
  $('btn-pdf').addEventListener('click', () => exportAs('pdf'));
  new ResizeObserver(fitPreview).observe($('preview'));
  await loadReport();
}

startSession({ onReady: init });
