// SkillCorner の試合データと推定結果を、Firestore に書く内容に変換する（外部と通信しない純粋な処理）。
//
// 書き込みのルール
// - 推定結果は試合の文書の shapes_auto に入れる。分析担当が入れた shapes（手入力）には触れない。
//   レポートは局面ごとに「手入力があれば手入力、なければ推定」を使う。
// - 試合の対応：sc_match_id が同じ文書 → なければ、試合日が ±1 日以内で（両方にスコアがあれば）スコアが同じ文書が 1 つだけあればそれ。
//   見つからなければ試合の文書を新しく作る（ID は sc-<SkillCorner の試合 ID>、auto.created = true）。
// - 新しく作った試合の項目（日付・相手・スコアなど）は、空の項目と、前回この取得が書いた項目（auto.fields）だけを書き換える。
// - 選手・交代：squad.mjs。交代は substitutions_auto に入れ、手入力の substitutions があればそちらを使う。

import { formationSlots, normalizeFormation } from '../shared/formations.js';
import { ID_RE } from '../shared/import.js';
import { canWrite, normName } from '../shared/merge.js';
import { METHOD_VERSION, inPossessionShape, outOfPossessionStructure, baseShape } from './estimate.mjs';

export const MIN_OOP_MOMENTS = 20; // 非保持時の瞬間がこれより少ない試合は推定しない

/** SkillCorner の大会 → こちらの大会（ID・名前・区分） */
export function competitionFor(edition) {
  const comp = edition?.competition || {};
  const name = String(edition?.name || comp.name || '');
  const id = `sc-${comp.id ?? edition?.id ?? 'unknown'}`;
  const base = { id, name_ja: comp.name || name || id };
  if (/^AFC - Champions League - /.test(name) || (comp.area === 'AFC' && /^Champions League$/i.test(comp.name || ''))) return { ...base, short_name: 'ACLE', category: 'acle' };
  if (/Champions League Two/i.test(name)) return { ...base, short_name: 'ACL2', category: 'other' };
  if (/Super ?Cup|Supercup|Charity|Community Shield/i.test(name)) return { ...base, short_name: 'スーパー杯', category: 'other' };
  if (/Cup|Pokal|Coupe|Copa|Coppa|Emperor|Levain|Trophy/i.test(name)) return { ...base, short_name: 'カップ', category: 'domestic_cup' };
  if (/Friendl/i.test(name)) return { ...base, short_name: '親善', category: 'other' };
  return { ...base, short_name: 'リーグ', category: 'league' };
}

/** 対象チームから見た試合の要点 */
export function matchView(m, scTeamId) {
  const isHome = m.home_team?.id === scTeamId;
  const opp = isHome ? m.away_team : m.home_team;
  const gf = isHome ? m.home_team_score : m.away_team_score;
  const ga = isHome ? m.away_team_score : m.home_team_score;
  const round = m.competition_round?.name;
  return {
    date: String(m.date_time || '').slice(0, 10), // UTC の日付（アジア・オセアニアの夜の試合は現地の日付と同じ）
    venue: isHome ? 'H' : 'A',
    opponent: opp?.short_name || opp?.name || '不明',
    gf: Number.isInteger(gf) ? gf : null,
    ga: Number.isInteger(ga) ? ga : null,
    round: round && !/^Round 0$/i.test(round) ? round : null,
    season: m.competition_edition?.season?.name ?? null,
    decided_in: (m.match_periods?.length ?? 0) > 2 ? 'extra_time' : null, // 延長は分かるが、PK 戦の結果は SkillCorner にない
  };
}

const dayDiff = (a, b) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000);

