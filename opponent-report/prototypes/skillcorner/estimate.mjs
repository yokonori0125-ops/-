// トラッキングを使わない形の推定は、本番の取得処理と同じ src/skillcorner/estimate.mjs を使う（ここでは再エクスポートだけ）
//   保持時：役割の平均位置（Open Data の正解から学習）× (1 - ALPHA) ＋ イベント位置（縮尺補正）× ALPHA → classify()
//   非保持時：相手の保持時のイベントに付く defensive_structure（SkillCorner が瞬間ごとに判定した守備ブロック）の分布
// 検証の結果は README.md を参照（opendata.mjs compare で再現できる）
export * from '../../src/skillcorner/estimate.mjs';
