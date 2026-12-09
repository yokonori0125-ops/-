// Cloudflare Worker：API（D1）、画像配信（R2）、静的ファイル（Workers Static Assets）
//
// 認証
// - ACCESS_TEAM_DOMAIN と ACCESS_AUD が設定されていれば、すべてのリクエストで
//   Cloudflare Access の JWT を検証する（未設定ならローカル開発用に素通し）。
// - /api/admin/* は、さらに ADMIN_TOKEN（Bearer）が必要。

import { createRemoteJWKSet, jwtVerify } from 'jose';
import { buildReport } from '../shared/report.js';
import { bundleToStatements } from '../shared/import.js';

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
const IMAGE_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
const fail = (status, message, extra = {}) => json({ error: message, ...extra }, status);

let jwks;
async function verifyAccess(request, env) {
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) return true;
  const token = request.headers.get('cf-access-jwt-assertion');
  if (!token) return false;
  const issuer = `https://${env.ACCESS_TEAM_DOMAIN}`;
  jwks ||= createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`));
  try {
    await jwtVerify(token, jwks, { issuer, audience: env.ACCESS_AUD });
    return true;
  } catch {
    return false;
  }
}

function timingSafeEqual(a, b) {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

function isAdmin(request, env) {
  if (!env.ADMIN_TOKEN) return false;
  const h = request.headers.get('authorization') || '';
  const m = h.match(/^Bearer\s+(.+)$/i);
  return !!m && timingSafeEqual(m[1].trim(), env.ADMIN_TOKEN);
}

function today() {
  // 日本時間の日付
  return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

async function listTeams(env) {
  const { results } = await env.DB.prepare(
    `SELECT t.id, t.name_ja, t.name_en, t.short_name, t.league_name, t.country, t.primary_color,
            (SELECT COUNT(*) FROM matches m WHERE m.team_id = t.id AND m.goals_for IS NOT NULL) AS match_count,
            (SELECT MAX(match_date) FROM matches m WHERE m.team_id = t.id AND m.goals_for IS NOT NULL) AS last_match
       FROM teams t ORDER BY t.name_ja`,
  ).all();
  return json({ teams: results });
}

async function report(env, url) {
  const teamId = url.searchParams.get('team') || '';
  const asOf = url.searchParams.get('asOf') || today();
  const windowSize = Number(url.searchParams.get('window') || 10);
  if (!ID_RE.test(teamId)) return fail(400, 'team が不正です');
  if (!DATE_RE.test(asOf)) return fail(400, 'asOf は YYYY-MM-DD');
  const team = await env.DB.prepare('SELECT * FROM teams WHERE id = ?').bind(teamId).first();
  if (!team) return fail(404, 'チームが見つかりません');

  const inMatches = 'SELECT id FROM matches WHERE team_id = ?1 AND match_date <= ?2';
  const [matches, shapes, positions, substitutions, memberships, people, seasonRecords, careers, notes] = await env.DB.batch([
    env.DB.prepare(
      `SELECT m.*, c.category AS competition_category, c.name_ja AS competition_name, c.short_name AS competition_short
         FROM matches m JOIN competitions c ON c.id = m.competition_id
        WHERE m.team_id = ?1 AND m.match_date <= ?2 ORDER BY m.match_date DESC LIMIT 400`,
    ).bind(teamId, asOf),
    env.DB.prepare(`SELECT * FROM match_shapes WHERE match_id IN (${inMatches})`).bind(teamId, asOf),
    env.DB.prepare(`SELECT * FROM match_positions WHERE match_id IN (${inMatches})`).bind(teamId, asOf),
    env.DB.prepare(`SELECT * FROM substitutions WHERE match_id IN (${inMatches})`).bind(teamId, asOf),
    env.DB.prepare('SELECT * FROM memberships WHERE team_id = ?1').bind(teamId),
    env.DB.prepare(
      `SELECT * FROM people WHERE id IN (
         SELECT person_id FROM memberships WHERE team_id = ?1
         UNION SELECT person_id FROM match_positions WHERE match_id IN (${inMatches})
         UNION SELECT player_out_id FROM substitutions WHERE match_id IN (${inMatches})
         UNION SELECT player_in_id FROM substitutions WHERE match_id IN (${inMatches}))`,
    ).bind(teamId, asOf),
    env.DB.prepare('SELECT * FROM manager_season_records WHERE team_id = ?1').bind(teamId),
    env.DB.prepare(`SELECT * FROM coaching_careers WHERE person_id IN (SELECT person_id FROM memberships WHERE team_id = ?1 AND role = 'manager')`).bind(teamId),
    env.DB.prepare('SELECT * FROM team_notes WHERE team_id = ?1').bind(teamId),
  ]);
  return json(buildReport({
    team, asOf, window: windowSize,
    matches: matches.results, shapes: shapes.results, positions: positions.results, substitutions: substitutions.results,
    memberships: memberships.results, people: people.results, seasonRecords: seasonRecords.results,
    careers: careers.results, notes: notes.results,
  }));
}

async function teamPeople(env, teamId) {
  if (!ID_RE.test(teamId)) return fail(400, 'team が不正です');
  const { results } = await env.DB.prepare(
    `SELECT p.id, p.name_ja, p.name_en, p.photo_key, m.role, m.title, m.squad_number, m.position, m.end_date
       FROM memberships m JOIN people p ON p.id = m.person_id
      WHERE m.team_id = ? ORDER BY CASE m.role WHEN 'manager' THEN 0 WHEN 'coach' THEN 1 WHEN 'staff' THEN 2 ELSE 3 END, m.sort_order, m.squad_number`,
  ).bind(teamId).all();
  return json({ people: results });
}

async function serveImage(env, key, request) {
  if (!key || key.includes('..')) return fail(400, 'bad key');
  const obj = await env.IMAGES.get(key, { onlyIf: request.headers });
  if (!obj) return new Response('not found', { status: 404 });
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set('etag', obj.httpEtag);
  headers.set('cache-control', 'private, max-age=300');
  if (!('body' in obj) || !obj.body) return new Response(null, { status: 304, headers });
  return new Response(obj.body, { headers });
}

async function importBundle(env, request) {
  let bundle;
  try {
    bundle = await request.json();
  } catch {
    return fail(400, 'JSON として読めません');
  }
  const { statements, errors, warnings, counts } = bundleToStatements(bundle);
  if (errors.length) return fail(422, '入力に誤りがあります。何も書き込んでいません', { errors, warnings });
  const prepared = statements.map((s) => env.DB.prepare(s.sql).bind(...s.params));
  try {
    // D1 の batch は 1 回の呼び出しがトランザクション。大きな投入は分割する
    for (let i = 0; i < prepared.length; i += 500) await env.DB.batch(prepared.slice(i, i + 500));
  } catch (e) {
    return fail(422, `書き込みに失敗しました: ${e.message}`, { warnings });
  }
  return json({ ok: true, statements: statements.length, counts, warnings });
}

async function uploadImage(env, request, kind, id) {
  if (!ID_RE.test(id)) return fail(400, 'id が不正です');
  const type = (request.headers.get('content-type') || '').split(';')[0].trim();
  const ext = IMAGE_TYPES[type];
  if (!ext) return fail(415, 'JPEG / PNG / WebP のみ受け付けます');
  const body = await request.arrayBuffer();
  if (!body.byteLength) return fail(400, '画像が空です');
  if (body.byteLength > MAX_IMAGE_BYTES) return fail(413, '5MB 以下にしてください');
  const table = kind === 'people' ? 'people' : 'teams';
  const col = kind === 'people' ? 'photo_key' : 'logo_key';
  const row = await env.DB.prepare(`SELECT ${col} AS k FROM ${table} WHERE id = ?`).bind(id).first();
  if (!row) return fail(404, '対象が見つかりません。先にデータを登録してください');
  const key = `${kind}/${id}-${Date.now().toString(36)}.${ext}`;
  await env.IMAGES.put(key, body, { httpMetadata: { contentType: type } });
  await env.DB.prepare(`UPDATE ${table} SET ${col} = ?, updated_at = datetime('now') WHERE id = ?`).bind(key, id).run();
  if (row.k && row.k !== key) await env.IMAGES.delete(row.k);
  return json({ ok: true, key, url: `/img/${key}` });
}

async function exportTeam(env, teamId) {
  if (!ID_RE.test(teamId)) return fail(400, 'team が不正です');
  const team = await env.DB.prepare('SELECT id, name_ja, name_en, short_name, country, league_name, primary_color, logo_key FROM teams WHERE id = ?').bind(teamId).first();
  if (!team) return fail(404, 'チームが見つかりません');
  const inMatches = 'SELECT id FROM matches WHERE team_id = ?1';
  const [competitions, memberships, people, matches, shapes, positions, subs, records, careers, notes] = await env.DB.batch([
    env.DB.prepare(`SELECT * FROM competitions WHERE id IN (SELECT competition_id FROM matches WHERE team_id = ?1)`).bind(teamId),
    env.DB.prepare('SELECT * FROM memberships WHERE team_id = ?1').bind(teamId),
    env.DB.prepare(`SELECT id, name_ja, name_en, birth_date, nationality, photo_key, playing_position, playing_career, personality FROM people WHERE id IN (SELECT person_id FROM memberships WHERE team_id = ?1)`).bind(teamId),
    env.DB.prepare('SELECT * FROM matches WHERE team_id = ?1 ORDER BY match_date').bind(teamId),
    env.DB.prepare(`SELECT * FROM match_shapes WHERE match_id IN (${inMatches})`).bind(teamId),
    env.DB.prepare(`SELECT * FROM match_positions WHERE match_id IN (${inMatches})`).bind(teamId),
    env.DB.prepare(`SELECT * FROM substitutions WHERE match_id IN (${inMatches}) ORDER BY match_id, seq`).bind(teamId),
    env.DB.prepare('SELECT * FROM manager_season_records WHERE team_id = ?1').bind(teamId),
    env.DB.prepare(`SELECT * FROM coaching_careers WHERE person_id IN (SELECT person_id FROM memberships WHERE team_id = ?1) ORDER BY person_id, seq`).bind(teamId),
    env.DB.prepare('SELECT team_id, key, body FROM team_notes WHERE team_id = ?1').bind(teamId),
  ]);
  const careersBy = new Map();
  for (const c of careers.results) {
    const a = careersBy.get(c.person_id) || [];
    a.push({ period: c.period, team_name: c.team_name, role_title: c.role_title });
    careersBy.set(c.person_id, a);
  }
  const strip = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined));
  const matchRows = matches.results.map((m) => {
    const sh = {};
    for (const s of shapes.results.filter((x) => x.match_id === m.id)) sh[s.phase] = { formation: s.formation, positions: {} };
    for (const p of positions.results.filter((x) => x.match_id === m.id)) (sh[p.phase] ||= { positions: {} }).positions[p.slot] = p.person_id;
    return {
      ...strip(m),
      shapes: sh,
      substitutions: subs.results.filter((s) => s.match_id === m.id).map((s) => strip({ minute: s.minute, out: s.player_out_id, in: s.player_in_id })),
    };
  });
  return json({
    version: 1,
    teams: [strip(team)],
    competitions: competitions.results,
    people: people.results.map((p) => ({ ...strip(p), ...(careersBy.has(p.id) ? { coaching_career: careersBy.get(p.id) } : {}) })),
    memberships: memberships.results.map(strip),
    matches: matchRows,
    manager_season_records: records.results.map(strip),
    team_notes: notes.results,
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (!(await verifyAccess(request, env))) return new Response('Forbidden', { status: 403 });

    try {
      if (path.startsWith('/img/') && request.method === 'GET') return await serveImage(env, decodeURIComponent(path.slice(5)), request);

      if (path.startsWith('/api/admin/')) {
        if (!isAdmin(request, env)) return fail(401, '管理トークンが違います');
        if (path === '/api/admin/import' && request.method === 'POST') return await importBundle(env, request);
        let m = path.match(/^\/api\/admin\/(people|teams)\/([^/]+)\/(photo|logo)$/);
        if (m && request.method === 'PUT') {
          if ((m[1] === 'people') !== (m[3] === 'photo')) return fail(404, 'not found');
          return await uploadImage(env, request, m[1], m[2]);
        }
        m = path.match(/^\/api\/admin\/export\/([^/]+)$/);
        if (m && request.method === 'GET') return await exportTeam(env, m[1]);
        if (path === '/api/admin/check' && request.method === 'GET') return json({ ok: true });
        return fail(404, 'not found');
      }

      if (request.method === 'GET') {
        if (path === '/api/teams') return await listTeams(env);
        if (path === '/api/report') return await report(env, url);
        const m = path.match(/^\/api\/teams\/([^/]+)\/people$/);
        if (m) return await teamPeople(env, m[1]);
      }
      if (path.startsWith('/api/')) return fail(404, 'not found');
      return env.ASSETS.fetch(request);
    } catch (e) {
      console.error(e);
      return fail(500, 'サーバーエラーが発生しました');
    }
  },
};