/** 既存の試合の文書から、SkillCorner の試合に当たるものを探す */
export function linkMatch(existing, view, scMatchId) {
  const byId = existing.find((m) => m.sc_match_id === scMatchId);
  if (byId) return byId;
  const near = existing.filter((m) => m.sc_match_id == null && m.match_date && Math.abs(dayDiff(m.match_date, view.date)) <= 1
    && (m.goals_for == null || view.gf == null || (m.goals_for === view.gf && m.goals_against === view.ga)));
  return near.length === 1 ? near[0] : null;
}

/**
 * SkillCorner の選手に当たる人物を、試合日に在籍していた選手から背番号・生年月日・英字名で探す
 * @param {object[]} roster  teams/{id}/roster の文書（role が player のもの）
 * @param {Map<string, object>} people
 * @returns {{id:string|null, tie:boolean}}  tie：同じ点数の人が複数いて決められない
 */
export function matchPlayer(roster, people, date, sp) {
  const active = roster.filter((m) => m.role === 'player' && (!m.start_date || m.start_date <= date) && (!m.end_date || m.end_date >= date));
  const full = normName(`${sp.first_name || ''}${sp.last_name || ''}`);
  const last = normName(sp.last_name);
  let best = null;
  let tie = false;
  for (const m of active) {
    const p = people.get(m.person_id) || {};
    let score = 0;
    if (sp.number != null && m.squad_number === sp.number) score += 2;
    if (sp.birthday && p.birth_date === sp.birthday) score += 3;
    const en = normName(p.name_en);
    if (en && full && en === full) score += 3;
    else if (en && last && last.length >= 3 && en.includes(last)) score += 1;
    if (score < 3) continue; // 背番号だけ・名前の一部だけでは対応させない
    if (!best || score > best.score) { best = { id: m.person_id, score }; tie = false; } else if (score === best.score) tie = true;
  }
  return { id: best && !tie ? best.id : null, tie };
}

/** 推定したライン（後ろ→前、各ラインは左→右）を、フォーメーションの枠に割り当てる */
export function assignSlots(shape, lines, gk) {
  const tpl = formationSlots(shape);
  if (!tpl) return null;
  const outfield = tpl.slots.filter((s) => s.code !== 'GK');
  const order = lines.flat().map((p) => (Array.isArray(p) ? p[0] : p.id));
  if (order.length !== outfield.length) return null;
  const out = Object.fromEntries(outfield.map((s, i) => [s.code, order[i]]));
  if (gk != null) out.GK = gk;
  return { formation: tpl.formation, slots: out };
}

/**
 * 1 試合の推定（shapes_auto に入れる内容）
 * @param {object} o
 * @param {Map} o.prior      役割ごとの保持時の平均位置（data/skillcorner-role-prior.json）
 * @param {Map} [o.basePrior] 役割ごとの非保持時の平均位置（data/skillcorner-role-prior-base.json）。あれば基本フォーメーション（参考値）も推定する
 * @returns {{shapes_auto:object, unmapped:number, notes:string[]}}
 */
