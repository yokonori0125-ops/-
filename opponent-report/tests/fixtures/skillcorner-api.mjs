// SkillCorner API の模擬（単体テスト・結合テスト・画面操作のテストで使う）。
// 試合の形式は SkillCorner の /match/{id}/ と dynamic_events（CSV）に合わせた、作りものの最小限のデータ。
import { createServer } from 'node:http';

export const TEAM = 900;
export const USER = 'sc-test';
export const PASS = 'sc-pass';

// 対象チームの先発（役割、保持時のイベント位置。+x が攻撃方向、+y が左）。後ろ 2 人・中盤 4 人・前 4 人に分かれる並び
const LINEUP = [
  ['GK', -45, 0],
  ['LCB', -30, 10], ['RCB', -30, -10],
  ['LB', -12, 30], ['LDM', -14, 8], ['RDM', -14, -8], ['RB', -12, -30],
  ['LW', 18, 30], ['CF', 22, 8], ['CF', 22, -8], ['RW', 18, -30],
];
const OPP_ROLES = ['GK', 'LB', 'LCB', 'RCB', 'RB', 'LM', 'LDM', 'RDM', 'RM', 'CF', 'CF'];

export function playersOf(teamId, roles, { names } = {}) {
  return roles.map((role, i) => ({
    id: teamId * 100 + i,
    team_id: teamId,
    number: i + 1,
    first_name: names?.[i]?.[0] ?? `First${i + 1}`,
    last_name: names?.[i]?.[1] ?? `Player${teamId}x${i + 1}`,
    short_name: names?.[i] ? `${names[i][0][0]}. ${names[i][1]}` : `P. ${teamId}-${i + 1}`,
    birthday: names?.[i]?.[2] ?? null,
    start_time: '00:00:00',
    end_time: null,
    player_role: { acronym: role, name: role },
  }));
}

/**
 * @param {{id:number, date:string, opp:number, oppName:string, home:boolean, gf:number, ga:number, names?:any[], comp?:object, subs?:object[], kit?:object}} o
 *   subs：交代 { out: 先発の番号（0 始まり）, n: 入る選手の背番号, role, frame, time }。frame は 1 秒 10 コマ（後半は 30000 から）
 */
export function makeMatch(o) {
  const us = { id: TEAM, name: 'Test Club FC', short_name: 'Test Club' };
  const them = { id: o.opp, name: `${o.oppName} FC`, short_name: o.oppName };
  const players = [...playersOf(TEAM, LINEUP.map((l) => l[0]), { names: o.names }), ...playersOf(o.opp, OPP_ROLES)];
  for (const p of players) p.playing_time = { total: { start_frame: 0, end_frame: 57000, minutes_played: 95 } };
  for (const sub of o.subs || []) {
    const out = players[sub.out];
    out.end_time = sub.outTime || sub.time;
    out.playing_time.total = { start_frame: 0, end_frame: sub.outFrame ?? sub.frame, minutes_played: 60 };
    players.push({
      ...out, id: TEAM * 100 + sub.n, number: sub.n, first_name: `First${sub.n}`, last_name: `Player${TEAM}x${sub.n}`, short_name: `P. ${TEAM}-${sub.n}`, birthday: '2001-02-03',
      start_time: sub.time, end_time: null, player_role: { acronym: sub.role, name: sub.role }, playing_time: { total: { start_frame: sub.frame, end_frame: 57000, minutes_played: 30 } },
    });
  }
  const kit = o.kit || { jersey_color: '#c8102e', number_color: '#ffffff' };
  const other = { jersey_color: '#0000ff', number_color: '#ffffff' };
  return {
    id: o.id,
    date_time: `${o.date}T10:30:00Z`,
    status: 'closed',
    home_team: o.home ? us : them,
    away_team: o.home ? them : us,
    home_team_score: o.home ? o.gf : o.ga,
    away_team_score: o.home ? o.ga : o.gf,
    home_team_kit: o.home ? kit : other,
    away_team_kit: o.home ? other : kit,
    home_team_coach: null,
    away_team_coach: null,
    competition_edition: o.comp || { id: 5001, name: 'AFC - Champions League - 2025/2026', competition: { id: 77, area: 'AFC', name: 'Champions League' }, season: { id: 1, name: '2025/2026' } },
    competition_round: { id: 1, name: 'Matchday 3' },
    match_periods: [{ period: 1, start_frame: 0, end_frame: 27000 }, { period: 2, start_frame: 30000, end_frame: 57000 }],
    home_team_side: ['left_to_right', 'right_to_left'],
    players,
  };
}

const COLS = ['index', 'match_id', 'frame_start', 'player_id', 'team_id', 'event_type', 'team_in_possession_phase_type', 'team_out_of_possession_phase_type', 'x_start', 'y_start', 'defensive_structure', 'organised_defense'];

