// 文字の折り返しと、枠に収まる文字サイズの計算。
// measure(text, sizePt, bold) は幅をインチで返す関数（ブラウザでは canvas、PDF では埋め込みフォント）。

const NO_LINE_START = new Set([...'、。，．,.)）」』】〕〉》％%!！?？・ー…ゃゅょっャュョッぁぃぅぇぉァィゥェォ']);
const TOKEN_RE = /[A-Za-z0-9@#%&+\-_.,:;!?'"()/]+|\s+|./gsu;

export function wrapText(text, maxWidth, measure, size, bold) {
  const lines = [];
  for (const para of String(text ?? '').split('\n')) {
    const tokens = para.match(TOKEN_RE) || [''];
    let line = '';
    for (const tok of tokens) {
      const candidate = line + tok;
      if (!line || measure(candidate, size, bold) <= maxWidth || NO_LINE_START.has(tok[0])) {
        line = candidate;
        continue;
      }
      if (/^\s+$/.test(tok)) { lines.push(line); line = ''; continue; }
      lines.push(line.replace(/\s+$/, ''));
      line = tok;
      // 1 語が枠より長い場合は文字単位で割る
      while (measure(line, size, bold) > maxWidth && line.length > 1) {
        let cut = line.length - 1;
        while (cut > 1 && measure(line.slice(0, cut), size, bold) > maxWidth) cut--;
        lines.push(line.slice(0, cut));
        line = line.slice(cut);
      }
    }
    lines.push(line);
  }
  return lines;
}

export const LINE_HEIGHT = 1.3;

/** 枠（w × h インチ）に収まる最大の文字サイズ（pt）を返す */
export function fitSize(text, w, h, measure, { max = 12, min = 7, bold = false, maxLines = Infinity } = {}) {
  for (let s = max; s >= min; s -= 0.5) {
    const lines = wrapText(text, w, measure, s, bold);
    if (lines.length <= maxLines && (lines.length * s * LINE_HEIGHT) / 72 <= h + 1e-6) return s;
  }
  return min;
}

export function canvasMeasurer(fontFamily) {
  const ctx = document.createElement('canvas').getContext('2d');
  const cache = new Map();
  return (text, size, bold) => {
    const key = `${bold ? 1 : 0}|${text}`;
    let w = cache.get(key);
    if (w === undefined) {
      ctx.font = `${bold ? 700 : 400} 100px "${fontFamily}"`;
      w = ctx.measureText(text).width / 100;
      cache.set(key, w);
    }
    return (w * size) / 72;
  };
}