export function estimateMatch({ match, events, scTeamId, prior, basePrior, mapPerson }) {
  const notes = [];
  const byId = new Map(match.players.map((p) => [p.id, p]));
  const auto = { source: 'skillcorner', method_version: METHOD_VERSION, sc_match_id: match.id, base: null, in_possession: null, out_of_possession: null };
  let unmapped = 0;
  const gk = match.players.find((p) => p.team_id === scTeamId && p.start_time === '00:00:00' && p.player_role?.acronym === 'GK');
  // 推定したライン（後ろ→前、左→右）を枠に入れ、名簿の選手と対応させる
  const place = (shape, lines) => {
    const a = assignSlots(shape, lines, gk?.id);
    if (!a) return null;
    const positions = {};
    const players = {};
    for (const [slot, scId] of Object.entries(a.slots)) {
      const sp = byId.get(scId);
      if (!sp) continue;
      players[slot] = { id: sp.id, name: sp.short_name || [sp.first_name, sp.last_name].filter(Boolean).join(' ').trim(), number: sp.number ?? null };
      const pid = mapPerson(sp);
      if (pid && ID_RE.test(pid)) positions[slot] = pid;
      else unmapped += 1;
    }
    return { formation: a.formation, positions, players };
  };

  if (basePrior) {
    const b = baseShape(match, scTeamId, basePrior);
    const placed = b.ok ? place(b.shape, b.lines) : null;
    if (placed) {
      auto.base = {
        ...placed, method: 'roles',
        runner_up: b.runnerUp?.tpl ?? null,
        margin: b.runnerUp ? +(b.runnerUp.cost - b.cost).toFixed(2) : null,
      };
    } else {
      auto.base_reason = b.ok ? '枠に割り当てられない' : b.reason;
      notes.push(`基本フォーメーションを推定できませんでした（${auto.base_reason}）`);
    }
  }

  const ip = inPossessionShape(match, events, scTeamId, prior);
  if (ip.ok) {
    const placed = place(ip.shape, ip.lines);
    if (placed) {
      auto.in_possession = {
        ...placed,
        runner_up: ip.runnerUp?.tpl ?? null,
        margin: ip.runnerUp ? +(ip.runnerUp.cost - ip.cost).toFixed(2) : null,
        events: ip.events, min_events: ip.minPerPlayer,
      };
    }
  } else {
    auto.in_possession_reason = ip.reason;
    notes.push(`保持時を推定できませんでした（${ip.reason}）`);
  }

  const oop = outOfPossessionStructure(match, events, scTeamId);
  const top = oop.dist.find((d) => normalizeFormation(d.shape));
  if (oop.moments >= MIN_OOP_MOMENTS && top) {
    auto.out_of_possession = {
      formation: normalizeFormation(top.shape),
      moments: oop.moments,
      dist: oop.dist.slice(0, 8).map((d) => ({ shape: d.shape, count: d.count })),
    };
  } else {
    auto.out_of_possession_reason = `守備ブロックの記録が少ない（${oop.moments} 瞬間）`;
    notes.push(`非保持時を推定できませんでした（守備ブロックの記録 ${oop.moments} 瞬間）`);
  }
  return { shapes_auto: auto, unmapped, notes };
}

/**
 * 試合の文書に書く内容
 * @param {object|null} linked  既存の試合の文書（linkMatch の結果）
 * @param {{sc_version:number, sc_players:object[], substitutions_auto:object[]}|null} squad  出場記録と交代（squad.mjs）
 * @returns {{path:string, id:string, data:object, fields:string[], autoFields:string[], created:boolean}}
 */
export function matchWrite({ teamId, view, scMatchId, competitionId, linked, shapesAuto, squad = null }) {
  const created = !linked;
  const id = linked ? linked.id : `sc-${scMatchId}`;
  const data = { id, team_id: teamId, sc_match_id: scMatchId };
  const fields = ['id', 'team_id', 'sc_match_id'];
  const autoFields = [];
  // 自動で作った試合は、日付・相手・スコアなども入れる（手入力の試合は、手入力の項目を変えない）
  const doc = linked || null;
  const ownable = created || doc?.auto?.created === true;
  if (ownable) {
    const cand = {
      competition_id: competitionId, season: view.season, round_label: view.round, match_date: view.date,
      venue: view.venue, opponent_name: view.opponent, goals_for: view.gf, goals_against: view.ga, decided_in: view.decided_in,
    };
    for (const [k, v] of Object.entries(cand)) {
      if (v == null) continue;
      if (!canWrite(doc, k)) continue;
      data[k] = v;
      fields.push(k);
      autoFields.push(k);
    }
  }
  if (shapesAuto) {
    data.shapes_auto = shapesAuto;
    fields.push('shapes_auto');
  }
  if (squad) {
    Object.assign(data, squad);
    fields.push(...Object.keys(squad));
  }
  return { path: `teams/${teamId}/matches/${id}`, id, data, fields, autoFields, created };
}
