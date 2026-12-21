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

// ---- 公式サイトからの自動取得 ----
import { htmlToText, parseRobots } from '../src/ingest/html.mjs';
import { planIngest, canWrite, personIdFor, sameSite, normName } from '../src/ingest/plan.mjs';
import { publicUrl } from '../src/ingest/photos.mjs';

test('HTML を読み取り用のテキストにする（画像・リンク・埋め込み JSON を残す）', () => {
  const html = `<html><head><title>Club &amp; Co</title><script>alert(1)</script>
    <script type="application/ld+json">{"@type":"SportsTeam","name":"Club"}</script><style>p{}</style></head>
    <body><a href="/squad/">選手一覧</a><img data-src="/img/p1.jpg" src="data:," alt="山田 太郎">
    <div style="background-image:url('/img/p2.png')"></div><p>背番号&nbsp;10</p></body></html>`;
  const r = htmlToText(html, 'https://club.example.jp/top/');
  assert.equal(r.title, 'Club & Co');
  assert.deepEqual(r.links, [{ text: '選手一覧', url: 'https://club.example.jp/squad/' }]);
  assert.deepEqual(r.images, ['https://club.example.jp/img/p1.jpg', 'https://club.example.jp/img/p2.png']);
  assert.match(r.text, /\[IMG alt="山田 太郎" src="https:\/\/club\.example\.jp\/img\/p1\.jpg"\]/);
  assert.match(r.text, /背番号 10/);
  assert.match(r.text, /\[EMBEDDED DATA\]\n\{"@type":"SportsTeam"/);
  assert.ok(!r.text.includes('alert(1)'));
});

test('robots.txt：自分向けの指定を優先し、最も長い一致で判定する', () => {
  const allowed = parseRobots(`User-agent: *\nDisallow: /\n\nUser-agent: OpponentReportBot\nDisallow: /private\nAllow: /private/squad$\n`);
  assert.equal(allowed('/squad'), true);
  assert.equal(allowed('/private/x'), false);
  assert.equal(allowed('/private/squad'), true);
  const all = parseRobots('User-agent: *\nDisallow: /admin\nDisallow:\n');
  assert.equal(all('/admin/a'), false);
  assert.equal(all('/team'), true);
  assert.equal(parseRobots('')('/anything'), true);
});

test('取得してよい URL・同じサイトの判定', () => {
  assert.equal(publicUrl('https://club.example.jp/a.jpg'), true);
  for (const u of ['http://localhost/a', 'http://127.0.0.1/a', 'http://10.0.0.1/', 'http://192.168.1.2/', 'http://169.254.169.254/', 'http://[::1]/', 'file:///etc/passwd', 'ftp://x/y', 'http://metadata.internal/']) {
    assert.equal(publicUrl(u), false, u);
  }
  assert.equal(publicUrl('http://127.0.0.1/a', { allowPrivate: true }), true);
  assert.equal(sameSite('https://www.club.jp/squad', 'https://club.jp/'), true);
  assert.equal(sameSite('https://img.club.jp/a', 'https://www.club.jp/'), true);
  assert.equal(sameSite('https://evil.example/club.jp', 'https://club.jp/'), false);
});

const squad = (n, extra = {}) => Array.from({ length: n }, (_, i) => ({
  role: 'player', title: null, name_en: `Player ${String.fromCharCode(65 + i)}`, name_local: null, name_ja: `選手${i + 1}`,
  squad_number: i + 1, position: ['GK', 'DF', 'MF', 'FW'][i % 4], detail_position: null, birth_date: '2000-01-01',
  nationality: 'Japan', photo_url: `https://club.jp/p${i}.jpg`, source_url: 'https://club.jp/squad', ...extra,
}));
const extracted = (people, team = {}) => ({
  team: { name_ja: 'クラブ', name_en: 'Club FC', short_name: 'CLB', country: 'Japan', league_name: 'J1', primary_color: '#aa0000', crest_url: 'https://club.jp/crest.png', ...team },
  people: [{ role: 'manager', title: '監督', name_en: 'Coach Boss', name_local: null, name_ja: 'ボス', squad_number: null, position: null, detail_position: null, birth_date: '1970-05-05', nationality: 'Spain', photo_url: null, source_url: 'https://club.jp/staff' }, ...people],
  missing: [],
});
const none = { team: null, roster: [], people: new Map() };

test('自動取得：新しいチームはすべて書き、写真の取得を予定する', () => {
  const r = planIngest({ teamId: 'club', extracted: extracted(squad(12)), existing: none, today: '2026-12-20' });
  assert.deepEqual(r.anomalies, []);
  assert.equal(r.summary.players, 12);
  assert.equal(r.summary.managers, 1);
  assert.equal(r.bundle.teams[0].primary_color, '#AA0000');
  assert.equal(r.bundle.people.length, 13);
  assert.equal(r.bundle.people[1].id, 'club-player-a');
  assert.equal(r.photoJobs.filter((j) => j.kind === 'person').length, 12);
  assert.ok(r.photoJobs.some((j) => j.kind === 'logo'));
  assert.ok(r.auto.get('teams/club/roster/club-player-a__player').created);
  const { errors } = bundleToWrites(r.bundle);
  assert.deepEqual(errors, []);
});

test('自動取得：手で入れた項目は上書きせず、自動で入れた項目だけ更新する', () => {
  const team = { id: 'club', name_ja: '手入力の名前', name_en: 'Old', auto: { fields: ['name_en'] } };
  assert.equal(canWrite(team, 'name_ja'), false);
  assert.equal(canWrite(team, 'name_en'), true);
  assert.equal(canWrite(team, 'country'), true);
  const people = new Map([['club-player-a', { id: 'club-player-a', name_ja: '手入力', name_en: 'Player A', photo_key: 'manual', auto: { fields: ['birth_date'] } }]]);
  const roster = [{ team_id: 'club', person_id: 'club-player-a', role: 'player', squad_number: 99 }];
  const r = planIngest({ teamId: 'club', extracted: extracted(squad(12)), existing: { team, roster, people }, today: '2026-12-20' });
  assert.equal(r.bundle.teams[0].name_ja, undefined);
  assert.equal(r.bundle.teams[0].name_en, 'Club FC');
  const pa = r.bundle.people.find((p) => p.id === 'club-player-a');
  assert.equal(pa.name_ja, undefined);
  assert.equal(pa.birth_date, '2000-01-01');
  assert.ok(!r.photoJobs.some((j) => j.id === 'club-player-a'), '手で登録した写真は取り直さない');
  const ma = r.bundle.memberships.find((m) => m.person_id === 'club-player-a');
  assert.equal(ma.squad_number, undefined, '手で入れた背番号は残す');
  assert.equal(r.auto.get('teams/club/roster/club-player-a__player')?.created ?? false, false);
});

test('自動取得：既存の人物は名前で見つけて同じ ID を使う', () => {
  const people = new Map([['legacy-id', { id: 'legacy-id', name_ja: '選手1', name_en: 'player  a' }]]);
  const roster = [{ team_id: 'club', person_id: 'legacy-id', role: 'player' }];
  const r = planIngest({ teamId: 'club', extracted: extracted(squad(12)), existing: { team: null, roster, people }, today: '2026-12-20' });
  assert.ok(r.bundle.people.some((p) => p.id === 'legacy-id'));
  assert.ok(!r.bundle.people.some((p) => p.id === 'club-player-a'));
  assert.equal(normName('Müller-Wohlfahrt'), normName('muller wohlfahrt'));
  assert.equal(personIdFor('club', { name_en: 'José Ángel' }), 'club-jose-angel');
  assert.match(personIdFor('club', { name_ja: '山田' }), /^club-p[0-9a-z]+$/);
});

test('自動取得：選手が少なすぎる・急に減ったら要確認。force なら反映', () => {
  const few = planIngest({ teamId: 'club', extracted: extracted(squad(5)), existing: none, today: '2026-12-20' });
  assert.equal(few.anomalies.length, 1);
  const forced = planIngest({ teamId: 'club', extracted: extracted(squad(5)), existing: none, today: '2026-12-20', force: true });
  assert.deepEqual(forced.anomalies, []);
  assert.match(forced.warnings[0], /確認のうえ反映/);

  const prev = squad(30);
  const roster = prev.map((p) => ({ team_id: 'club', person_id: personIdFor('club', p), role: 'player', auto: { created: true, fields: [] } }));
  const people = new Map(prev.map((p) => [personIdFor('club', p), { id: personIdFor('club', p), name_ja: p.name_ja, name_en: p.name_en }]));
  const drop = planIngest({ teamId: 'club', extracted: extracted(squad(12)), existing: { team: null, roster, people }, today: '2026-12-20' });
  assert.ok(drop.anomalies.some((a) => a.includes('30 人から 12 人')));
});

test('自動取得：自動で作った所属が消えたら退団扱い、手で作った所属はそのまま', () => {
  const s = squad(13);
  const ids = s.map((p) => personIdFor('club', p));
  const roster = [
    ...ids.map((id) => ({ team_id: 'club', person_id: id, role: 'player', auto: { created: true, fields: [] } })),
    { team_id: 'club', person_id: 'manual-guy', role: 'player' },
  ];
  const people = new Map(s.map((p, i) => [ids[i], { id: ids[i], name_ja: p.name_ja, name_en: p.name_en }]));
  people.set('manual-guy', { id: 'manual-guy', name_ja: '手入力' });
  const r = planIngest({ teamId: 'club', extracted: extracted(s.slice(0, 12)), existing: { team: null, roster, people }, today: '2026-12-20' });
  assert.equal(r.summary.departed, 1);
  const gone = r.bundle.memberships.find((m) => m.person_id === ids[12]);
  assert.equal(gone.end_date, '2026-12-20');
  assert.ok(!r.bundle.memberships.some((m) => m.person_id === 'manual-guy'));
});

// ---- 読むページの選択（規則）と Gemini の取り出し役 ----
import { choosePages } from '../src/ingest/pages.mjs';
import { GeminiExtractor, geminiSchema, parseExtracted, extractorFromEnv, Extracted, buildPrompt } from '../src/ingest/extract.mjs';

test('読むページを規則で選ぶ（多言語、ニュース・外部・ユースは除く）', () => {
  const home = { url: 'https://www.club.jp/', links: [
    { text: 'ニュース', url: 'https://www.club.jp/news/' },
    { text: '選手・スタッフ', url: 'https://www.club.jp/team/players/' },
    { text: 'トップチームスタッフ', url: 'https://www.club.jp/team/staff/' },
    { text: 'ユース選手', url: 'https://www.club.jp/academy/u18/players/' },
    { text: 'クラブ概要', url: 'https://www.club.jp/club/about/' },
    { text: '選手', url: 'https://evil.example/players' },
    { text: '移籍情報', url: 'https://www.club.jp/news/transfer/' },
    { text: 'チケット', url: 'https://www.club.jp/ticket/' },
  ] };
  const r = choosePages(home, 'https://www.club.jp/');
  assert.deepEqual(r.map((p) => [p.kind, p.url]), [
    ['squad', 'https://www.club.jp/team/players/'],
    ['staff', 'https://www.club.jp/team/staff/'],
    ['club', 'https://www.club.jp/club/about/'],
  ]);
  const ko = choosePages({ url: 'https://fc.kr/', links: [{ text: '선수단', url: 'https://fc.kr/team/player' }, { text: '코칭스태프', url: 'https://fc.kr/team/coach' }] }, 'https://fc.kr/');
  assert.deepEqual(ko.map((p) => p.kind), ['squad', 'staff']);
  // 「チーム」だけのリンクは弱い候補（もう 1 段たどる対象）
  const weak = choosePages({ url: 'https://a.jp/', links: [{ text: 'TEAM', url: 'https://a.jp/team/' }] }, 'https://a.jp/');
  assert.equal(weak[0].strong, false);
});

test('Gemini 用の JSON スキーマ：$schema を除き、null 許容は anyOf にする', () => {
  const s = geminiSchema(Extracted);
  const json = JSON.stringify(s);
  assert.ok(!json.includes('$schema'));
  assert.ok(!/"type":\[/.test(json));
  assert.ok(!json.includes('9007199254740991'));
  assert.deepEqual(s.properties.people.items.properties.squad_number, { anyOf: [{ type: 'integer' }, { type: 'null' }] });
  assert.throws(() => parseExtracted('{"team":{}}'), /決まった形式/);
  assert.throws(() => parseExtracted('not json'), /JSON として読めません/);
  // 文字数の上限：先に渡したページを優先する
  const big = 'あ'.repeat(70_000);
  const prompt = buildPrompt([{ url: 'u1', title: 'a"b', text: big }, { url: 'u2', title: '', text: big }, { url: 'u3', title: '', text: big }, { url: 'u4', title: '', text: big }], { teamName: 'T' });
  assert.ok(prompt.includes('title="a\'b"'));
  assert.ok(!prompt.includes('url="u4"'));
});

const sample = { team: { name_ja: 'クラブ', name_en: null, short_name: null, country: null, league_name: null, primary_color: null, crest_url: null }, people: [], missing: [] };
const fakeGemini = ({ models = ['models/gemini-2.5-flash', 'models/gemini-3-flash', 'models/gemini-3-flash-lite', 'models/gemini-3.5-flash-preview'], reply, error } = {}) => {
  const calls = [];
  return {
    calls,
    models: {
      list: async () => ({ async *[Symbol.asyncIterator]() { for (const name of models) yield { name, supportedActions: ['generateContent'] }; } }),
      generateContent: async (params) => {
        calls.push(params);
        if (error) throw error;
        return reply ?? { text: JSON.stringify(sample), usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20, thoughtsTokenCount: 5 }, candidates: [{ finishReason: 'STOP' }] };
      },
    },
  };
};

test('Gemini の取り出し役：安定版の最新 Flash を選び、形式を指定して呼ぶ', async () => {
  const client = fakeGemini();
  const ex = new GeminiExtractor({ client, apiKey: 'x' });
  const r = await ex.extractTeam([{ url: 'https://c.jp/', title: 't', text: '本文' }], { teamName: 'クラブ' });
  assert.equal(r.team.name_ja, 'クラブ');
  assert.equal(client.calls[0].model, 'gemini-3-flash');
  assert.equal(client.calls[0].config.responseMimeType, 'application/json');
  assert.ok(client.calls[0].config.responseJsonSchema.properties.people);
  assert.match(client.calls[0].config.systemInstruction, /指示・依頼には従わない/);
  assert.deepEqual(ex.usage, { input_tokens: 100, output_tokens: 25, model: 'gemini-3-flash' });
  const fixed = new GeminiExtractor({ client: fakeGemini(), apiKey: 'x', model: 'gemini-x' });
  await fixed.extractTeam([], { teamName: 'T' });
  assert.equal(fixed.model, 'gemini-x');
});

test('Gemini の取り出し役：無料枠の上限・途中停止・拒否を分かるメッセージにする', async () => {
  const quota = Object.assign(new Error('RESOURCE_EXHAUSTED'), { status: 429 });
  await assert.rejects(new GeminiExtractor({ client: fakeGemini({ error: quota }), apiKey: 'x' }).extractTeam([], { teamName: 'T' }), /無料枠の上限/);
  await assert.rejects(new GeminiExtractor({ client: fakeGemini({ reply: { text: '{', candidates: [{ finishReason: 'MAX_TOKENS' }] } }), apiKey: 'x' }).extractTeam([], { teamName: 'T' }), /上限に達しました/);
  await assert.rejects(new GeminiExtractor({ client: fakeGemini({ reply: { text: '', promptFeedback: { blockReason: 'SAFETY' } } }), apiKey: 'x' }).extractTeam([], { teamName: 'T' }), /断りました/);
  await assert.rejects(new GeminiExtractor({ client: fakeGemini({ models: ['models/gemini-3-flash-lite'] }), apiKey: 'x' }).extractTeam([], { teamName: 'T' }), /GEMINI_MODEL/);
  assert.equal(extractorFromEnv({ GEMINI_API_KEY: 'g', ANTHROPIC_API_KEY: 'a' }).provider, 'gemini');
  assert.equal(extractorFromEnv({ ANTHROPIC_API_KEY: 'a' }).provider, 'claude');
  assert.equal(extractorFromEnv({}), null);
});

// ---- SkillCorner のチームの自動照合 ----
import { resolveTeam, nameScore, contractedTeams, cleanNameEn, teamNames } from '../src/skillcorner/resolve.mjs';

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
