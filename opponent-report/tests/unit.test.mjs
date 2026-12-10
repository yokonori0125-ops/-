// 集計・取り込み・フォーメーションの単体テスト（node --test）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeFormation, formationSlots } from '../src/shared/formations.js';
import { bundleToWrites, compositeId } from '../src/shared/import.js';
import { buildReport, ageAt, matchResult } from '../src/shared/report.js';
import { wrapText, fitSize } from '../src/client/text.js';

const demo = JSON.parse(readFileSync(new URL('../data/demo.json', import.meta.url)));

test('フォーメーション表記の正規化', () => {
  assert.equal(normalizeFormation('4231'), '4-2-3-1');
  assert.equal(normalizeFormation('4–4–2'), '4-4-2');
  assert.equal(normalizeFormation('4-4-3'), null); // 合計 11
  assert.equal(normalizeFormation(''), null);
});

test('どのフォーメーションでも 11 枠・コードが重複しない', () => {
  for (const f of ['4-2-3-1', '4-4-2', '4-3-3', '3-4-2-1', '3-5-2', '5-4-1', '3-2-5', '2-3-5', '4-1-2-1-2', '4-4-1-1', '4-1-4-1', '5-3-2']) {
    const { slots } = formationSlots(f);
    assert.equal(slots.length, 11, f);
    assert.equal(new Set(slots.map((s) => s.code)).size, 11, f);
    for (const s of slots) assert.ok(s.x >= 0 && s.x <= 1 && s.y >= 0 && s.y <= 1, `${f} ${s.code}`);
  }
  assert.deepEqual(formationSlots('4-2-3-1').slots.map((s) => s.code), ['GK', 'LB', 'LCB', 'RCB', 'RB', 'LDM', 'RDM', 'LAM', 'AM', 'RAM', 'CF']);
});

test('年齢は誕生日の前日まで繰り上がらない', () => {
  assert.equal(ageAt('1979-03-14', '2026-03-13'), 46);
  assert.equal(ageAt('1979-03-14', '2026-03-14'), 47);
});

test('結果の表記（PK・延長）', () => {
  assert.deepEqual(matchResult({ goals_for: 1, goals_against: 1, decided_in: 'penalties', pk_for: 4, pk_against: 3 }), { code: 'D', label: 'PK勝', score: '1-1 (PK 4-3)' });
  assert.equal(matchResult({ goals_for: 2, goals_against: 1, decided_in: 'extra_time' }).score, '2-1 (延長)');
  assert.equal(matchResult({ goals_for: 0, goals_against: 2 }).label, '負');
});

test('デモデータは誤りなく取り込める', () => {
  const r = bundleToWrites(demo);
  assert.deepEqual(r.errors, []);
  assert.equal(r.counts.matches, demo.matches.length);
  const m = r.writes.find((w) => w.path === 'teams/sample-united/matches/su-2026-01');
  assert.ok(m.fields.includes('shapes') && m.data.shapes.base.formation);
  assert.ok(r.writes.some((w) => w.path === 'teams/sample-united/roster/mgr-benavides__manager'));
  const note = r.writes.find((w) => w.fields.includes('notes.system_summary'));
  assert.equal(note.path, 'teams/sample-united');
});

test('取り込み：未知の列・存在しない枠・日付形式を拒否する', () => {
  const r = bundleToWrites({
    teams: [{ id: 't', name_ja: 'T', evil: 'x' }, { id: 'a/b', name_ja: 'パス' }],
    matches: [{ id: 'm', team_id: 't', competition_id: 'c', match_date: '2026/1/1', opponent_name: 'O', shapes: { base: { formation: '4-4-2', positions: { AM: 'p' } } } }],
  });
  assert.ok(r.errors.some((e) => e.includes('未知の項目 evil')));
  assert.ok(r.errors.some((e) => e.includes('枠 AM はありません')));
  assert.ok(r.errors.some((e) => e.includes('YYYY-MM-DD')));
  assert.ok(r.errors.some((e) => e.includes('英数字')), 'ID に / を含められない');
});

