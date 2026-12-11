// 画像を読み込み、資料の枠に合わせて切り抜いた data URL を作る。
// 3 つの出力（プレビュー・PPTX・PDF）が同じ切り抜き結果を使うので、見た目がそろう。

export class ImageStore {
  /** @param {(key:string)=>Promise<string|null>} resolve  画像のキーを data URL にする関数 */
  constructor(resolve = async (k) => k) {
    this.resolve = resolve;
    this.loaded = new Map(); // key -> HTMLImageElement | null
    this.cache = new Map();
  }

  async preload(keys) {
    const todo = [...new Set(keys.filter((k) => k && !this.loaded.has(k)))];
    await Promise.all(todo.map(async (key) => {
      let src = null;
      try {
        src = await this.resolve(key);
      } catch (e) {
        console.warn('画像を読み込めません', key, e);
      }
      if (!src) { this.loaded.set(key, null); return; }
      await new Promise((done) => {
        const img = new Image();
        img.onload = () => { this.loaded.set(key, img); done(); };
        img.onerror = () => { this.loaded.set(key, null); done(); };
        img.src = src;
      });
    }));
  }

  has(url) {
    return !!(url && this.loaded.get(url));
  }

  /** 枠の縦横比で中央を切り抜いた JPEG（顔写真は上寄せ） */
  cover(url, w, h, { pxPerIn = 220, focusTop = true } = {}) {
    const img = url && this.loaded.get(url);
    if (!img) return null;
    const key = `cover|${url}|${w}|${h}`;
    if (this.cache.has(key)) return this.cache.get(key);
    const outW = Math.round(Math.min(w * pxPerIn, img.naturalWidth));
    const outH = Math.round((outW * h) / w);
    const c = document.createElement('canvas');
    c.width = outW;
    c.height = outH;
    const ctx = c.getContext('2d');
    const scale = Math.max(outW / img.naturalWidth, outH / img.naturalHeight);
    const dw = img.naturalWidth * scale;
    const dh = img.naturalHeight * scale;
    const dy = focusTop ? Math.min(0, (outH - dh) * 0.2) : (outH - dh) / 2;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, outW, outH);
    ctx.drawImage(img, (outW - dw) / 2, dy, dw, dh);
    const data = c.toDataURL('image/jpeg', 0.88);
    this.cache.set(key, data);
    return data;
  }

  /** 枠に収まるように縮小し、余白を透明にした PNG（ロゴ用） */
  contain(url, w, h, { pxPerIn = 200 } = {}) {
    const img = url && this.loaded.get(url);
    if (!img) return null;
    const key = `contain|${url}|${w}|${h}`;
    if (this.cache.has(key)) return this.cache.get(key);
    const outW = Math.round(w * pxPerIn);
    const outH = Math.round(h * pxPerIn);
    const c = document.createElement('canvas');
    c.width = outW;
    c.height = outH;
    const scale = Math.min(outW / img.naturalWidth, outH / img.naturalHeight);
    const dw = img.naturalWidth * scale;
    const dh = img.naturalHeight * scale;
    c.getContext('2d').drawImage(img, (outW - dw) / 2, (outH - dh) / 2, dw, dh);
    const data = c.toDataURL('image/png');
    this.cache.set(key, data);
    return data;
  }

  /** 円形に切り抜いた PNG（ピッチ上の選手） */
  circle(url, { px = 180, ring = '#ffffff', ringRatio = 0.07 } = {}) {
    const img = url && this.loaded.get(url);
    if (!img) return null;
    const key = `circle|${url}|${px}|${ring}`;
    if (this.cache.has(key)) return this.cache.get(key);
    const c = document.createElement('canvas');
    c.width = px;
    c.height = px;
    const ctx = c.getContext('2d');
    const r = px / 2;
    ctx.beginPath();
    ctx.arc(r, r, r, 0, Math.PI * 2);
    ctx.fillStyle = ring;
    ctx.fill();
    ctx.save();
    ctx.beginPath();
    ctx.arc(r, r, r * (1 - ringRatio), 0, Math.PI * 2);
    ctx.clip();
    const scale = Math.max(px / img.naturalWidth, px / img.naturalHeight);
    const dw = img.naturalWidth * scale;
    const dh = img.naturalHeight * scale;
    ctx.drawImage(img, (px - dw) / 2, Math.min(0, (px - dh) * 0.15), dw, dh);
    ctx.restore();
    const data = c.toDataURL('image/png');
    this.cache.set(key, data);
    return data;
  }
}
