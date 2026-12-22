// レポート JSON と画面の入力から、スライドの中身（図形・文字・表・画像の配置）を組み立てる。
// 単位はインチ、文字サイズは pt。ここで作った配置を HTML・PPTX・PDF の 3 つに描き分ける。

import { fitSize, wrapText, LINE_HEIGHT } from './text.js';
import { formationSlots } from '../shared/formations.js';

export const SLIDE_W = 13.333;
export const SLIDE_H = 7.5;
const MX = 0.55;
const CW = SLIDE_W - MX * 2;

const C = {
  ink: '1B2430', sub: '5B6675', faint: '8A94A3', line: 'D5DBE3', panel: 'F3F5F8', white: 'FFFFFF',
  navy: '0F1E35', navySub: 'AEB8C7', win: '1E7B4F', draw: '6B7280', loss: 'B42318',
  pitch: '2E6B3E', pitchAlt: '347546', pitchLine: 'E8F0EA', headFill: 'E9EDF2',
};

// ---- 色 ----
function lum(hex) {
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
function darken(hex, f) {
  return [0, 2, 4].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * f).toString(16).padStart(2, '0')).join('').toUpperCase();
}
function tint(hex, f) {
  return [0, 2, 4].map((i) => { const v = parseInt(hex.slice(i, i + 2), 16); return Math.round(v + (255 - v) * f).toString(16).padStart(2, '0'); }).join('').toUpperCase();
}
function theme(teamColor) {
  let accent = /^#?[0-9a-f]{6}$/i.test(teamColor || '') ? teamColor.replace('#', '').toUpperCase() : '1F4E8C';
  let accentText = accent;
  while (contrast(accentText, C.white) < 4.5) accentText = darken(accentText, 0.85);
  if (contrast(accent, C.white) < 3) accent = accentText;
  return { accent, accentText, onAccent: contrast(accent, C.white) >= 4.5 ? C.white : C.ink, accentTint: tint(accent, 0.9) };
}

