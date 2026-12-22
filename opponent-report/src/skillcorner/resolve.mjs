// アプリのチームと SkillCorner のチームを名前で突き合わせる（SkillCorner のチーム ID の手入力をなくすため。外部と通信しない純粋な処理）。
//
// 照合のルール
// - アプリのチームの英字名（name_en）・略称・日本語名・チーム ID のうち、ラテン文字の語を使う（例 "kyoto-sanga" → kyoto, sanga）。
//   数字だけの名前（チーム ID "1" など）は使わない。英字名がなければ、画面の「英字のチーム名」に入れてもらう。
// - SkillCorner 側は、契約している大会（/competition_editions/?user=true）に出ているチームだけを候補にする。
// - FC・SC などのクラブの種別を表す語とアクセントの違いは無視し、語の一致度（0〜1）で比べる。
// - 一致度 AUTO_MIN 以上で、2 位と AUTO_MARGIN 以上の差があれば自動で決める。それ以外は候補を返し、管理者が選ぶ。

const STOP = new Set(['fc', 'f', 'c', 'sc', 'cf', 'afc', 'ac', 'club', 'football', 'futbol', 'futebol', 'the', 'de', 'and', 'kk', 'sk', 'fk']);

/** 小文字化・アクセント除去・記号除去をして語に分ける（ラテン文字と数字だけ残す） */
export function tokens(name) {
  if (!name) return [];
  return String(name)
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[._'’]/g, '')
    .split(/[^a-z0-9]+/)
    .filter((t) => t && !STOP.has(t));
}

/** 2 つの名前の近さ（0〜1）。語の集合の一致度。片方がもう片方を含むときは少し低めに見る（例 "Kyoto" と "Kyoto Sanga" は 0.85） */
export function nameScore(a, b) {
  const A = new Set(tokens(a));
  const B = new Set(tokens(b));
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  if (!inter) return 0;
  const jaccard = inter / (A.size + B.size - inter);
  const contain = inter / Math.min(A.size, B.size);
  return Math.max(jaccard, contain * 0.85);
}

/** アプリのチームの、照合に使える名前（英字の語を含むものだけ。数字だけの ID などは除く） */
export function teamNames(team) {
  const out = [team.name_en, team.short_name, team.name_ja, team.id && String(team.id).replace(/[-_]+/g, ' ')];
  return [...new Set(out.filter((n) => n && tokens(n).some((t) => /[a-z]/.test(t))))];
}

/** 画面の「英字のチーム名」の入力を検査して整える。不正なら Error */
export function cleanNameEn(value) {
  const s = String(value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();
  if (!s) throw new Error('英字のチーム名を入れてください');
  if (s.length > 100) throw new Error('英字のチーム名は 100 文字以内にしてください');
  if (!tokens(s).some((t) => /[a-z]/.test(t))) throw new Error('英字のチーム名には、FC などを除いた英字の語を入れてください（例 Kyoto Sanga FC）');
  return s;
}

/** 英字のチーム名から、チーム ID を作る（例 "Pohang Steelers FC" → "pohang-steelers-fc"） */
export function teamIdFrom(nameEn) {
  return String(nameEn).normalize('NFKD').replace(/[\u0300-\u036f'’.]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
}

export const AUTO_MIN = 0.8;
export const AUTO_MARGIN = 0.15;
const MAX_CANDIDATES = 8;

/**
 * @param {object} team  アプリのチーム（name_en, short_name, name_ja, id）
 * @param {{id:number, name:string, short_name?:string, recent?:boolean}[]} candidates  契約している大会のチーム（recent：直近のシーズンに出ている）
 * @returns {{status:'matched'|'ambiguous'|'none', team?:{id:number,name:string,score:number}, candidates:{id:number,name:string,score:number}[], reason?:string}}
 */
export function resolveTeam(team, candidates) {
  const names = teamNames(team);
  if (!names.length) return { status: 'none', candidates: [], reason: '英字のチーム名が登録されていません。画面の「英字のチーム名」に SkillCorner での表記（例 Kyoto Sanga FC）を入れると照合し直します' };
  const scored = [];
  const seen = new Set();
  for (const c of candidates) {
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    const score = Math.max(...names.flatMap((n) => [nameScore(n, c.name), c.short_name ? nameScore(n, c.short_name) : 0]));
    if (score > 0) scored.push({ id: c.id, name: c.name, score: +score.toFixed(3), recent: Boolean(c.recent) });
  }
  // 同点なら直近のシーズンに出ているチームを先に
  scored.sort((a, b) => b.score - a.score || Number(b.recent) - Number(a.recent) || a.name.localeCompare(b.name));
  const top = scored.slice(0, MAX_CANDIDATES).map(({ id, name, score }) => ({ id, name, score }));
  if (!scored.length) return { status: 'none', candidates: [], reason: `SkillCorner の契約範囲の大会に「${names[0]}」に近いチームが見つかりません。画面の「英字のチーム名」を SkillCorner での表記（例 Kyoto Sanga FC）に直すと照合し直します` };
  const [a, b] = scored;
  if (a.score >= AUTO_MIN && (!b || a.score - b.score >= AUTO_MARGIN)) return { status: 'matched', team: top[0], candidates: top };
  return { status: 'ambiguous', candidates: top, reason: `候補が絞りきれません（${top.slice(0, 3).map((c) => `${c.name} ${Math.round(c.score * 100)}%`).join('、')}）` };
}

/**
 * 契約している大会のチーム（候補）を集める。api は createClient() の戻り値
 * @returns {Promise<{id:number, name:string, recent:boolean}[]>}
 */
export async function contractedTeams(api) {
  const editions = await api.getAll('/competition_editions/', { user: true });
  const out = new Map();
  for (const e of editions) {
    const year = e.season?.end_year ?? e.season?.start_year ?? Number(String(e.season?.name || '').slice(-4)) ?? 0;
    for (const t of await api.getAll('/teams/', { competition_edition: e.id })) {
      const c = out.get(t.id) || { id: t.id, name: t.name, short_name: t.short_name, latest: 0 };
      c.latest = Math.max(c.latest, Number(year) || 0);
      out.set(t.id, c);
    }
  }
  const newest = Math.max(0, ...[...out.values()].map((c) => c.latest));
  return [...out.values()].map(({ latest, ...c }) => ({ ...c, recent: latest >= newest - 1 }));
}
