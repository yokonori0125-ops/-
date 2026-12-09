// デモデータ（架空のチーム・人物・試合）を作って data/demo.json に書き出す。
// 乱数は固定シードなので、何度実行しても同じ内容になる。
//   node scripts/gen-demo.mjs
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
let seed = 20261209;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
const weighted = (pairs) => {
  const total = pairs.reduce((a, [, w]) => a + w, 0);
  let r = rnd() * total;
  for (const [v, w] of pairs) if ((r -= w) < 0) return v;
  return pairs[pairs.length - 1][0];
};

const TEAM = 'sample-united';
const teams = [{
  id: TEAM, name_ja: 'サンプル・ユナイテッド', name_en: 'Sample United FC', short_name: 'サンプルU',
  country: '（架空）', league_name: 'サンプル・プロリーグ', primary_color: '#B3122E',
}];
const competitions = [
  { id: 'acle-2026-27', name_ja: 'AFCチャンピオンズリーグエリート 2026/27', short_name: 'ACLE', category: 'acle' },
  { id: 'sample-league-2026', name_ja: 'サンプル・プロリーグ 2026', short_name: 'リーグ', category: 'league' },
  { id: 'sample-cup-2026', name_ja: 'サンプル・カップ 2026', short_name: 'カップ', category: 'domestic_cup' },
];

const people = [];
const memberships = [];
const person = (p) => { people.push(p); return p.id; };

// 監督
const MGR = person({
  id: 'mgr-benavides', name_ja: 'ルーカス・ベナビデス', name_en: 'Lucas Benavides', birth_date: '1979-03-14', nationality: 'アルゼンチン',
  playing_position: '守備的MF（ボランチ）',
  playing_career: 'エスタディオ・ノルテ（1998–2006）→ ポルト・サンプル（2006–2011）。国内リーグ通算 287 試合出場。',
  personality: '規律と準備を重んじる理論派。試合中はテクニカルエリアで細かく指示を出し続ける。若手の抜擢に積極的で、記者会見では相手を分析した具体的な言葉を使う。判定への抗議で警告を受けることがある。',
  coaching_career: [
    { period: '2012–2015', team_name: 'エスタディオ・ノルテ U-18', role_title: '監督' },
    { period: '2015–2018', team_name: 'エスタディオ・ノルテ', role_title: 'アシスタントコーチ' },
    { period: '2018–2021', team_name: 'クラブ・アトレティコ・サンプル', role_title: 'ヘッドコーチ' },
    { period: '2021–2024.6', team_name: 'デポルティボ・リオ・サンプル', role_title: '監督' },
    { period: '2024.7–', team_name: 'サンプル・ユナイテッド', role_title: '監督' },
  ],
});
memberships.push({ team_id: TEAM, person_id: MGR, role: 'manager', title: '監督', start_date: '2024-07-01' });

const coaches = [
  ['coach-ishida', '石田 健吾', 'Kengo Ishida', '1983-08-02', '日本', 'ヘッドコーチ'],
  ['coach-moreno', 'ディエゴ・モレノ', 'Diego Moreno', '1981-11-20', 'アルゼンチン', 'アシスタントコーチ（分析担当）'],
  ['coach-kubo', '久保 達也', 'Tatsuya Kubo', '1976-05-09', '日本', 'GKコーチ'],
  ['coach-alvarez', 'マルコ・アルバレス', 'Marco Alvarez', '1985-01-30', 'スペイン', 'フィジカルコーチ'],
];
coaches.forEach(([id, ja, en, b, nat, title], i) => {
  person({ id, name_ja: ja, name_en: en, birth_date: b, nationality: nat });
  memberships.push({ team_id: TEAM, person_id: id, role: 'coach', title, start_date: '2024-07-01', sort_order: i + 1 });
});

