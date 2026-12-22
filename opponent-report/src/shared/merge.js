// 自動取得（SkillCorner）が、手で入れた値を上書きしないための規則と、名前の比較。外部と通信しない。

/** 名前を比べるための正規化（大文字小文字・アクセント・空白・記号の違いを無視） */
export function normName(s) {
  return String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[\s・･·.\-_'’]/g, '');
}

const empty = (v) => v === undefined || v === null || v === '';

/**
 * 文書 doc の項目 field に自動取得が書いてよいか。
 * 空の項目と、前回の自動取得が書いた項目（auto.fields に名前がある）だけ。管理者が手で入れた項目は auto.fields から外れる
 */
export function canWrite(doc, field) {
  if (!doc) return true;
  if (empty(doc[field])) return true;
  return Array.isArray(doc.auto?.fields) && doc.auto.fields.includes(field);
}

/** 候補のうち、書いてよくて値が変わる項目だけを返す（空の値は書かない） */
export function changes(doc, candidate) {
  return Object.fromEntries(Object.entries(candidate).filter(([k, v]) => !empty(v) && canWrite(doc, k) && doc?.[k] !== v));
}
