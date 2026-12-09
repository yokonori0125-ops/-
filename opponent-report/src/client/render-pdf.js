// スライドの配置を PDF に描く（pdf-lib。日本語フォントを埋め込み、使う文字だけに絞る）。
import { PDFDocument, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { SLIDE_W, SLIDE_H } from './slides.js';
import { wrapText, LINE_HEIGHT } from './text.js';
import { loadSubsetter, subsetFont } from './subset.js';

const hex = (h) => rgb(parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255);

// 合字（fl など）は幅の計算がずれるので使わない
const NO_LIGA = { liga: false, clig: false, dlig: false };

let fontBytes;
async function loadFonts() {
  fontBytes ||= Promise.all(['/fonts/BIZUDPGothic-Regular.ttf', '/fonts/BIZUDPGothic-Bold.ttf'].map(async (u) => {
    const r = await fetch(u);
    if (!r.ok) throw new Error(`フォントを読み込めません: ${u}`);
    return r.arrayBuffer();
  }));
  return fontBytes;
}

function dataUrlBytes(dataUrl) {
  const [head, b64] = dataUrl.split(',');
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { bytes, png: head.includes('image/png') };
}

function usedText(slides, bold) {
  let s = '';
  for (const sl of slides) for (const e of sl.els) {
    if (e.type === 'text' && !!e.bold === bold) s += e.text;
    if (e.type === 'table') for (const r of e.rows) for (const c of r) if (!!c.bold === bold) s += c.text;
  }
  return s;
}

export async function renderPdf(slides, { title = '', author = '' } = {}) {
  const [[reg, bold], hb] = await Promise.all([loadFonts(), loadSubsetter('/fonts/hb-subset.wasm')]);
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  // 使う文字だけに絞ったフォントを埋め込む（pdf-lib 側の subset は使わない）
  const fonts = {
    r: await doc.embedFont(subsetFont(hb, reg, usedText(slides, false) + title + author), { subset: false, features: NO_LIGA }),
    b: await doc.embedFont(subsetFont(hb, bold, usedText(slides, true)), { subset: false, features: NO_LIGA }),
  };
  doc.setTitle(title);
  if (author) doc.setAuthor(author);
  doc.setCreator('対戦相手 基礎情報レポート');
  const PW = SLIDE_W * 72;
  const PH = SLIDE_H * 72;
  const images = new Map();
  const embedImage = async (data) => {
    if (!images.has(data)) {
      const { bytes, png } = dataUrlBytes(data);
      images.set(data, png ? await doc.embedPng(bytes) : await doc.embedJpg(bytes));
    }
    return images.get(data);
  };
  const metrics = (font) => {
    const f = font.embedder.font;
    return { asc: f.ascent / f.unitsPerEm, desc: -f.descent / f.unitsPerEm };
  };
  const measureWith = (font) => (t, size) => font.widthOfTextAtSize(t, size) / 72;

  for (const slide of slides) {
    const page = doc.addPage([PW, PH]);
    const X = (x) => x * 72;
    const Y = (y) => PH - y * 72;
    const drawText = (t, x, y, w, h) => {
      const font = t.bold ? fonts.b : fonts.r;
      const lines = wrapText(t.text, w + 0.01, measureWith(font), t.size, t.bold);
      const lh = t.size * LINE_HEIGHT;
      const total = lines.length * lh;
      const top = Y(y);
      let startTop = top;
      if (t.valign === 'middle') startTop = top - (h * 72 - total) / 2;
      else if (t.valign === 'bottom') startTop = top - (h * 72 - total);
      const { asc, desc } = metrics(font);
      const baselineOffset = (lh - (asc + desc) * t.size) / 2 + asc * t.size;
      lines.forEach((line, i) => {
        const baseline = startTop - i * lh - baselineOffset;
        if (baseline < Y(y + h) - t.size * 0.3) return; // 枠の外には描かない
        const lw = font.widthOfTextAtSize(line, t.size);
        let lx = X(x);
        if (t.align === 'center') lx = X(x) + (w * 72 - lw) / 2;
        else if (t.align === 'right') lx = X(x) + w * 72 - lw;
        page.drawText(line, { x: lx, y: baseline, size: t.size, font, color: hex(t.color) });
      });
    };

    for (const e of slide.els) {
      if (e.type === 'rect') {
        page.drawRectangle({
          x: X(e.x), y: Y(e.y + e.h), width: e.w * 72, height: e.h * 72,
          ...(e.fill ? { color: hex(e.fill) } : {}),
          ...(e.line ? { borderColor: hex(e.line), borderWidth: e.lineWidth ?? 0.75 } : {}),
        });
      } else if (e.type === 'ellipse') {
        page.drawEllipse({
          x: X(e.x + e.w / 2), y: Y(e.y + e.h / 2), xScale: (e.w * 72) / 2, yScale: (e.h * 72) / 2,
          ...(e.fill ? { color: hex(e.fill) } : {}),
          ...(e.line ? { borderColor: hex(e.line), borderWidth: e.lineWidth ?? 0.75 } : {}),
        });
      } else if (e.type === 'line') {
        page.drawLine({ start: { x: X(e.x1), y: Y(e.y1) }, end: { x: X(e.x2), y: Y(e.y2) }, thickness: e.width, color: hex(e.color) });
      } else if (e.type === 'image') {
        const img = await embedImage(e.data);
        page.drawImage(img, { x: X(e.x), y: Y(e.y + e.h), width: e.w * 72, height: e.h * 72 });
      } else if (e.type === 'text') {
        drawText(e, e.x, e.y, e.w, e.h);
      } else if (e.type === 'table') {
        let y = e.y;
        e.rows.forEach((row, ri) => {
          let x = e.x;
          const h = e.rowH[ri];
          row.forEach((c, ci) => {
            const w = e.colW[ci];
            if (c.fill) page.drawRectangle({ x: X(x), y: Y(y + h), width: w * 72, height: h * 72, color: hex(c.fill) });
            if (c.text) drawText({ ...c, valign: 'middle' }, x + e.pad, y, w - e.pad * 2, h);
            x += w;
          });
          page.drawLine({ start: { x: X(e.x), y: Y(y + h) }, end: { x: X(x), y: Y(y + h) }, thickness: 0.75, color: hex(e.border) });
          y += h;
        });
      }
    }
  }
  return doc.save();
}
