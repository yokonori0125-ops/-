// SkillCorner からの形の推定：推定・書き込み内容の決定・レポートの集計とスライド（外部と通信しない部分）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCsv, rolePriorFromJson, inPossessionShape, outOfPossessionStructure, baseShape, classify, TEMPLATES } from '../src/skillcorner/estimate.mjs';
import { competitionFor, matchView, linkMatch, matchPlayer, assignSlots, estimateMatch, matchWrite } from '../src/skillcorner/plan.mjs';
import { appearances, personWrite, playerLinker, rosterWrites, substitutionPairs, teamChanges, teamColor } from '../src/skillcorner/squad.mjs';
import { fieldStats, statsTable } from '../src/skillcorner/inspect.mjs';
import { createClient } from '../src/skillcorner/api.mjs';
import { buildReport } from '../src/shared/report.js';
import { bundleToWrites } from '../src/shared/import.js';
import { normalizeFormation } from '../src/shared/formations.js';
import { buildSlides } from '../src/client/slides.js';
import { makeMatch, makeEvents, startMockApi, TEAM, USER, PASS } from './fixtures/skillcorner-api.mjs';

const prior = rolePriorFromJson(JSON.parse(readFileSync(new URL('../data/skillcorner-role-prior.json', import.meta.url), 'utf8')));
const basePrior = rolePriorFromJson(JSON.parse(readFileSync(new URL('../data/skillcorner-role-prior-base.json', import.meta.url), 'utf8')));
const m1 = makeMatch({ id: 1, date: '2026-11-01', opp: 901, oppName: 'Opp A', home: true, gf: 2, ga: 1 });

test('役割の平均位置：本番用の値がそろっている（Open Data 20 試合から作成）', () => {
  for (const r of ['LB', 'LCB', 'RCB', 'RB', 'LDM', 'RDM', 'LM', 'RM', 'LW', 'RW', 'CF', 'AM']) assert.ok(prior.get(r)?.[0] >= 5, r);
  assert.ok(prior.get('LB')[2] > 0 && prior.get('RB')[2] < 0, '+y が左');
  assert.ok(prior.get('CF')[1] > 0 && prior.get('LCB')[1] < 0, '+x が攻撃方向');
});

test('型の候補はすべて GK を除く 10 人の正しいフォーメーション', () => {
  for (const t of TEMPLATES) assert.equal(normalizeFormation(t), t);
});

test('CSV の読み取り（引用符・改行入りの値）', () => {
  assert.deepEqual(parseCsv('a,b\r\n1,"x,""y""\nz"\r\n2,\r\n'), [{ a: '1', b: 'x,"y"\nz' }, { a: '2', b: '' }]);
  assert.deepEqual(parseCsv(''), []);
});

test('保持時：後ろ 2・中盤 4・前 4 に並んだチームは 2-4-4 と推定し、ラインを左から右に並べる', () => {
  const events = parseCsv(makeEvents(m1));
  const r = inPossessionShape(m1, events, TEAM, prior);
  assert.equal(r.ok, true);
  assert.equal(r.shape, '2-4-4');
  assert.deepEqual(r.lines.map((l) => l.length), [2, 4, 4]);
  assert.deepEqual(r.lines[0].map((p) => p[0]), [90001, 90002]); // LCB（左）→ RCB
  assert.equal(r.events, 60);
  // 1 人でもイベントがなければ推定しない
  const r2 = inPossessionShape(m1, parseCsv(makeEvents(m1, { missingPlayer: true })), TEAM, prior);
  assert.equal(r2.ok, false);
  assert.match(r2.reason, /イベントがない/);
  // 型の当てはめは並びの順に依らない
  const pts = r.lines.flat();
  assert.equal(classify([...pts].reverse()).tpl, classify(pts).tpl);
});

test('非保持時：守備ブロックの分布（組織だった守備・ブロック局面だけ、同じ瞬間は 1 回）', () => {
  const r = outOfPossessionStructure(m1, parseCsv(makeEvents(m1)), TEAM);
  assert.equal(r.moments, 48);
  assert.deepEqual(r.dist.map((d) => [d.shape, d.count]), [['4-4-2', 30], ['5-4-1', 12], ['4-1-4-1', 6]]);
});

