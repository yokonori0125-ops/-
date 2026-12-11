// フォーメーション文字列（例 "4-2-3-1"）から、各ポジション枠（slot）のコードと
// ピッチ上の座標を作る。データ登録時の slot コードはここで生成される名前を使う。
//
// 座標系（自チームが右へ攻める向き）
//   x: 0 = 自陣ゴールライン → 1 = 相手ゴールライン
//   y: 0 = 自チームの左タッチライン → 1 = 右タッチライン

const JA = {
  GK: 'GK',
  LB: '左SB', LCB: '左CB', CB: 'CB', RCB: '右CB', RB: '右SB',
  LWB: '左WB', RWB: '右WB',
  DM: 'アンカー', LDM: '左ボランチ', RDM: '右ボランチ',
  LCM: '左CM', CM: 'CM', RCM: '右CM',
  LM: '左SH', RM: '右SH',
  AM: 'トップ下', LAM: '左シャドー', RAM: '右シャドー',
  LW: '左WG', RW: '右WG', LIH: '左ハーフスペース', RIH: '右ハーフスペース',
  CF: 'CF', LCF: '左FW', RCF: '右FW',
};

export function normalizeFormation(input) {
  if (input == null) return null;
  const digits = String(input).replace(/[^0-9]/g, '');
  if (!digits) return null;
  const parts = digits.split('').map(Number);
  if (parts.some((n) => n < 1 || n > 6)) return null;
  if (parts.reduce((a, b) => a + b, 0) !== 10) return null;
  return parts.join('-');
}

function backLine(n) {
  return {
    1: ['CB'],
    2: ['LCB', 'RCB'],
    3: ['LCB', 'CB', 'RCB'],
    4: ['LB', 'LCB', 'RCB', 'RB'],
    5: ['LWB', 'LCB', 'CB', 'RCB', 'RWB'],
    6: ['LWB', 'LB', 'LCB', 'RCB', 'RB', 'RWB'],
  }[n];
}

function frontLine(n) {
  return {
    1: ['CF'],
    2: ['LCF', 'RCF'],
    3: ['LW', 'CF', 'RW'],
    4: ['LW', 'LCF', 'RCF', 'RW'],
    5: ['LW', 'LIH', 'CF', 'RIH', 'RW'],
    6: ['LW', 'LIH', 'LCF', 'RCF', 'RIH', 'RW'],
  }[n];
}

// 中盤ライン。depth: 'single' | 'deep' | 'mid' | 'high'
function midLine(n, depth, backCount) {
  const wide = backCount <= 3 ? ['LWB', 'RWB'] : ['LM', 'RM'];
  const tables = {
    single: { 1: ['CM'], 2: ['LCM', 'RCM'], 3: ['LCM', 'CM', 'RCM'], 4: [wide[0], 'LCM', 'RCM', wide[1]], 5: [wide[0], 'LCM', 'CM', 'RCM', wide[1]] },
    deep: { 1: ['DM'], 2: ['LDM', 'RDM'], 3: ['LDM', 'DM', 'RDM'], 4: [wide[0], 'LDM', 'RDM', wide[1]], 5: [wide[0], 'LDM', 'DM', 'RDM', wide[1]] },
    mid: { 1: ['CM'], 2: ['LCM', 'RCM'], 3: ['LCM', 'CM', 'RCM'], 4: [wide[0], 'LCM', 'RCM', wide[1]], 5: [wide[0], 'LCM', 'CM', 'RCM', wide[1]] },
    high: { 1: ['AM'], 2: ['LAM', 'RAM'], 3: ['LAM', 'AM', 'RAM'], 4: ['LM', 'LAM', 'RAM', 'RM'], 5: ['LW', 'LAM', 'AM', 'RAM', 'RW'] },
  };
  return tables[depth][n];
}

function spread(n) {
  if (n === 1) return [0.5];
  const span = Math.min(0.84, 0.25 * (n - 1));
  const start = 0.5 - span / 2;
  return Array.from({ length: n }, (_, i) => start + (span * i) / (n - 1));
}

/**
 * @returns {{formation:string, slots:{code:string,label:string,x:number,y:number}[]}|null}
 */
export function formationSlots(input) {
  const formation = normalizeFormation(input);
  if (!formation) return null;
  const lines = formation.split('-').map(Number);
  const L = lines.length;
  const xs = lines.map((_, i) => (L === 1 ? 0.5 : 0.2 + (0.64 * i) / (L - 1)));
  const slots = [{ code: 'GK', label: JA.GK, x: 0.05, y: 0.5 }];
  const used = new Set(['GK']);
  lines.forEach((n, i) => {
    let codes;
    if (i === 0) codes = backLine(n);
    else if (i === L - 1) codes = frontLine(n);
    else {
      const mids = L - 2;
      let depth;
      if (mids === 1) depth = 'single';
      else if (i === 1) depth = 'deep';
      else if (i === L - 2) depth = 'high';
      else depth = 'mid';
      codes = midLine(n, depth, lines[0]);
    }
    const ys = spread(n);
    codes.forEach((c, j) => {
      let code = c;
      let k = 2;
      while (used.has(code)) code = `${c}${k++}`;
      used.add(code);
      slots.push({ code, label: JA[c] || code, x: xs[i], y: ys[j] });
    });
  });
  return { formation, slots };
}

export function slotLabel(code) {
  const base = String(code || '').replace(/\d+$/, '');
  return JA[base] || code;
}
