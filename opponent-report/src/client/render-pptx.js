// スライドの配置を PowerPoint（.pptx）に描く。文字と表は PowerPoint 上で編集できる形で入れる。
import PptxGenJS from 'pptxgenjs';
import { FONT } from './render-html.js';

const NO_BORDER = { type: 'none' };

export async function renderPptx(slides, { title = '', author = '' } = {}) {
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE'; // 13.333 x 7.5 in
  pptx.title = title;
  pptx.author = author || '';
  pptx.company = '';
  pptx.theme = { headFontFace: FONT, bodyFontFace: FONT };

  const textOpts = (t) => ({
    fontFace: FONT, fontSize: t.size, bold: !!t.bold, color: t.color,
    align: t.align || 'left', valign: t.valign || 'top', margin: 0,
    lineSpacingMultiple: 1.08, paraSpaceBefore: 0, paraSpaceAfter: 0, fit: 'none', wrap: true,
  });

  for (const s of slides) {
    const slide = pptx.addSlide();
    slide.background = { color: 'FFFFFF' };
    for (const e of s.els) {
      if (e.type === 'rect' || e.type === 'ellipse') {
        slide.addShape(e.type === 'rect' ? pptx.ShapeType.rect : pptx.ShapeType.ellipse, {
          x: e.x, y: e.y, w: e.w, h: e.h,
          fill: e.fill ? { color: e.fill } : { type: 'none' },
          line: e.line ? { color: e.line, width: e.lineWidth ?? 0.75 } : { type: 'none' },
        });
      } else if (e.type === 'line') {
        slide.addShape(pptx.ShapeType.line, {
          x: Math.min(e.x1, e.x2), y: Math.min(e.y1, e.y2), w: Math.abs(e.x2 - e.x1), h: Math.abs(e.y2 - e.y1),
          line: { color: e.color, width: e.width },
        });
      } else if (e.type === 'image') {
        slide.addImage({ data: e.data, x: e.x, y: e.y, w: e.w, h: e.h });
      } else if (e.type === 'text') {
        if (!e.text) continue;
        slide.addText(e.text, { x: e.x, y: e.y, w: e.w, h: e.h, ...textOpts(e) });
      } else if (e.type === 'table') {
        const rows = e.rows.map((row) => row.map((c) => ({
          text: c.text,
          options: {
            ...textOpts({ ...c, valign: 'middle' }),
            fill: c.fill ? { color: c.fill } : { type: 'none' },
            margin: [0, e.pad, 0, e.pad],
            border: [NO_BORDER, NO_BORDER, { type: 'solid', pt: 0.75, color: e.border }, NO_BORDER],
          },
        })));
        slide.addTable(rows, { x: e.x, y: e.y, colW: e.colW, rowH: e.rowH, autoPage: false });
      }
    }
  }
  return pptx.write({ outputType: 'blob' });
}