test('基本フォーメーション（参考値）：先発の役割を非保持時の平均位置に置いて型に当てはめる', () => {
  for (const r of ['LB', 'LCB', 'RCB', 'RB', 'LDM', 'RDM', 'LM', 'RM', 'LW', 'RW', 'CF', 'AM']) assert.ok(basePrior.get(r)?.[0] >= 5, r);
  // 相手：LB・LCB・RCB・RB／LM・LDM・RDM・RM／CF・CF
  assert.equal(baseShape(m1, 901, basePrior).shape, '4-4-2');
  const r = baseShape(m1, TEAM, basePrior);
  assert.equal(r.ok, true);
  assert.equal(r.shape.split('-')[0], '4');
  assert.deepEqual(r.lines[0].map((p) => p[0]), [90003, 90001, 90002, 90006], 'LB → LCB → RCB → RB（左から右）');
  // 役割が欠けていれば推定しない
  const broken = structuredClone(m1);
  broken.players.find((p) => p.team_id === TEAM && p.player_role.acronym === 'CF').player_role = null;
  assert.equal(baseShape(broken, TEAM, basePrior).ok, false);
});

test('大会の区分：ACLE・ACL2・カップ・リーグ', () => {
  assert.equal(competitionFor({ name: 'AFC - Champions League - 2025/2026', competition: { id: 77, area: 'AFC', name: 'Champions League' } }).category, 'acle');
  assert.equal(competitionFor({ name: 'AFC - Champions League Two - 2025/2026', competition: { id: 78, name: 'Champions League Two' } }).category, 'other');
  assert.equal(competitionFor({ name: 'KOR - Korea Cup - 2025', competition: { id: 9, name: 'Korea Cup' } }).category, 'domestic_cup');
  const k = competitionFor({ name: 'KOR - K League 1 - 2025', competition: { id: 10, name: 'K League 1' } });
  assert.deepEqual(k, { id: 'sc-10', name_ja: 'K League 1', short_name: 'リーグ', category: 'league' });
  const w = bundleToWrites({ competitions: [k] });
  assert.deepEqual(w.errors, [], 'こちらの大会の形式として正しい');
});

test('試合の要点と、既存の試合との対応', () => {
  const v = matchView(m1, TEAM);
  assert.deepEqual(v, { date: '2026-11-01', venue: 'H', opponent: 'Opp A', gf: 2, ga: 1, round: 'Matchday 3', season: '2025/2026', decided_in: null });
  assert.equal(matchView({ ...m1, match_periods: [1, 2, 3, 4].map((period) => ({ period })) }, TEAM).decided_in, 'extra_time', '延長');
  const away = matchView(makeMatch({ id: 2, date: '2026-11-08', opp: 902, oppName: 'Opp B', home: false, gf: 0, ga: 3 }), TEAM);
  assert.deepEqual([away.venue, away.gf, away.ga], ['A', 0, 3]);
  const existing = [
    { id: 'm-a', match_date: '2026-10-31', goals_for: 2, goals_against: 1 }, // 前日・同じスコア → 対応
    { id: 'm-b', match_date: '2026-11-01', goals_for: 0, goals_against: 0 }, // 同じ日・違うスコア → 対応しない
  ];
  assert.equal(linkMatch(existing, v, 1).id, 'm-a');
  assert.equal(linkMatch([...existing, { id: 'm-c', match_date: '2026-11-02' }], v, 1), null, '候補が 2 つなら対応させない');
  assert.equal(linkMatch([{ id: 'x', sc_match_id: 1, match_date: '2020-01-01' }], v, 1).id, 'x', 'sc_match_id が最優先');
  assert.equal(linkMatch([{ id: 'y', sc_match_id: 5, match_date: '2026-11-01' }], v, 1), null, '別の SkillCorner の試合に対応済みなら使わない');
});

