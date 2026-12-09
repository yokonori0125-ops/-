// データ投入用 JSON（バンドル）を検証し、D1 に流す SQL 文の列に変換する。
// Worker の /api/admin/import と、ローカル投入用スクリプトの両方が使う。
//
// 方針
// - 各行はアップサート。オブジェクトに含めた列だけを更新する（部分更新できる）。
// - 試合の shapes / substitutions、人物の指導者キャリアは「丸ごと置き換え」。
// - 列名は下の許可リストにあるものだけを受け付ける。

import { formationSlots, normalizeFormation } from './formations.js';

export const PHASES = ['base', 'in_possession', 'out_of_possession'];

const TABLES = {
  teams: { pk: ['id'], cols: ['id', 'name_ja', 'name_en', 'short_name', 'country', 'league_name', 'primary_color', 'logo_key'], required: ['id', 'name_ja'], touch: true },
  competitions: { pk: ['id'], cols: ['id', 'name_ja', 'short_name', 'category'], required: ['id', 'name_ja', 'category'] },
  people: { pk: ['id'], cols: ['id', 'name_ja', 'name_en', 'birth_date', 'nationality', 'photo_key', 'playing_position', 'playing_career', 'personality'], required: ['id', 'name_ja'], touch: true },
  memberships: { pk: ['team_id', 'person_id', 'role'], cols: ['team_id', 'person_id', 'role', 'title', 'squad_number', 'position', 'detail_position', 'start_date', 'end_date', 'sort_order'], required: ['team_id', 'person_id', 'role'] },
  matches: { pk: ['id'], cols: ['id', 'team_id', 'competition_id', 'season', 'round_label', 'match_date', 'venue', 'opponent_name', 'goals_for', 'goals_against', 'decided_in', 'pk_for', 'pk_against', 'manager_id', 'source_url'], required: ['id', 'team_id', 'competition_id', 'match_date', 'opponent_name'] },
  manager_season_records: { pk: ['person_id', 'team_id', 'season', 'competition_name'], cols: ['person_id', 'team_id', 'season', 'competition_name', 'final_rank', 'league_size', 'played', 'won', 'drawn', 'lost', 'goals_for', 'goals_against', 'points', 'note'], required: ['person_id', 'team_id', 'season', 'competition_name'] },
  team_notes: { pk: ['team_id', 'key'], cols: ['team_id', 'key', 'body'], required: ['team_id', 'key', 'body'], touch: true },
};

const ORDER = ['teams', 'competitions', 'people', 'memberships', 'matches', 'manager_season_records', 'team_notes'];
const DATE_COLS = new Set(['birth_date', 'start_date', 'end_date', 'match_date']);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function upsert(table, row, where, errors) {
  const def = TABLES[table];
  const unknown = Object.keys(row).filter((k) => !def.cols.includes(k) && !(table === 'matches' && (k === 'shapes' || k === 'substitutions')) && !(table === 'people' && k === 'coaching_career'));
  if (unknown.length) errors.push(`${where}: 未知の項目 ${unknown.join(', ')}`);
  for (const r of def.required) {
    if (row[r] === undefined || row[r] === null || row[r] === '') errors.push(`${where}: ${r} は必須です`);
  }
  for (const c of def.cols) {
    if (DATE_COLS.has(c) && row[c] != null && !DATE_RE.test(row[c])) errors.push(`${where}: ${c} は YYYY-MM-DD 形式にしてください（${row[c]}）`);
  }
  const cols = def.cols.filter((c) => row[c] !== undefined);
  const params = cols.map((c) => (row[c] === '' ? null : row[c]));
  const updates = cols.filter((c) => !def.pk.includes(c)).map((c) => `${c} = excluded.${c}`);
  if (def.touch) updates.push(`updated_at = datetime('now')`);
  const sql = `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')}) ON CONFLICT (${def.pk.join(', ')}) DO ${updates.length ? `UPDATE SET ${updates.join(', ')}` : 'NOTHING'}`;
  return { sql, params };
}

/**
 * @param {object} bundle
 * @returns {{statements:{sql:string,params:any[]}[], errors:string[], warnings:string[], counts:Record<string,number>}}
 */
