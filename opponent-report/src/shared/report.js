// Firestore から取り出した行を、資料 1 冊分のデータ（レポート JSON）に集計する。
// 入出力はただのオブジェクトなので、Worker でもテストでも同じように動く。

import { formationSlots, slotLabel } from './formations.js';

export function ageAt(birthDate, asOf) {
  if (!birthDate || !asOf) return null;
  const [by, bm, bd] = birthDate.split('-').map(Number);
  const [ay, am, ad] = asOf.split('-').map(Number);
  let age = ay - by;
  if (am < bm || (am === bm && ad < bd)) age -= 1;
  return age;
}

export function matchResult(m) {
  const gf = m.goals_for;
  const ga = m.goals_against;
  let code;
  let label;
  if (gf > ga) { code = 'W'; label = '勝'; }
  else if (gf < ga) { code = 'L'; label = '負'; }
  else { code = 'D'; label = '分'; }
  let score = `${gf}-${ga}`;
  if (m.decided_in === 'penalties' && m.pk_for != null) {
    score += ` (PK ${m.pk_for}-${m.pk_against})`;
    label = m.pk_for > m.pk_against ? 'PK勝' : 'PK負';
  } else if (m.decided_in === 'extra_time') {
    score += ' (延長)';
  }
  return { code, label, score };
}

function tally(matches) {
  const t = { played: matches.length, won: 0, drawn: 0, lost: 0, goals_for: 0, goals_against: 0 };
  for (const m of matches) {
    const r = matchResult(m).code;
    if (r === 'W') t.won++;
    else if (r === 'D') t.drawn++;
    else t.lost++;
    t.goals_for += m.goals_for;
    t.goals_against += m.goals_against;
  }
  return t;
}