test('選手の対応：背番号＋生年月日・英字名。背番号だけでは対応させない', () => {
  const roster = [
    { person_id: 'kim', role: 'player', squad_number: 7 },
    { person_id: 'lee', role: 'player', squad_number: 9 },
    { person_id: 'old', role: 'player', squad_number: 10, end_date: '2026-06-30' },
    { person_id: 'mgr', role: 'manager' },
  ];
  const people = new Map([
    ['kim', { id: 'kim', name_en: 'Kim Min-jae', birth_date: '1996-11-15' }],
    ['lee', { id: 'lee', name_en: 'Lee Kang-in' }],
    ['old', { id: 'old', name_en: 'Old Player' }],
  ]);
  const map = (sp) => matchPlayer(roster, people, '2026-11-01', sp).id;
  assert.equal(map({ number: 7, first_name: 'Min-jae', last_name: 'Kim', birthday: '1996-11-15' }), 'kim');
  assert.equal(map({ number: 99, first_name: 'Kang-in', last_name: 'Lee' }), null, '名前の一部だけでは対応させない');
  assert.equal(map({ number: 9, first_name: 'Kang-in', last_name: 'Lee' }), 'lee', '背番号＋姓');
  assert.equal(map({ number: 9, first_name: 'X', last_name: 'Y' }), null, '背番号だけ');
  assert.equal(map({ number: 10, first_name: 'Old', last_name: 'Player' }), null, '退団済み');
});

test('選手の対応：いなければ新しい人物。手入力の選手と見分けられないときは作らない', () => {
  const people = new Map([
    ['kim', { id: 'kim', name_ja: 'キム', birth_date: '1996-11-15' }],
    ['nodata', { id: 'nodata', name_ja: '名前だけ' }],
    ['sc-5', { id: 'sc-5', name_ja: '直した名前', sc_player_id: 5 }],
  ]);
  const roster = [
    { person_id: 'kim', role: 'player', squad_number: 7 },
    { person_id: 'nodata', role: 'player', squad_number: 9 },
    { person_id: 'sc-5', role: 'player', squad_number: 11, auto: { created: true } },
  ];
  const link = playerLinker({ roster, people });
  assert.equal(link({ id: 1, number: 7, birthday: '1996-11-15' }, '2026-11-01').id, 'kim', '手入力の選手');
  assert.equal(link({ id: 1, number: 20 }, '2026-11-08').id, 'kim', '一度対応した選手は、背番号が変わっても同じ人');
  assert.equal(link({ id: 5, number: 30 }, '2026-11-01').id, 'sc-5', '前回作った人物');
  assert.equal(link({ id: 8, number: 7, birthday: '2000-01-01' }, '2026-11-01').id, 'sc-8', '背番号が同じでも生年月日が違えば別の人');
  const unsure = link({ id: 9, number: 9, birthday: '2000-01-01' }, '2026-11-01');
  assert.equal(unsure.id, null);
  assert.match(unsure.reason, /背番号 9（名前だけ）/);
});

test('人物の書き込み：表記名・英字名・生年月日。直した名前は上書きしない', () => {
  const sp = { id: 8, first_name: 'Min-jae', last_name: 'Kim', short_name: 'K. Min-jae', birthday: '1996-11-15' };
  const w = personWrite('sc-8', sp, null);
  assert.deepEqual(w.data, { id: 'sc-8', name_ja: 'K. Min-jae', name_en: 'Min-jae Kim', birth_date: '1996-11-15', sc_player_id: 8 });
  assert.equal(w.created, true);
  const edited = { ...w.data, name_ja: 'キム・ミンジェ', auto: { fields: ['name_en', 'birth_date'] } };
  assert.equal(personWrite('sc-8', sp, edited), null, '変わる項目がなければ書かない');
  assert.deepEqual(personWrite('sc-8', { ...sp, birthday: '1996-11-16' }, edited).autoFields, ['birth_date']);
});