test('部分更新：書いた項目だけを更新対象にする。複合キーに / を含めない', () => {
  const r = bundleToWrites({ people: [{ id: 'p1', name_ja: 'P', personality: '冷静' }] });
  assert.deepEqual(r.writes[0].fields.sort(), ['id', 'name_ja', 'personality']);
  assert.ok(!compositeId('p1', '2026', 'A/B リーグ').includes('/'));
});

function rowsFromBundle(b) {
  const comp = new Map(b.competitions.map((c) => [c.id, c]));
  const matches = b.matches.map(({ shapes, substitutions, ...m }) => ({
    goals_for: null, goals_against: null, decided_in: 'regular', ...m,
    competition_category: comp.get(m.competition_id).category, competition_name: comp.get(m.competition_id).name_ja, competition_short: comp.get(m.competition_id).short_name,
  }));
  const shapes = [];
  const positions = [];
  const substitutions = [];
  for (const m of b.matches) {
    for (const [phase, s] of Object.entries(m.shapes || {})) {
      shapes.push({ match_id: m.id, phase, formation: s.formation });
      for (const [slot, person_id] of Object.entries(s.positions)) positions.push({ match_id: m.id, phase, slot, person_id });
    }
    (m.substitutions || []).forEach((s, i) => substitutions.push({ match_id: m.id, seq: i + 1, minute: s.minute, player_out_id: s.out, player_in_id: s.in }));
  }
  const careers = b.people.flatMap((p) => (p.coaching_career || []).map((c, i) => ({ person_id: p.id, seq: i + 1, ...c })));
  return {
    team: b.teams[0], matches, shapes, positions, substitutions,
    memberships: b.memberships.map((m) => ({ sort_order: 0, ...m })), people: b.people,
    seasonRecords: b.manager_season_records, careers, notes: b.team_notes,
  };
}

test('レポート集計（デモデータ）', () => {
  const r = buildReport({ ...rowsFromBundle(demo), asOf: '2026-12-09', window: 10 });
  // 直近 5 試合：基準日以前・新しい順・ACLE は ACLE だけ
  assert.equal(r.recent.all.matches.length, 5);
  assert.ok(r.recent.all.matches.every((m) => m.date <= '2026-12-09'));
  const dates = r.recent.all.matches.map((m) => m.date);
  assert.deepEqual(dates, [...dates].sort().reverse());
  assert.ok(r.recent.acle.matches.every((m) => m.competition_category === 'acle'));
  const s = r.recent.acle.summary;
  assert.equal(s.won + s.drawn + s.lost, s.played);
  // 監督
  assert.equal(r.manager.name, 'ルーカス・ベナビデス');
  assert.equal(r.manager.age, 47);
  assert.equal(r.manager.totals.played, 19 + 38 + 37);
  assert.equal(r.manager.careers.length, 5);
  // システム
  assert.equal(r.system.window.used, 10);
  assert.equal(r.system.base.slots.length, 11);
  assert.ok(r.system.base.count <= 10 && r.system.base.count >= r.system.base.dist[1]?.count);
  assert.ok(r.system.substitutions.pairs[0].count >= r.system.substitutions.pairs.at(-1).count);
  assert.equal(r.notes.system_summary.length > 0, true);
  // 基準日をずらすと、その日より後の試合は入らない
  const early = buildReport({ ...rowsFromBundle(demo), asOf: '2026-10-01', window: 5 });
  assert.ok(early.recent.all.matches.every((m) => m.date <= '2026-10-01'));
  assert.equal(early.system.window.to <= '2026-10-01', true);
});

test('折り返しと文字サイズの調整', () => {
  const measure = (t, size) => (t.length * size) / 72; // 1 文字 = 1em
  assert.deepEqual(wrapText('あいうえお', (3 * 10) / 72, measure, 10), ['あいう', 'えお']);
  assert.deepEqual(wrapText('あいう。', (3 * 10) / 72, measure, 10), ['あいう。']); // 行頭禁則
  assert.ok(fitSize('あいうえおかきくけこ', 1, 0.2, measure, { max: 14, min: 6, maxLines: 1 }) <= 7.2);
});