// 選手 [id, 名前, 英字, 生年月日, 国籍, 背番号, 区分, 詳細, 役割]
const players = [
  ['p-takeuchi', '竹内 翔', 'Sho Takeuchi', '1995-04-11', '日本', 1, 'GK', 'GK', 'GK'],
  ['p-ogawa', '小川 陸', 'Riku Ogawa', '2001-09-03', '日本', 21, 'GK', 'GK', 'GK2'],
  ['p-nakano', '中野 拓真', 'Takuma Nakano', '1998-02-17', '日本', 2, 'DF', '右SB', 'RB'],
  ['p-silva', 'ヘナト・シウバ', 'Renato Silva', '1996-07-22', 'ブラジル', 4, 'DF', 'CB', 'RCB'],
  ['p-mori', '森 大輝', 'Daiki Mori', '1999-12-01', '日本', 5, 'DF', 'CB', 'LCB'],
  ['p-hayashi', '林 優斗', 'Yuto Hayashi', '1997-03-28', '日本', 3, 'DF', '左SB', 'LB'],
  ['p-kondo', '近藤 蓮', 'Ren Kondo', '2003-06-14', '日本', 22, 'DF', 'CB', 'CB3'],
  ['p-saito', '斉藤 海斗', 'Kaito Saito', '2000-10-09', '日本', 24, 'DF', '右SB', 'RB2'],
  ['p-endo', '遠藤 樹', 'Itsuki Endo', '2002-01-25', '日本', 23, 'DF', '左SB', 'LB2'],
  ['p-yamada', '山田 健太', 'Kenta Yamada', '1994-08-30', '日本', 6, 'MF', 'ボランチ', 'LDM'],
  ['p-park', 'パク・ジフン', 'Park Ji-hoon', '1997-05-19', '韓国', 8, 'MF', 'ボランチ', 'RDM'],
  ['p-fujita', '藤田 颯', 'Hayate Fujita', '2004-02-08', '日本', 16, 'MF', 'ボランチ', 'DM2'],
  ['p-matsumoto', '松本 悠真', 'Yuma Matsumoto', '1998-11-11', '日本', 14, 'MF', 'ボランチ', 'DM3'],
  ['p-ferreira', 'ルーカス・フェヘイラ', 'Lucas Ferreira', '1996-01-04', 'ブラジル', 10, 'MF', 'トップ下', 'AM'],
  ['p-inoue', '井上 陽向', 'Hinata Inoue', '2000-04-27', '日本', 7, 'MF', '右SH', 'RAM'],
  ['p-kimura', '木村 光', 'Hikaru Kimura', '1999-09-15', '日本', 11, 'MF', '左SH', 'LAM'],
  ['p-shimizu', '清水 朝陽', 'Asahi Shimizu', '2005-03-03', '日本', 17, 'MF', '左SH', 'WG2'],
  ['p-okada', '岡田 隼', 'Shun Okada', '1998-06-06', '日本', 19, 'MF', 'トップ下', 'AM2'],
  ['p-mendes', 'ガブリエル・メンデス', 'Gabriel Mendes', '1995-12-12', 'ポルトガル', 9, 'FW', 'CF', 'CF'],
  ['p-aoki', '青木 琉生', 'Ryusei Aoki', '2002-07-07', '日本', 18, 'FW', 'CF', 'CF2'],
  ['p-hara', '原 一真', 'Kazuma Hara', '2001-05-21', '日本', 27, 'FW', '右WG', 'WG3'],
  ['p-ueda', '上田 翼', 'Tsubasa Ueda', '2006-10-10', '日本', 30, 'FW', 'CF', 'CF3'],
];
const byRole = {};
players.forEach(([id, ja, en, b, nat, num, pos, det, role], i) => {
  person({ id, name_ja: ja, name_en: en, birth_date: b, nationality: nat });
  memberships.push({ team_id: TEAM, person_id: id, role: 'player', squad_number: num, position: pos, detail_position: det, start_date: '2024-01-01', sort_order: i });
  byRole[role] = id;
});

// 役割 → 各フォーメーションの枠
const MAP = {
  '4-2-3-1': { GK: 'GK', LB: 'LB', LCB: 'LCB', RCB: 'RCB', RB: 'RB', LDM: 'LDM', RDM: 'RDM', LAM: 'LAM', AM: 'AM', RAM: 'RAM', CF: 'CF' },
  '4-4-2': { GK: 'GK', LB: 'LB', LCB: 'LCB', RCB: 'RCB', RB: 'RB', LAM: 'LM', LDM: 'LCM', RDM: 'RCM', RAM: 'RM', AM: 'LCF', CF: 'RCF' },
  '3-2-5': { GK: 'GK', LB: 'LCB', LCB: 'CB', RCB: 'RCB', LDM: 'LCM', RB: 'RCM', LAM: 'LW', AM: 'LIH', CF: 'CF', RDM: 'RIH', RAM: 'RW' },
  '2-3-5': { GK: 'GK', LCB: 'LCB', RCB: 'RCB', LB: 'LCM', LDM: 'CM', RB: 'RCM', LAM: 'LW', AM: 'LIH', CF: 'CF', RDM: 'RIH', RAM: 'RW' },
  '4-4-1-1': { GK: 'GK', LB: 'LB', LCB: 'LCB', RCB: 'RCB', RB: 'RB', LAM: 'LM', LDM: 'LDM', RDM: 'RDM', RAM: 'RM', AM: 'AM', CF: 'CF' },
  // 3 バック用（AM の代わりに CB3）
  '3-4-2-1': { GK: 'GK', LCB: 'LCB', CB3: 'CB', RCB: 'RCB', LB: 'LWB', LDM: 'LDM', RDM: 'RDM', RB: 'RWB', LAM: 'LAM', RAM: 'RAM', CF: 'CF' },
  '3-2-5b': { GK: 'GK', LCB: 'LCB', CB3: 'CB', RCB: 'RCB', LDM: 'LCM', RDM: 'RCM', LB: 'LW', LAM: 'LIH', CF: 'CF', RAM: 'RIH', RB: 'RW' },
  '5-4-1': { GK: 'GK', LB: 'LWB', LCB: 'LCB', CB3: 'CB', RCB: 'RCB', RB: 'RWB', LAM: 'LM', LDM: 'LCM', RDM: 'RCM', RAM: 'RM', CF: 'CF' },
};
const BACKUP = { GK: 'GK2', RB: 'RB2', LB: 'LB2', LCB: 'CB3', RCB: 'CB3', LDM: 'DM2', RDM: 'DM3', AM: 'AM2', LAM: 'WG2', RAM: 'WG3', CF: 'CF2', CB3: 'CB3' };