// ---- 書式 ----
const WD = ['日', '月', '火', '水', '木', '金', '土'];
export function fmtDate(iso, withDay = true) {
  if (!iso) return '—';
  const [y, m, d] = iso.split('-').map(Number);
  const wd = WD[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${y}/${String(m).padStart(2, '0')}/${String(d).padStart(2, '0')}${withDay ? `（${wd}）` : ''}`;
}
function fmtJaDate(iso) {
  if (!iso) return '—';
  const [y, m, d] = iso.split('-').map(Number);
  return `${y}年${m}月${d}日`;
}
function fmtJaMonth(iso) {
  if (!iso) return '—';
  const [y, m] = iso.split('-').map(Number);
  return `${y}年${m}月`;
}
const pct = (x) => `${Math.round(x * 100)}%`;
const venueLabel = (v) => ({ H: 'H', A: 'A', N: '中立' }[v] || '—');

// ---- スライド 1 枚分 ----
class Slide {
  constructor(ctx, kind) {
    this.ctx = ctx;
    this.kind = kind;
    this.els = [];
  }
  rect(x, y, w, h, o = {}) { this.els.push({ type: 'rect', x, y, w, h, ...o }); return this; }
  ellipse(x, y, w, h, o = {}) { this.els.push({ type: 'ellipse', x, y, w, h, ...o }); return this; }
  line(x1, y1, x2, y2, o = {}) { this.els.push({ type: 'line', x1, y1, x2, y2, color: C.line, width: 0.75, ...o }); return this; }
  image(x, y, w, h, data) { if (data) this.els.push({ type: 'image', x, y, w, h, data }); return this; }
  text(x, y, w, h, text, o = {}) {
    const t = { type: 'text', x, y, w, h, text: String(text ?? ''), size: 12, bold: false, color: C.ink, align: 'left', valign: 'top', ...o };
    if (o.fit) {
      t.size = fitSize(t.text, w, h, this.ctx.measure, { max: t.size, min: o.min ?? 7, bold: t.bold, maxLines: o.maxLines ?? Infinity });
      delete t.fit;
    }
    delete t.min;
    delete t.maxLines;
    this.els.push(t);
    return this;
  }
  /** 表。各セルの文字は、列幅と行の高さに収まるように縮める */
  table(x, y, colW, rowH, rows, o = {}) {
    const pad = 0.07;
    const size = o.size ?? 10.5;
    const rowHs = rows.map((_, i) => (Array.isArray(rowH) ? rowH[i] : rowH));
    const cells = rows.map((r, ri) => r.map((cell, ci) => {
      const c = typeof cell === 'object' && cell !== null ? { ...cell } : { text: cell };
      c.text = String(c.text ?? '');
      c.bold ??= ri === 0 && o.header !== false;
      // 折り返してよいのは wrap: true のセルだけ（日付・スコアなどは 1 行に収める）
      c.size = fitSize(c.text, colW[ci] - pad * 2, rowHs[ri] - 0.04, this.ctx.measure, { max: c.size ?? (ri === 0 ? size - 1 : size), min: 6.5, bold: c.bold, maxLines: c.wrap ? 2 : 1 });
      delete c.wrap;
      c.align ??= o.align?.[ci] ?? 'left';
      c.color ??= ri === 0 && o.header !== false ? C.sub : C.ink;
      c.fill ??= ri === 0 && o.header !== false ? C.headFill : null;
      return c;
    }));
    this.els.push({ type: 'table', x, y, colW, rowH: rowHs, rows: cells, border: o.border ?? C.line, pad });
    return this;
  }
}

// ---- 共通の枠 ----
function frame(s, section, title) {
  const { report, th } = s.ctx;
  s.rect(0, 0, SLIDE_W, 0.09, { fill: th.accent });
  s.text(MX, 0.3, 8.5, 0.3, section, { size: 11, bold: true, color: th.accentText });
  s.text(MX, 0.58, 8.8, 0.6, title, { size: 24, bold: true, fit: true, min: 16, maxLines: 1 });
  s.text(SLIDE_W - MX - 4, 0.32, 4, 0.3, report.team.name, { size: 12, bold: true, align: 'right', fit: true, min: 8, maxLines: 1 });
  s.text(SLIDE_W - MX - 4, 0.62, 4, 0.26, `基準日 ${fmtDate(report.asOf)}`, { size: 9, color: C.sub, align: 'right' });
  s.line(MX, 1.25, SLIDE_W - MX, 1.25, { color: C.line, width: 1 });
}

function footer(s, page, total) {
  const { report, opts } = s.ctx;
  s.line(MX, 7.08, SLIDE_W - MX, 7.08, { color: C.line, width: 0.5 });
  s.text(MX, 7.13, 9, 0.24, `対戦相手 基礎情報レポート｜${report.team.name}${opts.classification ? `｜${opts.classification}` : ''}`, { size: 8, color: C.faint });
  s.text(SLIDE_W - MX - 2, 7.13, 2, 0.24, `${page} / ${total}`, { size: 8, color: C.faint, align: 'right' });
}

// ---- ピッチ ----
function pitchH(x, y, w, h, s) {
  s.rect(x, y, w, h, { fill: C.pitch });
  const bands = 10;
  for (let i = 1; i < bands; i += 2) s.rect(x + (w * i) / bands, y, w / bands, h, { fill: C.pitchAlt });
  const L = { color: C.pitchLine, width: 1 };
  const m = 0.06;
  const X = (fx) => x + m + (w - 2 * m) * fx;
  const Y = (fy) => y + m + (h - 2 * m) * fy;
  s.rect(X(0), Y(0), X(1) - X(0), Y(1) - Y(0), { line: C.pitchLine, lineWidth: 1 });
  s.line(X(0.5), Y(0), X(0.5), Y(1), L);
  const cr = (9.15 / 105) * (w - 2 * m);
  s.ellipse(X(0.5) - cr, (Y(0) + Y(1)) / 2 - cr, cr * 2, cr * 2, { line: C.pitchLine, lineWidth: 1 });
  const pbw = 16.5 / 105, pbh = 40.3 / 68, gaw = 5.5 / 105, gah = 18.3 / 68;
  s.rect(X(0), Y(0.5 - pbh / 2), X(pbw) - X(0), Y(0.5 + pbh / 2) - Y(0.5 - pbh / 2), { line: C.pitchLine, lineWidth: 1 });
  s.rect(X(1 - pbw), Y(0.5 - pbh / 2), X(1) - X(1 - pbw), Y(0.5 + pbh / 2) - Y(0.5 - pbh / 2), { line: C.pitchLine, lineWidth: 1 });
  s.rect(X(0), Y(0.5 - gah / 2), X(gaw) - X(0), Y(0.5 + gah / 2) - Y(0.5 - gah / 2), { line: C.pitchLine, lineWidth: 1 });
  s.rect(X(1 - gaw), Y(0.5 - gah / 2), X(1) - X(1 - gaw), Y(0.5 + gah / 2) - Y(0.5 - gah / 2), { line: C.pitchLine, lineWidth: 1 });
  s.text(x + w - 1.6 - 0.1, y + 0.08, 1.6, 0.22, '攻撃方向 →', { size: 8, color: C.pitchLine, align: 'right' });
  return { X: (fx) => x + 0.18 + (w - 0.36) * fx, Y: (fy) => y + 0.2 + (h - 0.4) * fy };
}

function playersOnPitch(s, P, slots, { marker = 0.48 } = {}) {
  const { th, images } = s.ctx;
  for (const slot of slots) {
    const cx = P.X(slot.x);
    const cy = P.Y(slot.y) - 0.08;
    const p = slot.person;
    const photo = p?.photo && images.circle(p.photo, { ring: '#FFFFFF' });
    if (photo) {
      s.image(cx - marker / 2, cy - marker / 2, marker, marker, photo);
    } else {
      s.ellipse(cx - marker / 2, cy - marker / 2, marker, marker, { fill: th.accent, line: C.white, lineWidth: 1.5 });
      s.text(cx - marker / 2, cy - marker / 2, marker, marker, p?.number ?? slot.label, { size: p?.number != null ? 12 : 7, bold: true, color: th.onAccent, align: 'center', valign: 'middle', fit: true, min: 6, maxLines: 1 });
    }
    if (p?.number != null && photo) {
      const b = 0.2;
      s.ellipse(cx + marker / 2 - b * 0.75, cy - marker / 2 - b * 0.15, b, b, { fill: th.accent, line: C.white, lineWidth: 0.75 });
      s.text(cx + marker / 2 - b * 0.75, cy - marker / 2 - b * 0.15, b, b, p.number, { size: 7, bold: true, color: th.onAccent, align: 'center', valign: 'middle', fit: true, min: 5, maxLines: 1 });
    }
    const label = p ? p.name : '—';
    const lw = 1.25;
    s.text(cx - lw / 2, cy + marker / 2 + 0.02, lw, 0.2, label, { size: 8.5, bold: true, color: C.white, align: 'center', fit: true, min: 6, maxLines: 1 });
  }
}

// ---- 各スライド ----
function cover(ctx) {
  const s = new Slide(ctx, 'cover');
  const { report, opts, th, images } = ctx;
  s.rect(0, 0, SLIDE_W, SLIDE_H, { fill: C.navy });
  s.rect(0, 0, 0.22, SLIDE_H, { fill: th.accent });
  s.text(1.0, 1.55, 10, 0.4, '対戦相手 基礎情報レポート', { size: 16, color: C.navySub, bold: true });
  s.text(1.0, 2.05, 9.2, 1.0, report.team.name, { size: 44, bold: true, color: C.white, fit: true, min: 24, maxLines: 1 });
  s.text(1.0, 3.05, 9.2, 0.4, [report.team.name_en !== report.team.name && report.team.name_en, report.team.league].filter(Boolean).join('｜'), { size: 15, color: C.navySub, fit: true, min: 9, maxLines: 1 });
  s.rect(1.0, 3.72, 1.6, 0.06, { fill: th.accent === C.navy ? C.white : th.accent });
  const matchLine = [opts.matchLabel, opts.matchDate ? fmtDate(opts.matchDate) : ''].filter(Boolean).join('｜');
  if (matchLine) s.text(1.0, 3.98, 11, 0.5, matchLine, { size: 18, color: C.white, bold: true, fit: true, min: 11, maxLines: 1 });
  const meta = [`基準日 ${fmtDate(report.asOf)}`, `作成日 ${fmtDate(opts.createdOn)}`, opts.author ? `作成 ${opts.author}` : ''].filter(Boolean).join('　／　');
  s.text(1.0, 4.62, 11, 0.4, meta, { size: 12, color: C.navySub });
  const logo = report.team.logo && images.contain(report.team.logo, 2.4, 2.4);
  if (logo) s.image(SLIDE_W - 3.4, 1.7, 2.4, 2.4, logo);
  if (opts.classification) {
    s.rect(SLIDE_W - 3.0, 6.55, 2.45, 0.42, { line: C.navySub, lineWidth: 1 });
    s.text(SLIDE_W - 3.0, 6.55, 2.45, 0.42, opts.classification, { size: 11, color: C.navySub, bold: true, align: 'center', valign: 'middle' });
  }
  s.text(1.0, 6.62, 8, 0.3, 'データ：社内データ基盤（Google Cloud Firestore）より自動作成', { size: 9, color: C.navySub });
  return s;
}

function recentBlock(s, y, label, block) {
  const { th } = s.ctx;
  const t = block.summary;
  s.rect(MX, y + 0.04, 0.08, 0.3, { fill: th.accent });
  s.text(MX + 0.18, y, 6, 0.38, label, { size: 14, bold: true, valign: 'middle' });
  const sum = t.played
    ? `直近${t.played}試合　${t.won}勝 ${t.drawn}分 ${t.lost}敗　得点 ${t.goals_for}・失点 ${t.goals_against}`
    : '該当する試合がありません';
  s.text(SLIDE_W - MX - 6.5, y, 6.5, 0.38, sum, { size: 11.5, bold: true, color: C.sub, align: 'right', valign: 'middle' });
  const colW = [1.75, 0.95, 1.9, 0.6, 3.0, 1.7, 0.9, 1.433];
  const head = ['日付', '大会', '節・ラウンド', 'H/A', '対戦相手', 'スコア', '結果', '基本布陣'];
  const rows = [head];
  const resFill = { W: C.win, D: C.draw, L: C.loss };
  for (const m of block.matches) {
    rows.push([
      fmtDate(m.date), m.competition, m.round || '—', { text: venueLabel(m.venue), align: 'center' }, { text: m.opponent, bold: true, wrap: true },
      { text: m.score, align: 'center', bold: true }, { text: m.label, align: 'center', bold: true, color: C.white, fill: resFill[m.code] },
      { text: m.formation ? `${m.formation}${m.formation_estimated ? '*' : ''}` : '—', align: 'center' },
    ]);
  }
  while (rows.length < 6) rows.push(['', '', '', '', rows.length === block.matches.length + 1 && block.matches.length < 5 ? { text: `（記録のある試合は ${block.matches.length} 試合）`, color: C.faint } : '', '', '', '']);
  s.table(MX, y + 0.46, colW, [0.34, 0.37, 0.37, 0.37, 0.37, 0.37], rows, { size: 11, align: ['left', 'left', 'left', 'center', 'left', 'center', 'center', 'center'] });
}

function recentSlide(ctx) {
  const s = new Slide(ctx, 'recent');
  const { report, opts } = ctx;
  frame(s, '① 対象チームの直近5試合戦績', '直近5試合の戦績');
  const blocks = [];
  if (opts.sections.recentAcle) blocks.push(['1.1　ACLE のみ', report.recent.acle]);
  if (opts.sections.recentAll) blocks.push(['1.2　ACLE＋リーグ戦・国内カップ戦', report.recent.all]);
  blocks.forEach(([label, block], i) => recentBlock(s, 1.45 + i * 2.74, label, block));
  if (blocks.some(([, b]) => b.matches.some((m) => m.formation_estimated))) {
    s.text(MX, 6.86, CW, 0.2, `* は手入力のない試合に、SkillCorner の先発選手の役割から推定した基本布陣（参考値。精度は低く、分析担当の確認前）。`, { size: 8, color: C.faint, fit: true, min: 6.5, maxLines: 1 });
  }
  return s;
}

function managerProfile(ctx) {
  const s = new Slide(ctx, 'manager');
  const { report, opts, th, images } = ctx;
  const m = report.manager;
  frame(s, '② 監督情報', '監督プロフィール');
  // 写真
  const pw = 2.7, ph = 3.375;
  const photo = m.photo && images.cover(m.photo, pw, ph);
  if (photo) s.image(MX, 1.5, pw, ph, photo);
  else {
    s.rect(MX, 1.5, pw, ph, { fill: C.panel, line: C.line });
    s.text(MX, 1.5, pw, ph, '写真未登録', { size: 12, color: C.faint, align: 'center', valign: 'middle' });
  }
  s.rect(MX, 1.5 + ph, pw, 0.42, { fill: th.accent });
  s.text(MX, 1.5 + ph, pw, 0.42, `${m.title}　${m.appointed ? `${fmtJaMonth(m.appointed)} 就任` : ''}`, { size: 11, bold: true, color: th.onAccent, align: 'center', valign: 'middle', fit: true, min: 8, maxLines: 1 });

  // 氏名と基本情報
  const x = MX + pw + 0.4;
  const w = 5.95;
  s.text(x, 1.45, w, 0.62, m.name, { size: 28, bold: true, fit: true, min: 16, maxLines: 1 });
  s.text(x, 2.07, w, 0.32, m.name_en || '', { size: 13, color: C.sub });
  const rows = [
    ['生年月日', m.birth_date ? fmtJaDate(m.birth_date) : '—'],
    ['年齢', m.age != null ? `${m.age}歳（基準日時点）` : '—'],
    ['国籍', m.nationality || '—'],
    ['就任', m.appointed ? `${fmtJaDate(m.appointed)}` : '—'],
    ['基本フォーメーション', m.baseFormation ? `${m.baseFormation}${m.baseFormationShare ? `（在任中の記録 ${m.baseFormationShare.total}試合中 ${m.baseFormationShare.count}試合${m.baseFormationShare.estimated ? `、うち推定 ${m.baseFormationShare.estimated}` : ''}）` : ''}` : '—'],
    ['現役時代のポジション', m.playing_position || '—'],
  ];
  let y = 2.55;
  for (const [k, v] of rows) {
    s.text(x, y, 1.75, 0.42, k, { size: 10.5, color: C.sub, valign: 'middle' });
    s.text(x + 1.8, y, w - 1.8, 0.42, v, { size: 13, bold: true, valign: 'middle', fit: true, min: 8, maxLines: 1 });
    s.line(x, y + 0.42, x + w, y + 0.42, { color: C.line, width: 0.5 });
    y += 0.46;
  }
  // 性格
  const personality = opts.notes.personality ?? m.personality ?? '';
  const by = y + 0.12;
  const bh = 6.92 - by;
  s.rect(x, by, w, bh, { fill: C.panel });
  s.text(x + 0.15, by + 0.1, w - 0.3, 0.26, '性格・人物像', { size: 10, bold: true, color: th.accentText });
  s.text(x + 0.15, by + 0.4, w - 0.3, bh - 0.5, personality || '（未入力）', { size: 11.5, color: personality ? C.ink : C.faint, fit: true, min: 7.5 });

  // 右：基本フォーメーション図（縦）
  const rx = x + w + 0.35;
  const rw = SLIDE_W - MX - rx;
  s.text(rx, 1.45, rw, 0.3, `基本フォーメーション${m.baseFormationShare?.estimated ? '（推定を含む）' : ''}`, { size: 10, bold: true, color: th.accentText, fit: true, min: 7, maxLines: 1 });
  s.text(rx, 1.72, rw, 0.42, m.baseFormation || '記録なし', { size: 20, bold: true });
  const vh = 3.25;
  const vy = 2.2;
  s.rect(rx, vy, rw, vh, { fill: C.pitch });
  const mm = 0.05;
  s.rect(rx + mm, vy + mm, rw - 2 * mm, vh - 2 * mm, { line: C.pitchLine, lineWidth: 0.75 });
  s.line(rx + mm, vy + vh / 2, rx + rw - mm, vy + vh / 2, { color: C.pitchLine, width: 0.75 });
  const pbw = (40.3 / 68) * (rw - 2 * mm);
  const pbh = (16.5 / 105) * (vh - 2 * mm);
  s.rect(rx + (rw - pbw) / 2, vy + mm, pbw, pbh, { line: C.pitchLine, lineWidth: 0.75 });
  s.rect(rx + (rw - pbw) / 2, vy + vh - mm - pbh, pbw, pbh, { line: C.pitchLine, lineWidth: 0.75 });
  const slots = m.baseFormationSlots || [];
  const d = 0.3;
  for (const sl of slots) {
    const cx = rx + 0.2 + (rw - 0.4) * sl.y;
    const cy = vy + 0.2 + (vh - 0.4) * (1 - sl.x);
    s.ellipse(cx - d / 2, cy - d / 2, d, d, { fill: th.accent, line: C.white, lineWidth: 1 });
    s.text(cx - 0.4, cy + d / 2, 0.8, 0.17, sl.label, { size: 6.5, color: C.white, bold: true, align: 'center', fit: true, min: 5, maxLines: 1 });
  }
  s.text(rx, vy + vh + 0.15, rw, 0.26, '現役時代の主な所属', { size: 10, bold: true, color: th.accentText });
  s.text(rx, vy + vh + 0.42, rw, 6.92 - (vy + vh + 0.42), m.playing_career || '—', { size: 10, fit: true, min: 7 });
  return s;
}

function managerRecords(ctx) {
  const { report, th } = ctx;
  const m = report.manager;
  const recs = m.seasonRecords || [];
  const careers = m.careers || [];
  const RPP = 9;
  const CPP = 11;
  const pages = Math.max(1, Math.ceil(recs.length / RPP), Math.ceil(careers.length / CPP));
  const out = [];
  for (let p = 0; p < pages; p++) {
    const s = new Slide(ctx, 'manager-records');
    frame(s, '② 監督情報', `現チームでの通算成績・指導者キャリア${pages > 1 ? `（${p + 1}/${pages}）` : ''}`);
    // 左：成績
    const lw = 7.55;
    s.rect(MX, 1.49, 0.08, 0.3, { fill: th.accent });
    s.text(MX + 0.18, 1.45, lw - 0.2, 0.38, `現チームでの通算成績（${m.appointed ? `${fmtJaMonth(m.appointed)} 就任` : '就任時期 不明'}）`, { size: 14, bold: true, valign: 'middle', fit: true, min: 10, maxLines: 1 });
    const colW = [0.8, 1.45, 0.85, 0.55, 0.5, 0.5, 0.5, 0.85, 0.6, 0.95];
    const head = ['シーズン', '大会', '最終順位', '試合', '勝', '分', '敗', '得点-失点', '勝点', '備考'];
    const rows = [head];
    for (const r of recs.slice(p * RPP, (p + 1) * RPP)) {
      rows.push([
        { text: r.season, bold: true }, r.competition_name,
        { text: r.final_rank != null ? `${r.final_rank}位${r.league_size ? ` / ${r.league_size}` : ''}` : '—', bold: true, color: r.final_rank === 1 ? th.accentText : C.ink },
        r.played ?? '—', r.won ?? '—', r.drawn ?? '—', r.lost ?? '—',
        r.goals_for != null ? `${r.goals_for}-${r.goals_against}` : '—', r.points ?? '—', { text: r.note || '', color: C.sub, wrap: true },
      ]);
    }
    if (!recs.length) rows.push([{ text: '登録されていません', color: C.faint }, '', '', '', '', '', '', '', '', '']);
    if (p === pages - 1 && m.totals) {
      const t = m.totals;
      const winRate = t.played ? pct(t.won / t.played) : '—';
      const bold = (text) => ({ text, bold: true, fill: th.accentTint });
      rows.push([bold('通算'), bold('リーグ戦'), bold(''), bold(t.played), bold(t.won), bold(t.drawn), bold(t.lost), bold(`${t.goals_for}-${t.goals_against}`), bold(t.points), bold(`勝率 ${winRate}`)]);
    }
    s.table(MX, 1.95, colW, [0.34, ...Array(rows.length - 1).fill(0.42)], rows, { size: 10.5, align: ['left', 'left', 'center', 'center', 'center', 'center', 'center', 'center', 'center', 'left'] });
    if (p === pages - 1 && m.tenureMatches?.played) {
      const t = m.tenureMatches;
      s.text(MX, 6.55, lw, 0.4, `参考：データ基盤に記録のある公式戦（全大会）　${t.played}試合 ${t.won}勝 ${t.drawn}分 ${t.lost}敗（得点 ${t.goals_for}・失点 ${t.goals_against}）`, { size: 9.5, color: C.sub, fit: true, min: 7, maxLines: 2 });
    }
    // 右：キャリア
    const rx = MX + lw + 0.35;
    const rw = SLIDE_W - MX - rx;
    s.rect(rx, 1.49, 0.08, 0.3, { fill: th.accent });
    s.text(rx + 0.18, 1.45, rw - 0.2, 0.38, '指導者キャリア', { size: 14, bold: true, valign: 'middle' });
    const crow = [['期間', 'チーム', '肩書（役割）']];
    for (const c of careers.slice(p * CPP, (p + 1) * CPP)) {
      const current = c.team_name === report.team.name;
      const f = current ? th.accentTint : null;
      crow.push([{ text: c.period, fill: f, wrap: true }, { text: c.team_name, bold: true, fill: f, wrap: true }, { text: c.role_title, fill: f, wrap: true }]);
    }
    if (!careers.length) crow.push([{ text: '登録されていません', color: C.faint }, '', '']);
    s.table(rx, 1.95, [1.2, 1.95, rw - 3.15], [0.34, ...Array(crow.length - 1).fill(0.42)], crow, { size: 10.5 });
    out.push(s);
  }
  return out;
}

function systemSummary(ctx) {
  const s = new Slide(ctx, 'system');
  const { report, opts, th } = ctx;
  const sys = report.system;
  frame(s, '③ 基本システム', '3-1　サマリー');
  // 基本フォーメーションの記録がなく、保持時の形（推定を含む）があれば、それを代わりに示す
  const useIp = !sys.base.formation && Boolean(sys.inPossession.formation);
  const base = useIp ? sys.inPossession : sys.base;
  const kindLabel = useIp ? `最も多い保持時の形${base.estimated ? '（SkillCorner の推定を含む）' : ''}` : `最も多く使われた基本フォーメーション${base.estimated ? `（うち推定 ${base.estimated}試合）` : ''}`;
  const lw = 6.0;
  const ph = (lw * 68) / 105;
  // 左上：最多フォーメーション
  s.text(MX, 1.4, 2.2, 0.55, base.formation || '記録なし', { size: 26, bold: true, color: th.accentText, valign: 'middle', fit: true, min: 14, maxLines: 1 });
  s.text(MX + 2.2, 1.4, lw - 2.2, 0.55, base.formation ? `${kindLabel}\n直近${sys.window.used}試合中 ${base.count}試合（${pct(base.count / Math.max(1, sys.window.used))}）` : '形の記録がありません', { size: 10, color: C.sub, valign: 'middle', fit: true, min: 7, maxLines: 2 });
  const P = pitchH(MX, 2.02, lw, ph, s);
  if (base.formation) playersOnPitch(s, P, base.slots);
  if (base.estimated) s.text(MX + 0.12, 2.02 + 0.06, 2.6, 0.22, `推定を含む（${base.estimated}試合）`, { size: 8, bold: true, color: C.pitchLine });
  // 使用率の帯
  const by = 2.02 + ph + 0.14;
  if (base.dist.length) {
    let bx = MX;
    const total = base.dist.reduce((a, d) => a + d.count, 0);
    base.dist.forEach((d, i) => {
      const w = (lw * d.count) / total;
      const fill = i === 0 ? th.accent : [C.sub, C.faint, 'B7C0CC', 'CDD3DC'][Math.min(3, i - 1)];
      s.rect(bx, by, w, 0.26, { fill, line: C.white, lineWidth: 1 });
      if (w > 0.9) s.text(bx, by, w, 0.26, `${d.value}　${pct(d.share)}`, { size: 8.5, bold: true, color: i === 0 ? th.onAccent : C.white, align: 'center', valign: 'middle', fit: true, min: 6, maxLines: 1 });
      bx += w;
    });
    const legend = base.dist.map((d) => `${d.value} ${d.count}試合`).join('　');
    s.text(MX, by + 0.3, lw, 0.24, `使用率（${useIp ? '保持時の形' : '基本フォーメーション'}）：${legend}`, { size: 8.5, color: C.sub, fit: true, min: 6.5, maxLines: 1 });
  }
  const combo = sys.combos[0];
  const ip = sys.inPossession;
  const oop = sys.outOfPossession;
  if (combo) s.text(MX, by + 0.56, lw, 0.3, `主なシステム：基本 ${combo.base} → 保持 ${combo.inPossession} → 非保持 ${combo.outOfPossession}（${combo.count}試合）`, { size: 10, bold: true, fit: true, min: 7, maxLines: 1 });
  else if (ip.formation || oop.formation) {
    const est = ip.estimated || oop.estimated ? '（SkillCorner の推定を含む）' : '';
    s.text(MX, by + 0.56, lw, 0.3, `主な形：保持 ${ip.formation || '—'} → 非保持 ${oop.formation || '—'}${est}`, { size: 10, bold: true, fit: true, min: 7, maxLines: 1 });
  }

  // 右：概要メモ
  const rx = MX + lw + 0.35;
  const rw = SLIDE_W - MX - rx;
  const note = opts.notes.system_summary ?? report.notes.system_summary ?? '';
  s.rect(rx, 1.45, rw, 1.45, { fill: C.panel });
  s.text(rx + 0.15, 1.53, rw - 0.3, 0.26, 'システムの概要', { size: 10, bold: true, color: th.accentText });
  s.text(rx + 0.15, 1.82, rw - 0.3, 1.0, note || '（未入力）', { size: 11.5, color: note ? C.ink : C.faint, fit: true, min: 7.5 });
  // 交代
  s.rect(rx, 3.09, 0.08, 0.3, { fill: th.accent });
  s.text(rx + 0.18, 3.05, rw - 0.2, 0.38, '多く行われた交代の組み合わせ', { size: 14, bold: true, valign: 'middle' });
  const subs = sys.substitutions;
  const who = (p) => (p ? `${p.number != null ? `${p.number} ` : ''}${p.name}${p.detail_position ? `（${p.detail_position}）` : ''}` : '—');
  const rows = [['回数', 'OUT', '', 'IN', '平均']];
  for (const e of subs.pairs.slice(0, 6)) {
    rows.push([{ text: `${e.count}回`, bold: true, align: 'center' }, { text: who(e.out), wrap: true }, { text: '→', align: 'center', color: C.faint }, { text: who(e.in), bold: true, wrap: true }, { text: e.avgMinute != null ? `${Math.round(e.avgMinute)}分` : '—', align: 'center' }]);
  }
  if (rows.length === 1) rows.push(['', { text: '交代の記録がありません', color: C.faint }, '', '', '']);
  s.table(rx, 3.5, [0.6, 2.2, 0.28, 2.2, rw - 5.28], [0.32, ...Array(rows.length - 1).fill(0.38)], rows, { size: 10, align: ['center', 'left', 'center', 'left', 'center'] });
  const sy = 3.5 + 0.32 + (rows.length - 1) * 0.38 + 0.12;
  if (subs.matches) {
    const stat = `1試合平均 ${subs.avgSubs.toFixed(1)}人を交代　／　最初の交代は平均 ${subs.avgFirstMinute != null ? Math.round(subs.avgFirstMinute) : '—'}分（交代の記録がある ${subs.matches}試合）`;
    s.text(rx, sy, rw, 0.28, stat, { size: 10, bold: true, fit: true, min: 7, maxLines: 1 });
    if (subs.patterns.length) {
      s.text(rx, sy + 0.3, rw, 0.5, `ポジション別：${subs.patterns.slice(0, 4).map((p) => `${p.out}→${p.in} ${p.count}回`).join('、')}`, { size: 9.5, color: C.sub, fit: true, min: 7, maxLines: 2 });
    }
  }
  s.text(MX, 6.76, CW, 0.3, windowNote(report, { substitutions: true }), { size: 8.5, color: C.faint, fit: true, min: 6.5, maxLines: 2 });
  return s;
}

function windowNote(report, { substitutions = false } = {}) {
  const w = report.system.window;
  const sys = report.system;
  const est = sys.base.estimated || sys.inPossession.estimated || sys.outOfPossession.estimated
    ? `「推定」は手入力のない試合に SkillCorner のデータから算出した参考値（${sys.base.estimated ? '基本：先発選手の役割。精度は低い。' : ''}保持時：選手の役割とイベント位置、非保持時：守備ブロックの判定）。`
    : '';
  const subs = substitutions && sys.substitutions.estimated ? '交代は SkillCorner の出場時間から作成（同時に複数人が代わった場合の組は、役割からの推定）。' : '';
  return w.used
    ? `集計対象：直近${w.used}試合（${fmtDate(w.from, false)}〜${fmtDate(w.to, false)}、全公式戦）。選手は各ポジションで最も多く起用された選手。${est}${subs}`
    : '集計対象の試合がありません。';
}

/** 「10試合中 7試合（推定 10）」 */
function shareText(shape) {
  if (!shape.formation) return '';
  return `${shape.total}試合中 ${shape.count}試合${shape.estimated ? `（うち推定 ${shape.estimated}）` : ''}`;
}

function systemPhases(ctx) {
  const s = new Slide(ctx, 'phases');
  const { report, opts, th } = ctx;
  frame(s, '③ 基本システム', '3-2　保持時／3-3　非保持時のフォーメーション');
  const colW = (CW - 0.3) / 2;
  // 非保持時の守備ブロックの内訳を出すときは、その分だけピッチを低くする（メモ欄を残す）
  const stH = report.system.outOfPossession.structure ? 0.55 : 0;
  const ph = Math.min((colW * 68) / 105, 6.72 - 1.98 - 0.14 - stH - 0.62);
  const parts = [
    ['3-2　保持時', report.system.inPossession, opts.notes.in_possession ?? report.notes.in_possession],
    ['3-3　非保持時', report.system.outOfPossession, opts.notes.out_of_possession ?? report.notes.out_of_possession],
  ];
  parts.forEach(([label, shape, note], i) => {
    const x = MX + i * (colW + 0.3);
    s.rect(x, 1.49, 0.08, 0.3, { fill: th.accent });
    s.text(x + 0.18, 1.45, 2.4, 0.38, label, { size: 14, bold: true, valign: 'middle' });
    s.text(x + 2.4, 1.45, 1.6, 0.38, shape.formation || '記録なし', { size: 20, bold: true, color: th.accentText, valign: 'middle' });
    const others = shape.dist.slice(1, 3).map((d) => `${d.value} ${d.count}試合`).join('、');
    s.text(x + 4.0, 1.42, colW - 4.0, 0.46, [shareText(shape), others ? `ほか ${others}` : ''].filter(Boolean).join('\n'), { size: 9, color: C.sub, align: 'right', valign: 'middle', fit: true, min: 6.5, maxLines: 2 });
    const P = pitchH(x, 1.98, colW, ph, s);
    if (shape.formation) playersOnPitch(s, P, shape.slots, { marker: 0.44 });
    if (shape.estimated) s.text(x + 0.12, 1.98 + 0.06, 2.2, 0.22, `推定を含む（${shape.estimated}試合）`, { size: 8, bold: true, color: C.pitchLine });
    let ny = 1.98 + ph + 0.14;
    // 非保持時：守備ブロックの瞬間の分布（SkillCorner）。1 つの型に絞らずに示す
    const st = shape.structure;
    if (st) {
      let bx = x;
      st.dist.forEach((d, j) => {
        const w = colW * d.share;
        const fill = j === 0 ? th.accent : [C.sub, C.faint, 'B7C0CC', 'CDD3DC'][Math.min(3, j - 1)];
        s.rect(bx, ny, w, 0.24, { fill, line: C.white, lineWidth: 1 });
        if (w > 0.75) s.text(bx, ny, w, 0.24, `${d.shape} ${pct(d.share)}`, { size: 8, bold: true, color: j === 0 ? th.onAccent : C.white, align: 'center', valign: 'middle', fit: true, min: 6, maxLines: 1 });
        bx += w;
      });
      const backs = st.back.slice(0, 3).map((b) => `${b.n}人 ${pct(b.share)}`).join('、');
      s.text(x, ny + 0.27, colW, 0.22, `守備ブロックの内訳（${st.matches}試合・${st.moments}場面）：${st.dist.slice(0, 4).map((d) => `${d.shape} ${pct(d.share)}`).join('、')}／最終ライン ${backs}`, { size: 8, color: C.sub, fit: true, min: 6, maxLines: 1 });
      ny += 0.55;
    }
    const nh = 6.72 - ny;
    s.rect(x, ny, colW, nh, { fill: C.panel });
    s.text(x + 0.12, ny + 0.08, colW - 0.24, nh - 0.16, note || '（メモ未入力）', { size: 10.5, color: note ? C.ink : C.faint, fit: true, min: 7 });
  });
  s.text(MX, 6.76, CW, 0.3, windowNote(report), { size: 8.5, color: C.faint, fit: true, min: 6.5, maxLines: 2 });
  return s;
}

function peopleGrid(ctx, title, list, kind) {
  const per = 24;
  const out = [];
  const pages = Math.ceil(list.length / per);
  for (let p = 0; p < pages; p++) {
    const s = new Slide(ctx, kind);
    frame(s, '付録', `${title}${pages > 1 ? `（${p + 1}/${pages}）` : ''}`);
    const cols = 6;
    const gap = 0.12;
    const cw = (CW - gap * (cols - 1)) / cols;
    const chh = 1.27;
    list.slice(p * per, (p + 1) * per).forEach((person, i) => {
      const x = MX + (i % cols) * (cw + gap);
      const y = 1.45 + Math.floor(i / cols) * (chh + gap);
      s.rect(x, y, cw, chh, { fill: C.panel });
      const pw = 0.86, phh = 1.075;
      const img = person.photo && ctx.images.cover(person.photo, pw, phh);
      if (img) s.image(x + 0.1, y + 0.1, pw, phh, img);
      else {
        s.rect(x + 0.1, y + 0.1, pw, phh, { fill: C.line });
        s.text(x + 0.1, y + 0.1, pw, phh, 'No Photo', { size: 7, color: C.sub, align: 'center', valign: 'middle' });
      }
      const tx = x + pw + 0.18;
      const tw = cw - pw - 0.24;
      const top = kind === 'squad' ? `${person.number ?? ''}${person.detail_position ? `　${person.detail_position}` : ''}` : person.title || '';
      s.text(tx, y + 0.1, tw, 0.24, top, { size: 9, bold: true, color: ctx.th.accentText, fit: true, min: 6, maxLines: 1 });
      s.text(tx, y + 0.34, tw, 0.46, person.name || '', { size: 11, bold: true, fit: true, min: 6.5, maxLines: 2 });
      s.text(tx, y + 0.82, tw, 0.4, [person.age != null ? `${person.age}歳` : '', person.nationality || ''].filter(Boolean).join('　'), { size: 8.5, color: C.sub, fit: true, min: 6, maxLines: 2 });
    });
    out.push(s);
  }
  return out;
}

/**
 * @param {object} report  buildReport() の結果
 * @param {object} opts    画面の入力
 * @param {{measure:Function, images:import('./images.js').ImageStore}} env
 */
export function buildSlides(report, opts, env) {
  // PowerPoint・LibreOffice は和欧間に空きを入れることがあるので、幅は 6% 余裕を見て測る
  const measure = (t, size, bold) => env.measure(t, size, bold) * 1.06;
  const ctx = { report, opts, th: theme(report.team.color), measure, images: env.images };
  const slides = [cover(ctx)];
  if (opts.sections.recentAcle || opts.sections.recentAll) slides.push(recentSlide(ctx));
  if (opts.sections.manager && report.manager) slides.push(managerProfile(ctx), ...managerRecords(ctx));
  if (opts.sections.system) slides.push(systemSummary(ctx), systemPhases(ctx));
  if (opts.sections.appendix) {
    if (report.staff.length) slides.push(...peopleGrid(ctx, 'コーチングスタッフ', report.staff, 'staff'));
    if (report.squad.length) slides.push(...peopleGrid(ctx, '選手一覧', report.squad, 'squad'));
  }
  slides.forEach((s, i) => { if (i > 0) footer(s, i + 1, slides.length); });
  return slides.map((s) => ({ kind: s.kind, els: s.els }));
}

/** 資料で使う画像の URL（先読み用） */
export function imageUrls(report, opts) {
  const urls = [report.team.logo];
  if (opts.sections.manager && report.manager) urls.push(report.manager.photo);
  if (opts.sections.system) {
    for (const sh of [report.system.base, report.system.inPossession, report.system.outOfPossession]) for (const sl of sh.slots) urls.push(sl.person?.photo);
  }
  if (opts.sections.appendix) for (const p of [...report.staff, ...report.squad]) urls.push(p.photo);
  return urls.filter(Boolean);
}

export { wrapText, LINE_HEIGHT, formationSlots };
