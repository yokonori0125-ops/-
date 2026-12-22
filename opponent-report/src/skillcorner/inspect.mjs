// SkillCorner API の応答に、どの項目があり、どれだけ値が入っているかを数える（外部と通信しない純粋な処理）。
// GitHub Actions の記録は公開リポジトリでは誰でも読めるため、項目名と件数だけを出し、値は出さない。

const filled = (v) => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length);

/**
 * @param {object[]} rows  同じ種類の応答の配列
 * @returns {Map<string, {filled:number, total:number, types:Set<string>}>}  項目のパス（配列は []）→ 件数
 */
export function fieldStats(rows) {
  const out = new Map();
  const add = (path, v) => {
    const s = out.get(path) || { filled: 0, total: 0, types: new Set() };
    s.total += 1;
    if (filled(v)) { s.filled += 1; s.types.add(Array.isArray(v) ? 'array' : typeof v); }
    out.set(path, s);
  };
  const walk = (o, prefix) => {
    for (const [k, v] of Object.entries(o)) {
      const path = prefix ? `${prefix}.${k}` : k;
      add(path, v);
      if (Array.isArray(v)) { for (const x of v) if (x && typeof x === 'object') walk(x, `${path}[]`); }
      else if (v && typeof v === 'object') walk(v, path);
    }
  };
  for (const r of rows) if (r && typeof r === 'object') walk(r, '');
  return out;
}

export function statsTable(title, rows) {
  const lines = [`### ${title}（${rows.length} 件）`, '', '| 項目 | 型 | 値が入っている数 |', '| --- | --- | --- |'];
  for (const [path, s] of fieldStats(rows)) lines.push(`| ${path} | ${[...s.types].join('/') || '—'} | ${s.filled} / ${s.total} |`);
  return lines.join('\n') + '\n';
}