function lineup(threeBack) {
  const roles = threeBack ? ['GK', 'LCB', 'CB3', 'RCB', 'LB', 'LDM', 'RDM', 'RB', 'LAM', 'RAM', 'CF'] : ['GK', 'LB', 'LCB', 'RCB', 'RB', 'LDM', 'RDM', 'LAM', 'AM', 'RAM', 'CF'];
  const xi = {};
  const used = new Set();
  for (const r of roles) {
    let id = byRole[r];
    if (r !== 'CB3' && rnd() < (r === 'GK' ? 0.06 : 0.16)) {
      const b = byRole[BACKUP[r]];
      if (b && !used.has(b)) id = b;
    }
    if (used.has(id)) id = byRole[r];
    used.add(id);
    xi[r] = id;
  }
  return xi;
}
const place = (xi, mapKey) => Object.fromEntries(Object.entries(MAP[mapKey]).filter(([r]) => xi[r]).map(([r, slot]) => [slot, xi[r]]));

const OPP = {
  acle: ['ノーザン・ドラゴンズ', 'ガルフ・スターズ', 'シルクロード・ユナイテッド', 'イースタン・タイガース', 'リバーサイドFC', 'デザート・ファルコンズ'],
  league: ['北港FC', '青葉シティ', '湾岸ユナイテッド', '桜台SC', '港南ロイヤルズ', '東都FC', '西陵アスレティック', '高原FC', '海浜ヴィクトリー', '城北レンジャーズ', '中央SC', '南洋FC'],
  cup: ['山間FC', '城北レンジャーズ', '青葉シティ', '湾岸ユナイテッド'],
};

// 日程（2026-06〜2026-12）
const schedule = [
  ['2026-06-13', 'league', '第17節'], ['2026-06-20', 'league', '第18節'], ['2026-06-27', 'league', '第19節'],
  ['2026-07-04', 'league', '第20節'], ['2026-07-11', 'league', '第21節'], ['2026-07-15', 'cup', '3回戦'],
  ['2026-07-19', 'league', '第22節'], ['2026-08-01', 'league', '第23節'], ['2026-08-08', 'league', '第24節'],
  ['2026-08-15', 'league', '第25節'], ['2026-08-19', 'cup', '準々決勝'], ['2026-08-22', 'league', '第26節'],
  ['2026-08-29', 'league', '第27節'], ['2026-09-12', 'league', '第28節'], ['2026-09-16', 'acle', 'リーグステージ MD1'],
  ['2026-09-20', 'league', '第29節'], ['2026-09-27', 'league', '第30節'], ['2026-09-30', 'acle', 'リーグステージ MD2'],
  ['2026-10-04', 'league', '第31節'], ['2026-10-14', 'cup', '準決勝'], ['2026-10-18', 'league', '第32節'],
  ['2026-10-21', 'acle', 'リーグステージ MD3'], ['2026-10-25', 'league', '第33節'], ['2026-11-01', 'league', '第34節'],
  ['2026-11-04', 'acle', 'リーグステージ MD4'], ['2026-11-08', 'league', '第35節'], ['2026-11-14', 'cup', '決勝'],
  ['2026-11-25', 'acle', 'リーグステージ MD5'], ['2026-11-29', 'league', '第36節'], ['2026-12-02', 'acle', 'リーグステージ MD6'],
  ['2026-12-06', 'league', '第37節'], ['2026-12-12', 'league', '第38節'],
];
const compId = { acle: 'acle-2026-27', league: 'sample-league-2026', cup: 'sample-cup-2026' };
const SUBS = [
  [['CF', 'CF2'], 9], [['LAM', 'WG2'], 8], [['RDM', 'DM2'], 6], [['RAM', 'WG3'], 5], [['AM', 'AM2'], 5],
  [['RB', 'RB2'], 3], [['LB', 'LB2'], 2], [['CF', 'CF3'], 2], [['LDM', 'DM3'], 2],
];