test('名簿：背番号は最新の試合、ポジションは最も長く出た役割。長く出ていない自動登録の選手は外し、また出れば戻す', () => {
  const app = (person_id, number, role, minutes) => ({ person_id, number, role, minutes });
  const matches = [
    { match_date: '2026-11-01', sc_players: [app('a', 8, 'LDM', 90), app('b', 3, 'LCB', 90), app(null, 5, 'CF', 90)] },
    { match_date: '2026-11-08', sc_players: [app('a', 6, 'CF', 20)] },
    { match_date: '2026-02-01', sc_players: [app('old', 10, 'CF', 90), app('gone', 12, 'CF', 90)] },
  ];
  const roster = [
    { person_id: 'old', role: 'player', squad_number: 10, position: 'FW', detail_position: 'CF', auto: { created: true, fields: ['squad_number', 'position', 'detail_position'] } },
    { person_id: 'b', role: 'player', squad_number: 33, end_date: '2026-06-01', auto: { created: true, fields: ['end_date'] } },
  ];
  const w = Object.fromEntries(rosterWrites({ teamId: 't', matches, roster }).map((x) => [x.data.person_id, x]));
  assert.deepEqual(w.a.data, { team_id: 't', person_id: 'a', role: 'player', squad_number: 6, position: 'MF', detail_position: 'ボランチ' });
  assert.equal(w.a.path, 'teams/t/roster/a__player');
  assert.equal(w.a.created, true);
  assert.equal(w.old.data.end_date, '2026-02-01');
  assert.equal(w.b.data.end_date, null, 'また出場した');
  assert.equal(w.b.data.squad_number, undefined, '手で直した背番号は変えない');
  assert.equal(w.gone, undefined, '長く出ていない選手を新しく登録しない');
  assert.deepEqual(rosterWrites({ teamId: 't', matches: [{ match_date: '2026-11-01' }], roster }), [], '出場記録がなければ何もしない');
});

test('交代：時刻と役割で OUT と IN を組にする（ハーフタイム、同時の複数交代、退場）', () => {
  const m = makeMatch({ id: 9, date: '2026-11-01', opp: 901, oppName: 'A', home: true, gf: 1, ga: 0, subs: [
    // ハーフタイム：退いた選手は前半の終わり（46:30 相当）、入った選手は後半の始まり
    { out: 4, n: 14, role: 'LDM', frame: 30000, time: '00:45:00', outFrame: 27000, outTime: '00:46:30' },
    // 64 分台に 2 人同時：入った順ではなく、役割で組にする
    { out: 8, n: 19, role: 'RB', frame: 41700, time: '01:07:50' },
    { out: 6, n: 12, role: 'CF', frame: 41700, time: '01:07:50' },
  ] });
  const id = (i) => m.players[i].id;
  const r = substitutionPairs(m, TEAM);
  assert.deepEqual(r, { pairs: [
    { minute: 46, out: id(4), in: 90014 },
    { minute: 65, out: id(8), in: 90012 },
    { minute: 65, out: id(6), in: 90019 },
  ], unpaired: 0 });
  // 退場した選手とは組にしない
  m.players[8].red_card = 1;
  assert.equal(substitutionPairs(m, TEAM).unpaired, 1);
  assert.deepEqual(substitutionPairs(m1, TEAM), { pairs: [], unpaired: 0 });
  const a = appearances(m, TEAM, (x) => (x === 90014 ? 'p14' : undefined));
  assert.equal(a.length, 14);
  assert.deepEqual(a.find((x) => x.sc_id === 90014), { sc_id: 90014, person_id: 'p14', number: 14, role: 'LDM', minutes: 30 });
  // 分は試合時計で数える（追加時間は 45・90 分にまとめ、延長は 90 分から）
  const minutes = (periods, frame) => {
    const m = makeMatch({ id: 2, date: '2026-11-02', opp: 901, oppName: 'X', home: true, gf: 1, ga: 0, subs: [{ out: 8, n: 19, role: 'CF', frame, time: '01:59:59' }] });
    m.match_periods = periods.map(([start_frame, end_frame]) => ({ start_frame, end_frame }));
    return substitutionPairs(m, TEAM).pairs[0].minute;
  };
  const long = [[10, 28510], [28520, 58000], [58010, 67010], [67020, 76020]];
  assert.equal(minutes(long, 6010), 11, '前半');
  assert.equal(minutes(long, 28000), 45, '前半の追加時間');
  assert.equal(minutes(long, 28520), 46, '後半の始まり');
  assert.equal(minutes(long, 40520), 66, '前半の追加時間を足さない');
  assert.equal(minutes(long, 57000), 90, '後半の追加時間');
  assert.equal(minutes(long, 58010 + 1200), 93, '延長');
});