export function distribution(values) {
  const counts = new Map();
  for (const v of values) if (v) counts.set(v, (counts.get(v) || 0) + 1);
  const total = values.filter(Boolean).length;
  return [...counts.entries()]
    .map(([value, count]) => ({ value, count, share: total ? count / total : 0 }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

function personBrief(people, members, id) {
  if (!id) return null;
  const p = people.get(id);
  const mem = members.get(id);
  return {
    id,
    name: p ? p.name_ja : id,
    name_en: p?.name_en ?? null,
    number: mem?.squad_number ?? p?.sc_number ?? null, // sc_number：名簿と対応しなかった SkillCorner の選手の背番号
    position: mem?.position ?? null,
    detail_position: mem?.detail_position ?? null,
    photo: p?.photo_key ? p.photo_key : null,
  };
}

/**
 * 1 つの局面（基本・保持・非保持）について、最も多い形と、枠ごとに最も多く入った選手を出す。
 */
export function shapeSummary(windowMatches, shapesByMatch, positionsByMatch, phase, people, members, sourceByMatch = new Map(), structByMatch = new Map()) {
  const formations = windowMatches.map((m) => shapesByMatch.get(m.id)?.[phase]).filter(Boolean);
  const dist = distribution(formations);
  // 推定（SkillCorner）を使った試合の数。手入力がある局面は手入力を使う
  const estimated = windowMatches.filter((m) => shapesByMatch.get(m.id)?.[phase] && sourceByMatch.get(m.id)?.[phase] === 'auto').length;
  const structure = phase === 'out_of_possession' ? structureSummary(windowMatches, structByMatch) : null;
  if (!dist.length) return { phase, formation: null, count: 0, total: windowMatches.length, recorded: 0, estimated: 0, dist: [], slots: [], structure };
  const formation = dist[0].value;
  const using = windowMatches.filter((m) => shapesByMatch.get(m.id)?.[phase] === formation);
  const template = formationSlots(formation);
  const slots = template.slots.map((s) => {
    const occupants = using.map((m) => positionsByMatch.get(m.id)?.[phase]?.[s.code]).filter(Boolean);
    const d = distribution(occupants);
    const top = d[0];
    return {
      ...s,
      person: top ? personBrief(people, members, top.value) : null,
      count: top ? top.count : 0,
      of: using.length,
      others: d.slice(1, 3).map((o) => ({ ...personBrief(people, members, o.value), count: o.count })),
    };
  });
  return { phase, formation, count: dist[0].count, total: windowMatches.length, recorded: formations.length, estimated, dist, slots, structure };
}

/**
 * 非保持時の守備ブロック（SkillCorner の defensive_structure）を、集計対象の試合の瞬間で合計した分布。
 * 1 つの型に絞らず「4-4-2 21%、5-4-1 17%…」と最終ラインの人数の内訳で示す（推定を使った試合だけ）
 */
export function structureSummary(windowMatches, structByMatch) {
  const counts = new Map();
  let moments = 0;
  let matches = 0;
  for (const m of windowMatches) {
    const st = structByMatch.get(m.id);
    if (!st?.dist?.length) continue;
    matches += 1;
    for (const d of st.dist) {
      counts.set(d.shape, (counts.get(d.shape) || 0) + d.count);
      moments += d.count;
    }
  }
  if (!moments) return null;
  const dist = [...counts].map(([shape, count]) => ({ shape, count, share: count / moments }))
    .sort((a, b) => b.count - a.count || a.shape.localeCompare(b.shape));
  const back = new Map();
  for (const d of dist) { const n = Number(d.shape.split('-')[0]); back.set(n, (back.get(n) || 0) + d.count); }
  return {
    matches, moments,
    dist: dist.slice(0, 6),
    back: [...back].map(([n, count]) => ({ n, count, share: count / moments })).sort((a, b) => b.count - a.count || a.n - b.n),
  };
}

export function substitutionSummary(windowMatches, subsByMatch, positionsByMatch, people, members) {
  const pairs = new Map();
  const patterns = new Map();
  let subCount = 0;
  const firstMinutes = [];
  let matchesWithData = 0;
  let fromSkillcorner = 0; // SkillCorner の出場時間から交代の組を作った試合の数
  for (const m of windowMatches) {
    const subs = subsByMatch.get(m.id);
    if (!subs) continue;
    matchesWithData++;
    if (subs.some((s) => s.source === 'auto')) fromSkillcorner++;
    subCount += subs.length;
    const mins = subs.map((s) => s.minute).filter((x) => x != null);
    if (mins.length) firstMinutes.push(Math.min(...mins));
    const base = positionsByMatch.get(m.id)?.base || {};
    const slotOf = Object.fromEntries(Object.entries(base).map(([slot, pid]) => [pid, slot]));
    for (const s of subs) {
      const key = `${s.player_out_id}>${s.player_in_id}`;
      const e = pairs.get(key) || { out: s.player_out_id, in: s.player_in_id, count: 0, minutes: [] };
      e.count++;
      if (s.minute != null) e.minutes.push(s.minute);
      pairs.set(key, e);
      const outPos = slotOf[s.player_out_id] ? slotLabel(slotOf[s.player_out_id]) : (members.get(s.player_out_id)?.detail_position || members.get(s.player_out_id)?.position || '不明');
      const inPos = members.get(s.player_in_id)?.detail_position || members.get(s.player_in_id)?.position || '不明';
      const pk = `${outPos}>${inPos}`;
      patterns.set(pk, { out: outPos, in: inPos, count: (patterns.get(pk)?.count || 0) + 1 });
    }
  }
  const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  return {
    matches: matchesWithData,
    estimated: fromSkillcorner,
    avgSubs: matchesWithData ? subCount / matchesWithData : null,
    avgFirstMinute: avg(firstMinutes),
    pairs: [...pairs.values()]
      .sort((a, b) => b.count - a.count || (avg(a.minutes) ?? 99) - (avg(b.minutes) ?? 99))
      .slice(0, 8)
      .map((e) => ({ out: personBrief(people, members, e.out), in: personBrief(people, members, e.in), count: e.count, avgMinute: avg(e.minutes) })),
    patterns: [...patterns.values()].sort((a, b) => b.count - a.count).slice(0, 5),
  };
}

/**
 * @param {object} d
 * @param {object} d.team
 * @param {string} d.asOf
 * @param {number} d.window  システム集計に使う直近試合数
 * @param {object[]} d.matches  対象チームの試合（competition の category, name を結合済み）
 * @param {object[]} d.shapes   match_shapes の行（source: 'manual' | 'auto'。auto は SkillCorner の推定）
 * @param {object[]} [d.structures] 非保持時の守備ブロックの分布（試合ごと。{ match_id, moments, dist: [{ shape, count }] }）
 * @param {object[]} d.positions match_positions の行
 * @param {object[]} d.substitutions
 * @param {object[]} d.people   チームに関係する人物
 * @param {object[]} d.memberships チームの所属
 * @param {object[]} d.seasonRecords 監督のシーズン成績
 * @param {object[]} d.careers 監督の指導者キャリア
 * @param {object[]} d.notes
 */
export function buildReport(d) {
  const asOf = d.asOf;
  const people = new Map(d.people.map((p) => [p.id, p]));
  const playerMembers = new Map(d.memberships.filter((m) => m.role === 'player').map((m) => [m.person_id, m]));
  const activeOn = (m) => (!m.start_date || m.start_date <= asOf) && (!m.end_date || m.end_date >= asOf);

  const played = d.matches
    .filter((m) => m.match_date <= asOf && m.goals_for != null && m.goals_against != null)
    .sort((a, b) => b.match_date.localeCompare(a.match_date) || b.id.localeCompare(a.id));

  const shapesByMatch = new Map();
  const sourceByMatch = new Map();
  for (const s of d.shapes) {
    const o = shapesByMatch.get(s.match_id) || {};
    o[s.phase] = s.formation;
    shapesByMatch.set(s.match_id, o);
    const src = sourceByMatch.get(s.match_id) || {};
    src[s.phase] = s.source || 'manual';
    sourceByMatch.set(s.match_id, src);
  }
  const structByMatch = new Map((d.structures || []).map((st) => [st.match_id, st]));
  const positionsByMatch = new Map();
  for (const p of d.positions) {
    const o = positionsByMatch.get(p.match_id) || {};
    (o[p.phase] ||= {})[p.slot] = p.person_id;
    positionsByMatch.set(p.match_id, o);
  }
  const subsByMatch = new Map();
  for (const s of [...d.substitutions].sort((a, b) => a.seq - b.seq)) {
    const a = subsByMatch.get(s.match_id) || [];
    a.push(s);
    subsByMatch.set(s.match_id, a);
  }

  const row = (m) => ({
    id: m.id,
    date: m.match_date,
    competition: m.competition_short || m.competition_name,
    competition_category: m.competition_category,
    round: m.round_label,
    venue: m.venue,
    opponent: m.opponent_name,
    formation: shapesByMatch.get(m.id)?.base ?? null,
    formation_estimated: Boolean(shapesByMatch.get(m.id)?.base) && sourceByMatch.get(m.id)?.base === 'auto', // SkillCorner の推定（参考値）
    ...matchResult(m),
  });
  const recent = (list) => {
    const rows = list.slice(0, 5).map(row);
    return { matches: rows, summary: tally(list.slice(0, 5)) };
  };

  // 監督：基準日時点で在籍中の manager
  const mgrMember = d.memberships
    .filter((m) => m.role === 'manager' && activeOn(m))
    .sort((a, b) => (b.start_date || '').localeCompare(a.start_date || ''))[0];
  let manager = null;
  if (mgrMember) {
    const p = people.get(mgrMember.person_id) || { id: mgrMember.person_id, name_ja: mgrMember.person_id };
    const tenure = played.filter((m) => (m.manager_id ? m.manager_id === p.id : !mgrMember.start_date || m.match_date >= mgrMember.start_date));
    const baseDist = distribution(tenure.map((m) => shapesByMatch.get(m.id)?.base));
    const baseEstimated = baseDist[0] ? tenure.filter((m) => shapesByMatch.get(m.id)?.base === baseDist[0].value && sourceByMatch.get(m.id)?.base === 'auto').length : 0;
    const records = d.seasonRecords
      .filter((r) => r.person_id === p.id && r.team_id === d.team.id)
      .sort((a, b) => String(a.season).localeCompare(String(b.season)));
    const sum = (k) => records.reduce((acc, r) => acc + (r[k] ?? 0), 0);
    const totals = records.length
      ? { played: sum('played'), won: sum('won'), drawn: sum('drawn'), lost: sum('lost'), goals_for: sum('goals_for'), goals_against: sum('goals_against'), points: sum('points') }
      : null;
    manager = {
      id: p.id,
      name: p.name_ja,
      name_en: p.name_en,
      birth_date: p.birth_date,
      age: ageAt(p.birth_date, asOf),
      nationality: p.nationality,
      photo: p.photo_key ? p.photo_key : null,
      playing_position: p.playing_position,
      playing_career: p.playing_career,
      personality: p.personality,
      appointed: mgrMember.start_date,
      title: mgrMember.title || '監督',
      baseFormation: baseDist[0]?.value ?? null,
      baseFormationShare: baseDist[0] ? { count: baseDist[0].count, total: baseDist.reduce((a, x) => a + x.count, 0), estimated: baseEstimated } : null,
      baseFormationSlots: baseDist[0] ? formationSlots(baseDist[0].value).slots : [],
      seasonRecords: records,
      totals,
      tenureMatches: tally(tenure),
      careers: [...d.careers].filter((c) => c.person_id === p.id).sort((a, b) => a.seq - b.seq),
    };
  }

  const windowSize = Math.max(1, Math.min(60, Number(d.window) || 10));
  const windowMatches = played.slice(0, windowSize);
  const system = {
    window: {
      size: windowSize,
      used: windowMatches.length,
      from: windowMatches.length ? windowMatches[windowMatches.length - 1].match_date : null,
      to: windowMatches.length ? windowMatches[0].match_date : null,
    },
    base: shapeSummary(windowMatches, shapesByMatch, positionsByMatch, 'base', people, playerMembers, sourceByMatch),
    inPossession: shapeSummary(windowMatches, shapesByMatch, positionsByMatch, 'in_possession', people, playerMembers, sourceByMatch),
    outOfPossession: shapeSummary(windowMatches, shapesByMatch, positionsByMatch, 'out_of_possession', people, playerMembers, sourceByMatch, structByMatch),
    substitutions: substitutionSummary(windowMatches, subsByMatch, positionsByMatch, people, playerMembers),
    // 「基本 → 保持 → 非保持」の組み合わせ（システム）の出現回数
    combos: distribution(windowMatches.map((m) => {
      const s = shapesByMatch.get(m.id);
      return s?.base && s?.in_possession && s?.out_of_possession ? `${s.base}|${s.in_possession}|${s.out_of_possession}` : null;
    })).slice(0, 3).map((c) => {
      const [base, inPossession, outOfPossession] = c.value.split('|');
      return { base, inPossession, outOfPossession, count: c.count, share: c.share };
    }),
  };

  const staff = d.memberships
    .filter((m) => (m.role === 'coach' || m.role === 'staff') && activeOn(m))
    .sort((a, b) => a.sort_order - b.sort_order)
    .map((m) => {
      const p = people.get(m.person_id) || {};
      return { id: m.person_id, name: p.name_ja, name_en: p.name_en, title: m.title, nationality: p.nationality, age: ageAt(p.birth_date, asOf), photo: p.photo_key ? p.photo_key : null };
    });
  const posOrder = { GK: 0, DF: 1, MF: 2, FW: 3 };
  const squad = d.memberships
    .filter((m) => m.role === 'player' && activeOn(m))
    .sort((a, b) => (posOrder[a.position] ?? 9) - (posOrder[b.position] ?? 9) || (a.squad_number ?? 999) - (b.squad_number ?? 999))
    .map((m) => {
      const p = people.get(m.person_id) || {};
      return { id: m.person_id, name: p.name_ja, name_en: p.name_en, number: m.squad_number, position: m.position, detail_position: m.detail_position, nationality: p.nationality, age: ageAt(p.birth_date, asOf), photo: p.photo_key ? p.photo_key : null };
    });

  return {
    asOf,
    team: {
      id: d.team.id,
      name: d.team.name_ja,
      name_en: d.team.name_en,
      short_name: d.team.short_name,
      country: d.team.country,
      league: d.team.league_name,
      color: d.team.primary_color,
      logo: d.team.logo_key ? d.team.logo_key : null,
    },
    recent: {
      acle: recent(played.filter((m) => m.competition_category === 'acle')),
      all: recent(played),
    },
    manager,
    system,
    notes: Object.fromEntries(d.notes.map((n) => [n.key, n.body])),
    staff,
    squad,
  };
}
