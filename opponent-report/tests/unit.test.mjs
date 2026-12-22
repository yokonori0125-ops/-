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

// ---- SkillCorner のチームの自動照合 ----
import { resolveTeam, nameScore, contractedTeams, cleanNameEn, teamNames, teamIdFrom } from '../src/skillcorner/resolve.mjs';

test('SkillCorner：チーム名の照合（英字名・ID から自動で決め、紛らわしいときは候補を返す）', () => {
  const cands = [{ id: 1, name: 'Kyoto Sanga FC' }, { id: 2, name: 'Kyoto Sangyo University' }, { id: 3, name: 'Ulsan HD FC' }, { id: 4, name: 'Shanghai Port FC' }, { id: 5, name: 'Shanghai Shenhua FC' }, { id: 6, name: 'Johor Darul Ta\'zim FC' }];
  assert.equal(resolveTeam({ id: 'kyoto-sanga', name_ja: '京都サンガF.C.', name_en: 'Kyoto Sanga F.C.' }, cands).team.id, 1);
  assert.equal(resolveTeam({ id: 'ulsan-hd', name_ja: '蔚山HD' }, cands).team.id, 3, 'チーム ID だけでも決まる');
  assert.equal(resolveTeam({ id: 'shanghai-port', name_ja: '上海海港', name_en: 'Shanghai Port' }, cands).team.id, 4);
  assert.equal(resolveTeam({ id: 'jdt', name_ja: 'ジョホール', name_en: 'Johor Darul Tazim' }, cands).team.id, 6, '記号・アクセントの違いは無視');
  const amb = resolveTeam({ id: 'shanghai', name_ja: '上海' }, cands);
  assert.equal(amb.status, 'ambiguous');
  assert.deepEqual(amb.candidates.slice(0, 2).map((c) => c.id).sort(), [4, 5]);
  const none = resolveTeam({ id: 't1', name_ja: '全北現代' }, cands);
  assert.equal(none.status, 'none');
  assert.deepEqual(none.candidates, []);
  assert.ok(nameScore('Kyoto Sanga', 'Kyoto Sangyo University') < 0.5);
  // 同点なら直近のシーズンに出ているチームを先に
  const tie = resolveTeam({ id: 'x', name_ja: 'x', name_en: 'Twin City' }, [{ id: 7, name: 'Twin City United', recent: false }, { id: 8, name: 'Twin City Athletic', recent: true }]);
  assert.equal(tie.candidates[0].id, 8);
  // 数字だけのチーム ID は名前として使わない（「英字名がない」と案内する）
  assert.deepEqual(teamNames({ id: '1', name_ja: '京都' }), []);
  const numeric = resolveTeam({ id: '2', name_ja: '蔚山' }, [{ id: 9, name: 'FC 2' }, ...cands]);
  assert.equal(numeric.status, 'none');
  assert.match(numeric.reason, /英字のチーム名が登録されていません/);
  assert.equal(resolveTeam({ id: '2', name_ja: '蔚山', name_en: 'Ulsan HD FC' }, cands).team.id, 3, '英字名を入れれば決まる');
});

test('SkillCorner：英字のチーム名の入力を検査して整える', () => {
  assert.equal(cleanNameEn('  Kyoto　Sanga  FC '), 'Kyoto Sanga FC');
  assert.equal(cleanNameEn('Ｕｌｓａｎ HD'), 'Ulsan HD', '全角英字は半角に');
  for (const bad of ['', '  ', '123', 'FC', '京都サンガ', 'x'.repeat(101)]) assert.throws(() => cleanNameEn(bad), Error, bad);
});

test('SkillCorner：英字のチーム名からチーム ID を作る', () => {
  assert.equal(teamIdFrom('Pohang Steelers FC'), 'pohang-steelers-fc');
  assert.equal(teamIdFrom("Johor Darul Ta'zim F.C."), 'johor-darul-tazim-fc');
  assert.equal(teamIdFrom('São Paulo'), 'sao-paulo');
});

test('取り込み：以前の書き出しにある official_url は、誤りにせず読み飛ばす', () => {
  const r = bundleToWrites({ teams: [{ id: 't', name_ja: 'T', official_url: 'https://x.jp/' }] });
  assert.deepEqual(r.errors, []);
  assert.match(r.warnings[0], /official_url は使わなくなった/);
  assert.deepEqual(r.writes[0].data, { id: 't', name_ja: 'T' });
});

test('SkillCorner：契約している大会のチームを集める（重複をまとめ、直近のシーズンに出ているかを付ける）', async () => {
  const api = {
    getAll: async (path, p) => (path === '/competition_editions/'
      ? [{ id: 1, season: { start_year: 2024, end_year: 2024 } }, { id: 2, season: { start_year: 2026, end_year: 2026 } }]
      : { 1: [{ id: 10, name: 'Old FC' }, { id: 11, name: 'Both FC' }], 2: [{ id: 11, name: 'Both FC' }, { id: 12, name: 'New FC' }] }[p.competition_edition]),
  };
  const teams = await contractedTeams(api);
  assert.deepEqual(teams.map((t) => [t.id, t.recent]).sort(), [[10, false], [11, true], [12, true]]);
});