test('チームの基本情報：英字名・リーグ・ホームのユニフォームの色', () => {
  assert.equal(teamColor(m1, TEAM), '#C8102E');
  assert.equal(teamColor(m1, 901), null, 'アウェーの色は使わない');
  const white = makeMatch({ id: 3, date: '2026-11-01', opp: 901, oppName: 'A', home: true, gf: 0, ga: 0, kit: { jersey_color: '#ffffff', number_color: '#112233' }, comp: { name: 'KOR - K League 1 - 2026', competition: { id: 88, name: 'K League 1' } } });
  assert.equal(teamColor(white, TEAM), '#112233', '白いユニフォームなら番号の色');
  assert.deepEqual(teamChanges({ name_en: '手入力' }, { scTeamId: TEAM, scTeamName: 'Test Club FC', matches: [m1, white] }), { league_name: 'K League 1', primary_color: '#C8102E' });
  assert.equal(teamChanges({}, { scTeamId: TEAM, matches: [m1] }).name_en, 'Test Club FC');
});

test('API の項目の調査：項目名と件数だけを出し、値は出さない', () => {
  const s = fieldStats([{ a: 'secret', b: null, c: [{ d: 1 }, { d: '' }] }]);
  assert.deepEqual([s.get('a').filled, s.get('b').filled, s.get('c[].d').filled, s.get('c[].d').total], [1, 0, 1, 2]);
  assert.ok(!statsTable('t', [{ a: 'secret' }]).includes('secret'));
});

test('枠の割り当て：ラインの順（後ろ→前、左→右）にフォーメーションの枠へ', () => {
  const a = assignSlots('4-2-3-1', [[[1], [2], [3], [4]], [[5], [6]], [[7], [8], [9]], [[10]]], 0);
  assert.deepEqual(a.slots, { LB: 1, LCB: 2, RCB: 3, RB: 4, LDM: 5, RDM: 6, LAM: 7, AM: 8, RAM: 9, CF: 10, GK: 0 });
  assert.equal(assignSlots('4-4-2', [[[1]]], 0), null, '人数が合わない');
});

test('1 試合の推定：対応した選手は人物 ID、しなかった選手は表記名で残す', () => {
  const events = parseCsv(makeEvents(m1));
  const { shapes_auto: a, unmapped } = estimateMatch({ match: m1, events, scTeamId: TEAM, prior, mapPerson: (sp) => (sp.number === 2 ? 'person-two' : null) });
  assert.equal(a.source, 'skillcorner');
  assert.equal(a.in_possession.formation, '2-4-4');
  assert.deepEqual(a.in_possession.positions, { LCB: 'person-two' });
  assert.equal(a.in_possession.players.GK.number, 1);
  assert.equal(Object.keys(a.in_possession.players).length, 11);
  assert.equal(unmapped, 10);
  assert.equal(a.out_of_possession.formation, '4-4-2');
  assert.equal(a.out_of_possession.moments, 48);
  // 守備ブロックの記録が少なければ非保持時は推定しない
  const few = estimateMatch({ match: m1, events: parseCsv(makeEvents(m1, { structures: { 442: 5 } })), scTeamId: TEAM, prior, mapPerson: () => null });
  assert.equal(few.shapes_auto.out_of_possession, null);
  assert.match(few.notes.join(), /非保持時を推定できませんでした/);
  // 非保持時の役割の平均位置を渡さなければ、基本フォーメーションは推定しない
  assert.equal(a.base, null);
});

