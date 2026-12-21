// 顔写真のフォルダ一括登録：ファイル名からチームの所属者（監督・コーチ・スタッフ・選手）を決める。
// 画面（管理画面）とテストの両方で使うので、DOM に依存しない。
//
// ファイル名（拡張子を除く）の決め方。上から順に試し、1 人に決まったものを使う。
//   1. 人物 ID と一致            例 p-takeuchi.jpg
//   2. 氏名と一致                例 竹内翔.jpg、Sho Takeuchi.png、takeuchi_sho.jpg（英字は姓名の順を問わない）
//   3. 背番号＋氏名              例 07_竹内翔.jpg（背番号と氏名が別の人を指すときは決めない）
//   4. 背番号だけ                例 7.jpg、07.png（選手だけ）
//   5. 「監督」「manager」        監督が 1 人のときだけ
// サブフォルダは見ない（ファイル名だけで決める）。隠しファイルと画像以外は対象外。

export const PHOTO_EXT = /\.(jpe?g|png|webp)$/i;

const ROLE_WORDS = { manager: new Set(['監督', 'manager', 'headcoach']) };

/** 比べるための表記：全角半角・大文字小文字・英字のアクセント・空白と記号の違いをなくす */
export function normKey(s) {
  return String(s ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .normalize('NFD')
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1') // アクセントだけを外す（かなの濁点・半濁点は残す）
    .normalize('NFC')
    .replace(/[\s\p{P}\p{S}_]/gu, '');
}

/** 人物の氏名の表記の候補（日本語名、英字名、英字名の姓名を逆にしたもの） */
function nameKeys(p) {
  const keys = new Set();
  if (p.name_ja) keys.add(normKey(p.name_ja));
  if (p.name_en) {
    keys.add(normKey(p.name_en));
    const parts = String(p.name_en).normalize('NFKC').trim().split(/\s+/);
    if (parts.length > 1) keys.add(normKey([...parts.slice(1), parts[0]].join(' ')));
  }
  keys.delete('');
  return keys;
}

function stemOf(name) {
  const base = String(name).split(/[\\/]/).pop();
  return base.replace(/\.[^.]+$/, '');
}

/**
 * @param {{name:string, path?:string}[]} files  選んだファイル（path はフォルダ内の相対パス）
 * @param {{role:string, squad_number?:number|null, person:{id:string, name_ja?:string, name_en?:string, photo_key?:string}}[]} roster
 * @returns {{
 *   rows: {index:number, file:string, personId:string|null, by:'id'|'name'|'number_name'|'number'|'role'|null, note?:string}[],
 *   ignored: string[],
 * }}
 *   rows はファイルごと（画像だけ。フォルダ内の相対パス順）。personId が null のものは対応する人がいない／決められない。
 *   ignored は対象外にしたファイル（隠しファイル・画像以外）。
 */
export function matchPhotos(files, roster) {
  const byId = new Map();
  const byName = new Map(); // 表記 -> Set(personId)
  const byNumber = new Map(); // 背番号 -> Set(personId)（選手だけ）
  const managers = new Set();
  for (const r of roster) {
    const p = r.person;
    if (!p?.id) continue;
    byId.set(p.id.toLowerCase(), p.id);
    for (const k of nameKeys(p)) {
      if (!byName.has(k)) byName.set(k, new Set());
      byName.get(k).add(p.id);
    }
    if (r.role === 'player' && Number.isInteger(r.squad_number)) {
      if (!byNumber.has(r.squad_number)) byNumber.set(r.squad_number, new Set());
      byNumber.get(r.squad_number).add(p.id);
    }
    if (r.role === 'manager') managers.add(p.id);
  }
  const one = (set) => (set && set.size === 1 ? [...set][0] : null);
  const many = (set) => !!(set && set.size > 1);

  const ignored = [];
  const items = [];
  files.forEach((f, index) => {
    const path = f.path || f.name;
    const base = String(f.name).split(/[\\/]/).pop();
    if (base.startsWith('.') || !PHOTO_EXT.test(base)) { ignored.push(path); return; }
    items.push({ index, file: path, stem: stemOf(base) });
  });
  items.sort((a, b) => a.file.localeCompare(b.file, 'ja', { numeric: true }));

  const rows = items.map(({ index, file, stem }) => {
    const row = { index, file, personId: null, by: null };
    const id = byId.get(stem.toLowerCase());
    if (id) return { ...row, personId: id, by: 'id' };
    const key = normKey(stem);
    const named = byName.get(key);
    if (one(named)) return { ...row, personId: one(named), by: 'name' };
    if (many(named)) return { ...row, note: '同じ氏名の人が複数います' };
    const m = stem.normalize('NFKC').match(/^\s*(\d{1,3})(?:[\s_\-.・]+(.*))?$/);
    if (m) {
      const num = Number(m[1]);
      const byNum = byNumber.get(num);
      const rest = m[2] ? byName.get(normKey(m[2])) : null;
      if (m[2] && one(rest)) {
        if (one(byNum) && one(byNum) !== one(rest)) return { ...row, note: `背番号 ${num} と氏名が別の人を指しています` };
        return { ...row, personId: one(rest), by: 'number_name' };
      }
      if (one(byNum)) return { ...row, personId: one(byNum), by: 'number' };
      if (many(byNum)) return { ...row, note: `背番号 ${num} の選手が複数います` };
      return { ...row, note: `背番号 ${num} の選手がいません` };
    }
    if (ROLE_WORDS.manager.has(key)) {
      if (managers.size === 1) return { ...row, personId: [...managers][0], by: 'role' };
      return { ...row, note: managers.size ? '監督が複数います' : '監督が登録されていません' };
    }
    return { ...row, note: '対応する人が見つかりません' };
  });

  // 同じ人に複数のファイルが当たったら、最初の 1 枚だけを使う
  const seen = new Map();
  for (const r of rows) {
    if (!r.personId) continue;
    if (seen.has(r.personId)) {
      r.note = `${seen.get(r.personId)} と同じ人です（最初の 1 枚だけ登録します）`;
      r.personId = null;
      r.by = null;
    } else {
      seen.set(r.personId, r.file);
    }
  }
  return { rows, ignored };
}

export const MATCH_LABEL = { id: '人物 ID', name: '氏名', number_name: '背番号＋氏名', number: '背番号', role: '監督', manual: '手で選択' };