// ---- 顔写真のフォルダ一括登録：ファイル名から所属者を決める ----
import { matchPhotos, normKey } from '../src/shared/photo-match.js';

const photoRoster = [
  { role: 'manager', person: { id: 'mgr-benavides', name_ja: 'ルーカス・ベナビデス', name_en: 'Lucas Benavides' } },
  { role: 'coach', person: { id: 'coach-ishida', name_ja: '石田 健吾', name_en: 'Kengo Ishida' } },
  { role: 'player', squad_number: 1, person: { id: 'p-takeuchi', name_ja: '竹内 翔', name_en: 'Sho Takeuchi' } },
  { role: 'player', squad_number: 7, person: { id: 'p-park', name_ja: 'パク・ジフン', name_en: 'Park Ji-hoon' } },
  { role: 'player', squad_number: 9, person: { id: 'p-silva', name_ja: 'シルバ', name_en: 'João Silva' } },
  { role: 'player', squad_number: 9, person: { id: 'p-silva2', name_ja: 'シウバ', name_en: 'Joao Silva Jr' } },
];
const byFile = (r) => Object.fromEntries(r.rows.map((x) => [x.file, [x.personId, x.by]]));

test('表記の正規化：全角半角・大文字小文字・アクセント・空白と記号', () => {
  assert.equal(normKey('João  Silva'), 'joaosilva');
  assert.equal(normKey('ＳＨＯ_Takeuchi'), 'shotakeuchi');
  assert.equal(normKey('竹内 翔'), normKey('竹内翔'));
  assert.equal(normKey('パク・ジフン'), 'パクジフン');
  assert.notEqual(normKey('バク'), normKey('ハク'), '濁点は残す');
  assert.equal(normKey('パク・ジフン'.normalize('NFD')), 'パクジフン', 'macOS のファイル名（分解された濁点）');
});

test('写真の照合：人物 ID・氏名・背番号・監督', () => {
  const r = matchPhotos([
    { name: 'p-takeuchi.JPG' },
    { name: '石田健吾.png' },
    { name: 'Ji-hoon Park.webp' },
    { name: '監督.jpg' },
    { name: 'joao silva.jpeg' },
  ], photoRoster);
  assert.deepEqual(byFile(r), {
    'p-takeuchi.JPG': ['p-takeuchi', 'id'],
    '石田健吾.png': ['coach-ishida', 'name'],
    'Ji-hoon Park.webp': ['p-park', 'name'],
    '監督.jpg': ['mgr-benavides', 'role'],
    'joao silva.jpeg': ['p-silva', 'name'],
  });
});

test('写真の照合：背番号は選手だけ、重複・不一致は決めない', () => {
  const r = matchPhotos([
    { name: '07.jpg', path: 'squad/07.jpg' },
    { name: '9.jpg' },
    { name: '07_竹内翔.jpg' },
    { name: '1 Sho Takeuchi.png' },
    { name: '99.png' },
    { name: 'unknown.png' },
  ], photoRoster);
  const m = Object.fromEntries(r.rows.map((x) => [x.file, x]));
  assert.equal(m['squad/07.jpg'].personId, 'p-park');
  assert.equal(m['squad/07.jpg'].by, 'number');
  assert.equal(m['9.jpg'].personId, null);
  assert.match(m['9.jpg'].note, /複数/);
  assert.equal(m['07_竹内翔.jpg'].personId, null, '背番号 7 と竹内（1 番）は別人');
  assert.match(m['07_竹内翔.jpg'].note, /別の人/);
  assert.equal(m['1 Sho Takeuchi.png'].personId, 'p-takeuchi');
  assert.equal(m['1 Sho Takeuchi.png'].by, 'number_name');
  assert.match(m['99.png'].note, /いません/);
  assert.match(m['unknown.png'].note, /見つかりません/);
});

test('写真の照合：画像以外・隠しファイルは対象外、同じ人の 2 枚目は登録しない', () => {
  const r = matchPhotos([
    { name: 'b/p-takeuchi.png', path: 'b/p-takeuchi.png' },
    { name: '.DS_Store' },
    { name: 'memo.txt' },
    { name: 'a/竹内翔.jpg', path: 'a/竹内翔.jpg' },
  ], photoRoster);
  assert.deepEqual(r.ignored, ['.DS_Store', 'memo.txt']);
  assert.deepEqual(r.rows.map((x) => x.file), ['a/竹内翔.jpg', 'b/p-takeuchi.png'], 'フォルダ内の相対パス順');
  assert.equal(r.rows[0].personId, 'p-takeuchi');
  assert.equal(r.rows[1].personId, null);
  assert.match(r.rows[1].note, /同じ人/);
  assert.equal(r.rows[1].index, 0, '元のファイルの位置を返す');
});