test('1 試合の推定：基本フォーメーション（参考値）を枠に割り当てて入れる', () => {
  const events = parseCsv(makeEvents(m1));
  const { shapes_auto: a } = estimateMatch({ match: m1, events, scTeamId: TEAM, prior, basePrior, mapPerson: (sp) => (sp.number === 2 ? 'person-two' : null) });
  assert.equal(a.method_version, 2);
  assert.equal(a.base.method, 'roles');
  assert.equal(normalizeFormation(a.base.formation), a.base.formation);
  assert.equal(a.base.players.GK.number, 1);
  assert.equal(Object.keys(a.base.players).length, 11);
  assert.equal(a.base.positions.LCB, 'person-two', 'LCB（背番号 2）は名簿の人物');
  assert.equal(a.in_possession.formation, '2-4-4', '保持時は従来どおり');
});

test('試合の書き込み：新規は日付などを含めて作る。手入力の試合は shapes_auto と対応だけを足す', () => {
  const v = matchView(m1, TEAM);
  const shapesAuto = { source: 'skillcorner' };
  const created = matchWrite({ teamId: 't', view: v, scMatchId: 1, competitionId: 'sc-77', linked: null, shapesAuto });
  assert.equal(created.path, 'teams/t/matches/sc-1');
  assert.equal(created.created, true);
  assert.equal(created.data.opponent_name, 'Opp A');
  assert.ok(created.autoFields.includes('goals_for'));
  const manual = { id: 'm-a', match_date: '2026-10-31', opponent_name: '相手A', goals_for: 2, goals_against: 1, shapes: { base: { formation: '4-4-2' } } };
  const linked = matchWrite({ teamId: 't', view: v, scMatchId: 1, competitionId: 'sc-77', linked: manual, shapesAuto });
  assert.deepEqual(linked.fields, ['id', 'team_id', 'sc_match_id', 'shapes_auto']);
  assert.equal(linked.data.shapes, undefined);
  // 自動で作った試合を管理者が直した項目（auto.fields から外れたもの）は書き換えない
  const autoDoc = { id: 'sc-1', auto: { created: true, fields: ['match_date', 'goals_for', 'goals_against'] }, opponent_name: '手で直した名前', match_date: '2026-11-01' };
  const again = matchWrite({ teamId: 't', view: v, scMatchId: 1, competitionId: 'sc-77', linked: autoDoc, shapesAuto });
  assert.equal(again.data.opponent_name, undefined);
  assert.equal(again.data.goals_for, 2);
});

test('データ投入：skillcorner_team_id は正の整数', () => {
  assert.deepEqual(bundleToWrites({ teams: [{ id: 't', name_ja: 'T', skillcorner_team_id: 2158 }] }).errors, []);
  assert.equal(bundleToWrites({ teams: [{ id: 't', name_ja: 'T', skillcorner_team_id: '2158' }] }).errors.length, 1);
  assert.equal(bundleToWrites({ teams: [{ id: 't', name_ja: 'T', skillcorner_team_id: -1 }] }).errors.length, 1);
});

// ---- レポート ----

function reportInput({ withManual }) {
  const matches = [1, 2, 3].map((i) => ({ id: `m${i}`, team_id: 't', match_date: `2026-11-0${i}`, goals_for: 1, goals_against: 0, competition_category: 'league', competition_name: 'L', opponent_name: `O${i}` }));
  const shapes = [];
  const positions = [];
  // 推定：3 試合とも保持 2-4-4（m3 だけ 3-4-3）、非保持 4-4-2
  for (const m of matches) {
    shapes.push({ match_id: m.id, phase: 'in_possession', formation: m.id === 'm3' ? '3-4-3' : '2-4-4', source: 'auto' });
    shapes.push({ match_id: m.id, phase: 'out_of_possession', formation: '4-4-2', source: 'auto' });
    positions.push({ match_id: m.id, phase: 'in_possession', slot: 'GK', person_id: 'sc-1' });
  }
  if (withManual) {
    // 分析担当の手入力（m1 の保持時）は推定より優先される → store.js は推定の行を入れない
    shapes.splice(0, 1, { match_id: 'm1', phase: 'in_possession', formation: '3-4-3', source: 'manual' });
    shapes.push({ match_id: 'm1', phase: 'base', formation: '3-4-3', source: 'manual' });
  }
  return {
    team: { id: 't', name_ja: 'T' }, asOf: '2026-12-01', window: 10, matches, shapes, positions, substitutions: [],
    structures: [
      { match_id: 'm1', moments: 50, dist: [{ shape: '4-4-2', count: 30 }, { shape: '5-4-1', count: 20 }] },
      { match_id: 'm2', moments: 50, dist: [{ shape: '4-4-2', count: 20 }, { shape: '4-1-4-1', count: 30 }] },
    ],
    people: [{ id: 'sc-1', name_ja: 'K. Goalie', sc_number: 21 }], memberships: [], seasonRecords: [], careers: [], notes: [],
  };
}

