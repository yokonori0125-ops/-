// 公式サイトのリンクから、読むページ（選手一覧・スタッフ・クラブ概要）を規則で選ぶ（外部と通信しない）。
// 生成 AI を使わないので、無料枠の回数を消費しない。多言語の語を見て点数を付け、上位を選ぶ。
import { sameSite } from './plan.mjs';

const SQUAD = /選手|プレー?ヤー|プレイヤー|squad|players?\b|first[-_ ]?team|roster|kader|spieler|joueurs|jugadores|plantel|elenco|kadro|선수|球员|球員|陣容|阵容|นักเตะ|นักฟุตบอล|اللاعبين|لاعبين|cầu thủ/i;
const TEAM = /チーム|\bteam\b|\/team\b|팀|球队|球隊|ทีม|الفريق/i;
const STAFF = /スタッフ|監督|コーチ|staff|coach|management|technical|trainer|entra[iî]neur|cuerpo t[eé]cnico|코칭|감독|教练|教練|ผู้ฝึกสอน|الجهاز الفني|ban huấn luyện/i;
const CLUB = /クラブ概要|クラブ情報|クラブについて|クラブプロフィール|about|club[-_ ]?(info|profile)|history|구단|俱乐部|俱樂部|เกี่ยวกับ|عن النادي/i;
const NEGATIVE = /news|ニュース|ticket|チケット|shop|ショップ|store|goods|グッズ|youth|academy|ユース|アカデミー|ジュニア|women|ladies|レディース|女子|\bu-?1\d|\bu-?2\d|school|スクール|sponsor|スポンサー|partner|recruit|採用|privacy|faq|contact|お問い合わせ|login|member|会員|fanclub|ファンクラブ|schedule|日程|fixture|result|結果|video|動画|movie|gallery|photo|写真|blog|column|コラム|press|media|interview|インタビュー|transfer|移籍|加入|retire|退団|history-of|archive|\.(pdf|jpe?g|png|gif|zip)(\?|$)|^mailto:|^tel:/i;

const clean = (u) => { try { const x = new URL(u); x.hash = ''; return x.href; } catch { return null; } };

/** リンク 1 件の点数（種類ごと） */
export function scoreLink({ text = '', url }) {
  const hay = `${text} ${decodeURIComponent(new URL(url).pathname).replace(/[-_/]+/g, ' ')}`;
  const neg = NEGATIVE.test(hay) || NEGATIVE.test(url) ? 6 : 0;
  // 深い階層（個別の記事・選手個人のページ）は少し下げる
  const depth = new URL(url).pathname.split('/').filter(Boolean).length;
  const deep = Math.max(0, depth - 2);
  const s = (re, w) => (re.test(text) ? w : 0) + (re.test(new URL(url).pathname) ? w - 1 : 0);
  return {
    squad: s(SQUAD, 4) + s(TEAM, 2) - neg - deep,
    staff: s(STAFF, 4) - neg - deep,
    club: s(CLUB, 3) - neg - deep,
  };
}

/**
 * ページのリンクから読むページを選ぶ。
 * @param {{url:string, links:{text:string,url:string}[]}} page  取得済みのページ
 * @param {string} officialUrl  登録した公式サイトの URL（このドメインのページだけを選ぶ）
 * @param {{exclude?:Set<string>, max?:number}} [o]
 * @returns {{url:string, kind:'squad'|'staff'|'club', score:number, strong:boolean}[]}
 */
export function choosePages(page, officialUrl, { exclude = new Set(), max = 4 } = {}) {
  const seen = new Set([clean(page.url), clean(officialUrl), ...[...exclude].map(clean)]);
  const scored = [];
  for (const l of page.links || []) {
    const url = clean(l.url);
    if (!url || seen.has(url) || !/^https?:/.test(url) || !sameSite(url, officialUrl)) continue;
    seen.add(url);
    const sc = scoreLink({ text: l.text, url });
    const [kind, score] = Object.entries(sc).sort((a, b) => b[1] - a[1])[0];
    if (score >= 2) scored.push({ url, kind, score, strong: kind !== 'squad' || SQUAD.test(`${l.text} ${url}`), len: url.length });
  }
  const best = (kind, n) => scored.filter((c) => c.kind === kind).sort((a, b) => b.score - a.score || a.len - b.len).slice(0, n);
  return [...best('squad', 2), ...best('staff', 1), ...best('club', 1)].slice(0, max).map(({ len, ...c }) => c);
}