export function bundleToStatements(bundle) {
  const errors = [];
  const warnings = [];
  const statements = [];
  const counts = {};
  if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) {
    return { statements, errors: ['JSON の最上位はオブジェクトにしてください'], warnings, counts };
  }
  const known = new Set([...ORDER, 'version', 'note']);
  for (const k of Object.keys(bundle)) if (!known.has(k)) errors.push(`未知のキー: ${k}`);

  for (const table of ORDER) {
    const rows = bundle[table];
    if (rows == null) continue;
    if (!Array.isArray(rows)) { errors.push(`${table} は配列にしてください`); continue; }
    counts[table] = rows.length;
    rows.forEach((row, i) => {
      const where = `${table}[${i}]${row && row.id ? `(${row.id})` : ''}`;
      if (!row || typeof row !== 'object') { errors.push(`${where}: オブジェクトではありません`); return; }
      const base = { ...row };
      delete base.shapes; delete base.substitutions; delete base.coaching_career;
      statements.push(upsert(table, base, where, errors));
      // 想定外の列は upsert 内で検出済み
      if (table === 'competitions' && row.category && !['acle', 'league', 'domestic_cup', 'other'].includes(row.category)) {
        errors.push(`${where}: category は acle / league / domestic_cup / other のいずれか`);
      }
      if (table === 'people' && row.coaching_career !== undefined) {
        if (!Array.isArray(row.coaching_career)) errors.push(`${where}: coaching_career は配列`);
        else {
          statements.push({ sql: 'DELETE FROM coaching_careers WHERE person_id = ?', params: [row.id] });
          row.coaching_career.forEach((c, j) => {
            if (!c || !c.period || !c.team_name || !c.role_title) errors.push(`${where}.coaching_career[${j}]: period, team_name, role_title は必須`);
            statements.push({
              sql: 'INSERT INTO coaching_careers (person_id, seq, period, team_name, role_title) VALUES (?, ?, ?, ?, ?)',
              params: [row.id, j + 1, c?.period ?? '', c?.team_name ?? '', c?.role_title ?? ''],
            });
          });
        }
      }
      if (table === 'matches') matchChildren(row, where, statements, errors, warnings);
    });
  }
  return { statements, errors, warnings, counts };
}

function matchChildren(row, where, statements, errors, warnings) {
  if (row.venue && !['H', 'A', 'N'].includes(row.venue)) errors.push(`${where}: venue は H / A / N`);
  if ((row.goals_for == null) !== (row.goals_against == null)) errors.push(`${where}: goals_for と goals_against は両方入れるか両方空にしてください`);
  if (row.decided_in === 'penalties' && (row.pk_for == null || row.pk_against == null)) errors.push(`${where}: PK 戦の場合は pk_for と pk_against が必要です`);
  if (row.shapes !== undefined) {
    statements.push({ sql: 'DELETE FROM match_positions WHERE match_id = ?', params: [row.id] });
    statements.push({ sql: 'DELETE FROM match_shapes WHERE match_id = ?', params: [row.id] });
    const shapes = row.shapes || {};
    for (const [phase, shape] of Object.entries(shapes)) {
      if (!PHASES.includes(phase)) { errors.push(`${where}.shapes: 未知の局面 ${phase}`); continue; }
      const f = normalizeFormation(shape?.formation);
      if (!f) { errors.push(`${where}.shapes.${phase}: formation が不正です（例: 4-2-3-1。GK を除く合計 10）`); continue; }
      statements.push({ sql: 'INSERT INTO match_shapes (match_id, phase, formation) VALUES (?, ?, ?)', params: [row.id, phase, f] });
      const valid = new Set(formationSlots(f).slots.map((s) => s.code));
      const positions = shape.positions || {};
      const seen = new Set();
      for (const [slot, personId] of Object.entries(positions)) {
        if (!valid.has(slot)) { errors.push(`${where}.shapes.${phase}: ${f} に枠 ${slot} はありません（使える枠: ${[...valid].join(', ')}）`); continue; }
        if (seen.has(personId)) warnings.push(`${where}.shapes.${phase}: ${personId} が複数の枠に入っています`);
        seen.add(personId);
        statements.push({ sql: 'INSERT INTO match_positions (match_id, phase, slot, person_id) VALUES (?, ?, ?, ?)', params: [row.id, phase, slot, personId] });
      }
      if (Object.keys(positions).length && Object.keys(positions).length !== 11) warnings.push(`${where}.shapes.${phase}: 配置が ${Object.keys(positions).length} 人です（11 人が望ましい）`);
    }
  }
  if (row.substitutions !== undefined) {
    statements.push({ sql: 'DELETE FROM substitutions WHERE match_id = ?', params: [row.id] });
    (row.substitutions || []).forEach((s, j) => {
      if (!s || !s.out || !s.in) { errors.push(`${where}.substitutions[${j}]: out と in は必須`); return; }
      statements.push({
        sql: 'INSERT INTO substitutions (match_id, seq, minute, player_out_id, player_in_id) VALUES (?, ?, ?, ?, ?)',
        params: [row.id, j + 1, s.minute ?? null, s.out, s.in],
      });
    });
  }
}

function literal(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'boolean') return v ? '1' : '0';
  return `'${String(v).replace(/'/g, "''")}'`;
}

/** wrangler d1 execute --file 用に、パラメータを埋め込んだ SQL 文字列にする */
export function toSqlScript(statements) {
  return statements
    .map(({ sql, params }) => {
      let i = 0;
      return `${sql.replace(/\?/g, () => literal(params[i++]))};`;
    })
    .join('\n') + '\n';
}