test('レポート：推定を使った試合数、守備ブロックの合計、名簿にない選手の表記名', () => {
  const r = buildReport(reportInput({ withManual: false }));
  const ip = r.system.inPossession;
  assert.equal(ip.formation, '2-4-4');
  assert.equal(ip.count, 2);
  assert.equal(ip.estimated, 3);
  assert.deepEqual(ip.slots.find((s) => s.code === 'GK').person, { id: 'sc-1', name: 'K. Goalie', name_en: null, number: 21, position: null, detail_position: null, photo: null });
  const st = r.system.outOfPossession.structure;
  assert.equal(st.matches, 2);
  assert.equal(st.moments, 100);
  assert.deepEqual(st.dist.map((d) => [d.shape, d.count]), [['4-4-2', 50], ['4-1-4-1', 30], ['5-4-1', 20]]);
  assert.deepEqual(st.back.map((b) => [b.n, b.count]), [[4, 80], [5, 20]]);
  assert.equal(r.system.base.formation, null);
  assert.equal(r.system.base.estimated, 0);
});

test('レポート：手入力がある局面は手入力として数える', () => {
  const r = buildReport(reportInput({ withManual: true }));
  assert.equal(r.system.inPossession.estimated, 2);
  // m1：手入力 3-4-3、m2：推定 2-4-4、m3：推定 3-4-3
  assert.equal(r.system.inPossession.formation, '3-4-3');
  assert.deepEqual(r.system.inPossession.dist.map((d) => [d.value, d.count]), [['3-4-3', 2], ['2-4-4', 1]]);
  assert.equal(r.system.base.formation, '3-4-3');
});

test('スライド：基本フォーメーションがなければ保持時の推定をサマリーに出し、推定であることを書く', () => {
  const r = buildReport(reportInput({ withManual: false }));
  const opts = { sections: { system: true }, notes: {}, classification: '社内限り' };
  const images = { circle: () => null, cover: () => null };
  const slides = buildSlides(r, opts, { measure: (t, size) => (t.length * size) / 72, images });
  const text = (k) => slides.find((s) => s.kind === k).els.filter((e) => e.type === 'text').map((e) => e.text).join('\n');
  assert.match(text('system'), /最も多い保持時の形（SkillCorner の推定を含む）/);
  assert.match(text('system'), /主な形：保持 2-4-4 → 非保持 4-4-2/);
  assert.match(text('phases'), /うち推定 3/);
  assert.match(text('phases'), /守備ブロックの内訳（2試合・100場面）：4-4-2 50%/);
  assert.match(text('phases'), /最終ライン 4人 80%、5人 20%/);
  assert.match(text('phases'), /SkillCorner のデータから算出した参考値/);
  assert.ok(text('phases').includes('K. Goalie'));
});

