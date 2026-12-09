// 画面：入力を受けてレポート JSON を取り、プレビューを描き、PPTX / PDF を出力する。
import { buildSlides, imageUrls, SLIDE_W } from './slides.js';
import { renderSlideHTML, FONT } from './render-html.js';
import { canvasMeasurer } from './text.js';
import { ImageStore } from './images.js';

const $ = (id) => document.getElementById(id);
const NOTE_KEYS = ['personality', 'system_summary', 'in_possession', 'out_of_possession'];
const SECTION_KEYS = ['recentAcle', 'recentAll', 'manager', 'system', 'appendix'];
const images = new ImageStore();
let measure;
let report = null;
let notesTeam = null;
let reqSeq = 0;

function localToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function setStatus(text, error = false) {
  const s = $('status');
  s.textContent = text;
  s.classList.toggle('error', error);
}

async function api(path) {
  const r = await fetch(path, { headers: { accept: 'application/json' } });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error || `HTTP ${r.status}`);
  return body;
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

async function loadReport() {
  const team = $('team').value;
  if (!team) return;
  const seq = ++reqSeq;
  setStatus('データを読み込んでいます…');
  try {
    const q = new URLSearchParams({ team, asOf: $('asOf').value, window: $('window').value });
    const r = await api(`/api/report?${q}`);
    if (seq !== reqSeq) return;
    report = r;
    if (notesTeam !== team) {
      notesTeam = team;
      $('note-personality').value = r.manager?.personality || '';
      for (const k of NOTE_KEYS.slice(1)) $(`note-${k}`).value = r.notes[k] || '';
    }
    setStatus(`${r.team.name}：直近の公式戦 ${r.recent.all.summary.played} 試合、監督 ${r.manager ? r.manager.name : '未登録'}`);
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

async function init() {
  $('asOf').value = localToday();
  await Promise.all([document.fonts.load(`400 12px "${FONT}"`), document.fonts.load(`700 12px "${FONT}"`)]);
  measure = canvasMeasurer(FONT);
  try {
    const { teams } = await api('/api/teams');
    const sel = $('team');
    if (!teams.length) {
      $('preview').innerHTML = '<p class="empty">チームが登録されていません。「データ管理」からデータを投入してください。</p>';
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
  for (const id of ['team', 'asOf', 'window']) $(id).addEventListener('change', loadReport);
  for (const id of ['matchLabel', 'matchDate', 'author', 'classification', ...NOTE_KEYS.map((k) => `note-${k}`), ...SECTION_KEYS.map((k) => `sec-${k}`)]) {
    $(id).addEventListener('input', schedulePreview);
  }
  $('btn-pptx').addEventListener('click', () => exportAs('pptx'));
  $('btn-pdf').addEventListener('click', () => exportAs('pdf'));
  new ResizeObserver(fitPreview).observe($('preview'));
  await loadReport();
}

init();