const matches = schedule.map(([date, kind, round], i) => {
  const played = date <= '2026-12-08';
  const threeBack = rnd() < 0.12;
  const baseF = threeBack ? '3-4-2-1' : weighted([['4-2-3-1', 75], ['4-4-2', 25]]);
  const ipF = threeBack ? '3-2-5' : weighted([['3-2-5', 72], ['2-3-5', 28]]);
  const oopF = threeBack ? '5-4-1' : weighted([['4-4-2', 70], ['4-4-1-1', 30]]);
  const xi = lineup(threeBack);
  const m = {
    id: `su-2026-${String(i + 1).padStart(2, '0')}`,
    team_id: TEAM,
    competition_id: compId[kind],
    season: kind === 'acle' ? '2026-27' : '2026',
    round_label: round,
    match_date: date,
    venue: i % 2 ? 'A' : 'H',
    opponent_name: pick(OPP[kind]),
    manager_id: MGR,
  };
  if (played) {
    m.goals_for = weighted([[0, 18], [1, 32], [2, 28], [3, 15], [4, 7]]);
    m.goals_against = weighted([[0, 32], [1, 38], [2, 20], [3, 10]]);
    if (kind === 'cup' && m.goals_for === m.goals_against) {
      m.decided_in = 'penalties';
      m.pk_for = 4;
      m.pk_against = rnd() < 0.5 ? 3 : 5;
    }
    m.shapes = {
      base: { formation: baseF, positions: place(xi, baseF) },
      in_possession: { formation: ipF, positions: place(xi, threeBack ? '3-2-5b' : ipF) },
      out_of_possession: { formation: oopF, positions: place(xi, oopF) },
    };
    const n = weighted([[3, 25], [4, 35], [5, 40]]);
    const subs = [];
    const outUsed = new Set();
    let minute = 50 + Math.floor(rnd() * 18);
    for (let k = 0; k < n && k < 12; k++) {
      const [out, inn] = weighted(SUBS);
      const outId = xi[out];
      const inId = byRole[inn];
      if (!outId || outUsed.has(outId) || Object.values(xi).includes(inId)) continue;
      outUsed.add(outId);
      subs.push({ minute, out: outId, in: inId });
      minute = Math.min(90, minute + Math.floor(rnd() * 12) + (k % 2 ? 0 : 3));
    }
    m.substitutions = subs;
  }
  return m;
});

const manager_season_records = [
  { person_id: MGR, team_id: TEAM, season: '2024', competition_name: 'サンプル・プロリーグ', final_rank: 7, league_size: 20, played: 19, won: 9, drawn: 4, lost: 6, goals_for: 28, goals_against: 22, points: 31, note: '第20節から指揮（途中就任）' },
  { person_id: MGR, team_id: TEAM, season: '2025', competition_name: 'サンプル・プロリーグ', final_rank: 2, league_size: 20, played: 38, won: 22, drawn: 9, lost: 7, goals_for: 64, goals_against: 33, points: 75, note: 'ACLE 2026/27 出場権獲得' },
  { person_id: MGR, team_id: TEAM, season: '2026', competition_name: 'サンプル・プロリーグ', final_rank: 3, league_size: 20, played: 37, won: 20, drawn: 9, lost: 8, goals_for: 61, goals_against: 37, points: 69, note: '第37節終了時点' },
];

const team_notes = [
  { team_id: TEAM, key: 'system_summary', body: '基本は 4-2-3-1。保持時は左SBが最終ラインに残り、右SBが内側に入って 3-2-5 を作る。非保持はトップ下が CF と並ぶ 4-4-2 のミドルブロック。' },
  { team_id: TEAM, key: 'in_possession', body: '3 バック化した後方から、右のハーフスペースへ入るボランチへの縦パスが起点。両 WG は大外で幅を取り、CF は最終ラインを押し下げる。' },
  { team_id: TEAM, key: 'out_of_possession', body: '4-4-2 で中央を締め、CB へのパスをスイッチに 2 トップが外へ誘導。リード時は 4-4-1-1 に下げてブロックを低くする。' },
];

const bundle = { version: 1, note: 'デモ用の架空データです。実在のチーム・人物とは関係ありません。', teams, competitions, people, memberships, matches, manager_season_records, team_notes };
const out = resolve(root, 'data/demo.json');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(bundle, null, 2) + '\n');
console.log(`wrote ${out}: ${people.length} people, ${matches.length} matches`);