test('レポート・スライド：基本フォーメーションの推定は「推定」「*」と明記し、手入力を優先する', () => {
  const input = reportInput({ withManual: false });
  input.matches.forEach((m) => { m.competition_category = 'acle'; m.competition_short = 'ACLE'; });
  // m1：手入力の基本 4-4-2、m2・m3：推定の基本 4-2-3-1
  input.shapes.push({ match_id: 'm1', phase: 'base', formation: '4-4-2', source: 'manual' });
  for (const id of ['m2', 'm3']) input.shapes.push({ match_id: id, phase: 'base', formation: '4-2-3-1', source: 'auto' });
  input.memberships = [{ team_id: 't', person_id: 'mgr', role: 'manager', start_date: '2026-01-01' }];
  input.people.push({ id: 'mgr', name_ja: '監督' });
  const r = buildReport(input);
  const rows = Object.fromEntries(r.recent.all.matches.map((m) => [m.id, m]));
  assert.equal(rows.m1.formation_estimated, false);
  assert.equal(rows.m2.formation_estimated, true);
  assert.equal(r.system.base.formation, '4-2-3-1');
  assert.equal(r.system.base.estimated, 2);
  assert.deepEqual(r.manager.baseFormationShare, { count: 2, total: 3, estimated: 2 });
  const opts = { sections: { recentAcle: true, recentAll: true, manager: true, system: true }, notes: {}, classification: '社内限り' };
  const images = { circle: () => null, cover: () => null, contain: () => null };
  const slides = buildSlides(r, opts, { measure: (t, size) => (t.length * size) / 72, images });
  const text = (k) => slides.find((s) => s.kind === k).els.filter((e) => e.type === 'text').map((e) => e.text).join('\n');
  const cells = slides.find((s) => s.kind === 'recent').els.filter((e) => e.type === 'table').flatMap((e) => e.rows.flat()).map((c) => (typeof c === 'string' ? c : c?.text));
  assert.ok(cells.includes('4-2-3-1*') && cells.includes('4-4-2'), '推定の試合だけ * を付ける');
  assert.match(text('recent'), /先発選手の役割から推定した基本布陣（参考値/);
  assert.match(text('manager'), /3試合中 2試合、うち推定 2/);
  assert.match(text('manager'), /基本フォーメーション（推定を含む）/);
  assert.match(text('system'), /最も多く使われた基本フォーメーション（うち推定 2試合）/);
  assert.match(text('system'), /基本：先発選手の役割。精度は低い。/);
});

test('レポート・スライド：SkillCorner の出場時間から作った交代は、その旨を書く', () => {
  const input = reportInput({ withManual: false });
  input.substitutions = [{ match_id: 'm1', seq: 1, minute: 60, player_out_id: 'sc-1', player_in_id: 'sc-2', source: 'auto' }];
  input.people.push({ id: 'sc-2', name_ja: 'P. Two' });
  const r = buildReport(input);
  assert.equal(r.system.substitutions.estimated, 1);
  const slides = buildSlides(r, { sections: { system: true }, notes: {} }, { measure: (t, size) => (t.length * size) / 72, images: { circle: () => null, cover: () => null } });
  const text = (k) => slides.find((s) => s.kind === k).els.filter((e) => e.type === 'text').map((e) => e.text).join('\n');
  assert.match(text('system'), /交代は SkillCorner の出場時間から作成/);
  assert.ok(!text('phases').includes('出場時間から作成'));
});

test('API クライアント：Basic 認証を付け、ページをたどり、誤りは状態コード付きで返す', async () => {
  const { server, base, calls } = await startMockApi({ matches: [m1] });
  try {
    const api = createClient({ SKILLCORNER_API_BASE: base, SKILLCORNER_USERNAME: USER, SKILLCORNER_PASSWORD: PASS }, { retryDelayMs: 1 });
    const list = await api.getAll('/matches/', { team: TEAM, user: true, limit: 1 });
    assert.deepEqual(list.map((x) => x.id), [1, 99999]);
    assert.equal((await api.get('/match/1/')).id, 1);
    const csv = await (await api.get('/match/1/dynamic_events/', { file_format: 'csv' }, { raw: true })).text();
    assert.ok(csv.startsWith('index,match_id'));
    await assert.rejects(api.get('/match/12345/'), (e) => e.status === 404);
    const noAuth = createClient({ SKILLCORNER_API_BASE: base }, { retryDelayMs: 1 });
    assert.equal(noAuth.hasCredentials, false);
    await assert.rejects(noAuth.get('/teams/'), (e) => e.status === 401);
    assert.ok(calls.length >= 5);
  } finally {
    server.close();
  }
});
