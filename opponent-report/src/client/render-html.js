// スライドの配置を HTML で描く（画面のプレビュー用）。
import { SLIDE_W, SLIDE_H } from './slides.js';
import { LINE_HEIGHT } from './text.js';

export const FONT = 'BIZ UDPGothic';

function el(tag, style, text) {
  const e = document.createElement(tag);
  Object.assign(e.style, style);
  if (text != null) e.textContent = text;
  return e;
}

/** S: 1 インチあたりの px */
export function renderSlideHTML(slide, S = 72) {
  const root = el('div', { position: 'relative', width: `${SLIDE_W * S}px`, height: `${SLIDE_H * S}px`, background: '#fff', overflow: 'hidden', fontFamily: `"${FONT}", sans-serif` });
  const px = (v) => `${v * S}px`;
  const pt = (v) => `${(v * S) / 72}px`;
  const box = (x, y, w, h) => ({ position: 'absolute', left: px(x), top: px(y), width: px(w), height: px(h), boxSizing: 'border-box' });
  const textEl = (t, x, y, w, h) => {
    const outer = el('div', {
      ...box(x, y, w, h), display: 'flex', flexDirection: 'column',
      justifyContent: { top: 'flex-start', middle: 'center', bottom: 'flex-end' }[t.valign || 'top'],
      overflow: 'hidden',
    });
    outer.appendChild(el('div', {
      fontSize: pt(t.size), fontWeight: t.bold ? '700' : '400', color: `#${t.color}`, textAlign: t.align || 'left',
      lineHeight: String(LINE_HEIGHT), whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', lineBreak: 'strict',
    }, t.text));
    return outer;
  };
  for (const e of slide.els) {
    if (e.type === 'rect' || e.type === 'ellipse') {
      root.appendChild(el('div', {
        ...box(e.x, e.y, e.w, e.h),
        background: e.fill ? `#${e.fill}` : 'transparent',
        border: e.line ? `${pt(e.lineWidth ?? 0.75)} solid #${e.line}` : 'none',
        borderRadius: e.type === 'ellipse' ? '50%' : '0',
      }));
    } else if (e.type === 'line') {
      const horizontal = Math.abs(e.y1 - e.y2) < 1e-6;
      const w = pt(e.width);
      root.appendChild(el('div', horizontal
        ? { position: 'absolute', left: px(Math.min(e.x1, e.x2)), top: `calc(${px(e.y1)} - ${w} / 2)`, width: px(Math.abs(e.x2 - e.x1)), height: w, background: `#${e.color}` }
        : { position: 'absolute', left: `calc(${px(e.x1)} - ${w} / 2)`, top: px(Math.min(e.y1, e.y2)), width: w, height: px(Math.abs(e.y2 - e.y1)), background: `#${e.color}` }));
    } else if (e.type === 'image') {
      const img = el('img', { ...box(e.x, e.y, e.w, e.h), objectFit: 'fill' });
      img.src = e.data;
      img.alt = '';
      root.appendChild(img);
    } else if (e.type === 'text') {
      root.appendChild(textEl(e, e.x, e.y, e.w, e.h));
    } else if (e.type === 'table') {
      let y = e.y;
      e.rows.forEach((row, ri) => {
        let x = e.x;
        row.forEach((c, ci) => {
          const w = e.colW[ci];
          const h = e.rowH[ri];
          root.appendChild(el('div', { ...box(x, y, w, h), background: c.fill ? `#${c.fill}` : 'transparent', borderBottom: `${pt(0.75)} solid #${e.border}` }));
          root.appendChild(textEl({ ...c, valign: 'middle' }, x + e.pad, y, w - e.pad * 2, h));
          x += w;
        });
        y += e.rowH[ri];
      });
    }
  }
  return root;
}
