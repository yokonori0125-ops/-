// HarfBuzz（hb-subset、WebAssembly）でフォントを使う文字だけに絞る。
// pdf-lib 内蔵の subset はこのフォントで字形が抜けるため、こちらで絞ってから埋め込む。

let exportsPromise;

export function loadSubsetter(wasmSource) {
  exportsPromise ||= (async () => {
    const bytes = typeof wasmSource === 'string' ? await (await fetch(wasmSource)).arrayBuffer() : wasmSource;
    const { instance } = await WebAssembly.instantiate(bytes, {});
    return instance.exports;
  })();
  return exportsPromise;
}

/**
 * @param {object} hb      loadSubsetter の結果
 * @param {ArrayBuffer|Uint8Array} fontBytes
 * @param {string} text    含める文字
 * @returns {Uint8Array}   絞ったフォント（TrueType）
 */
export function subsetFont(hb, fontBytes, text) {
  const src = fontBytes instanceof Uint8Array ? fontBytes : new Uint8Array(fontBytes);
  const ptr = hb.malloc(src.byteLength);
  new Uint8Array(hb.memory.buffer).set(src, ptr);
  const blob = hb.hb_blob_create(ptr, src.byteLength, 2 /* HB_MEMORY_MODE_WRITABLE */, 0, 0);
  const face = hb.hb_face_create(blob, 0);
  hb.hb_blob_destroy(blob);
  const input = hb.hb_subset_input_create_or_fail();
  if (!input) throw new Error('hb_subset_input_create_or_fail');
  const set = hb.hb_subset_input_unicode_set(input);
  for (const ch of new Set(text)) hb.hb_set_add(set, ch.codePointAt(0));
  for (let c = 0x20; c < 0x7f; c++) hb.hb_set_add(set, c); // 英数字は常に含める
  const subset = hb.hb_subset_or_fail(face, input);
  hb.hb_subset_input_destroy(input);
  if (!subset) {
    hb.hb_face_destroy?.(face);
    hb.free(ptr);
    throw new Error('フォントの絞り込みに失敗しました');
  }
  const out = hb.hb_face_reference_blob(subset);
  const offset = hb.hb_blob_get_data(out, 0);
  const length = hb.hb_blob_get_length(out);
  const result = new Uint8Array(hb.memory.buffer).slice(offset, offset + length);
  hb.hb_blob_destroy(out);
  hb.hb_face_destroy?.(subset);
  hb.hb_face_destroy?.(face);
  hb.free(ptr);
  if (!length) throw new Error('フォントの絞り込み結果が空です');
  return result;
}