/** 保持時：対象チームの先発 10 人に、決まった位置のまわりのイベント。非保持時：相手の保持時のイベントに守備ブロックの判定 */
export function makeEvents(match, { structures = { 442: 30, 541: 12, 4141: 6 }, missingPlayer = false } = {}) {
  const rows = [];
  let frame = 100;
  const us = match.players.filter((p) => p.team_id === TEAM);
  const jitter = [-1.5, 0.5, 1, -0.5, 1.5, -1];
  us.forEach((p, i) => {
    if (i === 0 || i >= LINEUP.length || (missingPlayer && i === 5)) return; // GK、途中出場の選手、欠けさせる選手
    const [, x, y] = LINEUP[i];
    jitter.forEach((j, k) => rows.push({ frame_start: frame++, player_id: p.id, team_id: TEAM, event_type: k % 2 ? 'passing_option' : 'player_possession', team_in_possession_phase_type: ['build_up', 'create', 'finish'][k % 3], team_out_of_possession_phase_type: '', x_start: (x + j).toFixed(2), y_start: (y - j).toFixed(2), defensive_structure: '', organised_defense: '' }));
  });
  const opp = match.players.find((p) => p.team_id !== TEAM && p.player_role.acronym === 'CF');
  for (const [st, n] of Object.entries(structures)) {
    for (let k = 0; k < n; k++) {
      const f = frame++;
      // 同じ瞬間の 2 行目は 1 回だけ数える
      rows.push({ frame_start: f, player_id: opp.id, team_id: opp.team_id, event_type: 'player_possession', team_in_possession_phase_type: 'build_up', team_out_of_possession_phase_type: 'medium_block', x_start: '0', y_start: '0', defensive_structure: st, organised_defense: 'True' });
      if (k === 0) rows.push({ frame_start: f, player_id: opp.id, team_id: opp.team_id, event_type: 'passing_option', team_in_possession_phase_type: 'build_up', team_out_of_possession_phase_type: 'medium_block', x_start: '0', y_start: '0', defensive_structure: st, organised_defense: 'True' });
    }
  }
  // 組織だっていない守備・ブロック以外の局面は数えない
  rows.push({ frame_start: frame++, player_id: opp.id, team_id: opp.team_id, event_type: 'player_possession', team_in_possession_phase_type: 'build_up', team_out_of_possession_phase_type: 'medium_block', x_start: '0', y_start: '0', defensive_structure: '352', organised_defense: 'False' });
  rows.push({ frame_start: frame++, player_id: opp.id, team_id: opp.team_id, event_type: 'player_possession', team_in_possession_phase_type: 'build_up', team_out_of_possession_phase_type: 'chaotic', x_start: '0', y_start: '0', defensive_structure: '352', organised_defense: 'True' });
  const esc = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v ?? ''));
  return [COLS.join(','), ...rows.map((r, i) => COLS.map((c) => esc(c === 'index' ? i : c === 'match_id' ? match.id : r[c])).join(','))].join('\r\n') + '\r\n';
}

// 契約している大会と、そこに出ているチーム（チーム名からの自動照合用）。Twin City の 2 チームは名前だけでは決められない
export const EDITIONS = [
  { id: 5001, name: 'AFC - Champions League - 2025/2026', competition: { id: 77, area: 'AFC', name: 'Champions League' }, season: { id: 1, name: '2025/2026', start_year: 2025, end_year: 2026 } },
  { id: 6001, name: 'KOR - K League 1 - 2026', competition: { id: 88, area: 'KOR', name: 'K League 1' }, season: { id: 2, name: '2026', start_year: 2026, end_year: 2026 } },
];
export const TWIN = [950, 951];
const EDITION_TEAMS = {
  5001: [{ id: TEAM, name: 'Test Club FC' }, { id: 901, name: 'Opp A FC' }],
  6001: [{ id: TEAM, name: 'Test Club FC' }, { id: TWIN[0], name: 'Twin City United' }, { id: TWIN[1], name: 'Twin City Athletic' }],
};

/** 模擬の API サーバー。matches: makeMatch() の配列。noEvents: イベントを返さない試合 ID */
export async function startMockApi({ matches, noEvents = [], eventOptions = {} }) {
  const calls = [];
  const server = createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    calls.push(u.pathname);
    const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.headers.authorization !== `Basic ${Buffer.from(`${USER}:${PASS}`).toString('base64')}`) return json(401, { detail: 'auth' });
    if (u.pathname === '/competition_editions/') return json(200, { results: EDITIONS, next: null });
    if (u.pathname === '/teams/' && u.searchParams.has('competition_edition')) return json(200, { results: EDITION_TEAMS[u.searchParams.get('competition_edition')] || [], next: null });
    if (u.pathname === '/teams/') return json(200, { results: [{ id: TEAM, name: 'Test Club FC', short_name: 'Test Club' }].filter((t) => t.name.toLowerCase().includes((u.searchParams.get('search') || '').toLowerCase())), next: null });
    if (u.pathname === '/matches/') {
      if (Number(u.searchParams.get('team')) !== TEAM) return json(200, { results: [], next: null });
      const offset = Number(u.searchParams.get('offset') || 0);
      const limit = Number(u.searchParams.get('limit') || 100);
      const all = [...matches.map((m) => ({ id: m.id, date_time: m.date_time })), { id: 99999, date_time: '2099-01-01T10:00:00Z' }];
      const page = all.slice(offset, offset + limit);
      return json(200, { results: page, next: offset + limit < all.length ? 'more' : null });
    }
    const mm = u.pathname.match(/^\/match\/(\d+)\/(dynamic_events\/)?$/);
    const match = mm && matches.find((m) => m.id === Number(mm[1]));
    if (!match) return json(404, { detail: 'not found' });
    if (!mm[2]) return json(200, match);
    if (noEvents.includes(match.id)) return json(404, { detail: 'not ready' });
    res.writeHead(200, { 'content-type': 'text/csv' });
    return res.end(makeEvents(match, eventOptions[match.id]));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, base: `http://127.0.0.1:${server.address().port}`, calls };
}
