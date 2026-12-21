# 試作：SkillCorner データからの形の推定（一時的な置き場所）

SkillCorner の API から、対戦相手の直近の試合（結果・先発と役割・交代・監督・データの品質）と、
**保持時／非保持時の形**を取り出す試作です。

**本番への組み込み（2026-12-20）**：ここで決めた方法（`estimate.mjs`）は `src/skillcorner/estimate.mjs` に移し、
アプリの取得処理（`scripts/ingest-skillcorner.mjs`、GitHub Actions）が使っています。この試作の `estimate.mjs`・`api.mjs` は
本番のコードを読み込むだけなので、`node opendata.mjs compare` は本番と同じ計算で下の表を再現します。
本番で使う役割の平均位置（`data/skillcorner-role-prior.json`）は `node opendata.mjs prior` で作り直せます。
推定は分析担当の確認前の参考値として資料に出します（「限界」を参照）。

| ファイル | 内容 |
| --- | --- |
| `poc.mjs` | API の PoC（大会一覧、試合、形の推定）。応答は `.cache/api/` に保存 |
| `api.mjs` | API の最小クライアント（認証は環境の Network secret に任せる） |
| `estimate.mjs` | トラッキングを使わない形の推定（今の契約で使う方法。本体は `src/skillcorner/estimate.mjs`） |
| `shapes.mjs` | トラッキングによる形の推定（`shapes.py` の Node.js 版。結果は完全に一致） |
| `opendata.mjs` | SkillCorner Open Data での正解づくりと、方法の比較 |
| `shapes.py` | 最初の試作（参照用） |

取得したデータは `.cache/` に置き、リポジトリには入れません。

## 使い方

Node.js 22.21 以上（24 系なら 24.0 以上）。`NODE_USE_ENV_PROXY` はこれより前の版では効きません。

API の認証は、実行する場所で分かれます。

- クラウド環境：Network secret（`skillcorner.com`、Basic 認証）がプロキシで付きます。
  Node.js の `fetch` にプロキシを使わせるため、`NODE_USE_ENV_PROXY=1` が必要です（付けないと 401 になります）。
- 手元のコンピューター：環境変数 `SKILLCORNER_USERNAME`・`SKILLCORNER_PASSWORD` を設定すると、`api.mjs` が Basic 認証を付けます。
  値はシェルの環境変数だけに置き、ファイルには書かないでください。

`opendata.mjs` は GitHub（`raw.githubusercontent.com`・`media.githubusercontent.com`）から Open Data を取得します。
`truth` はトラッキング 20 試合分（1 試合約 90 MB）を保存せずに流して集計します。

```bash
export NODE_USE_ENV_PROXY=1
node opendata.mjs truth          # 初回だけ：Open Data 20 試合の正解を作る（役割の平均位置の学習に使う）
node poc.mjs editions            # 契約で使える大会
node poc.mjs teams Jeonbuk       # チーム ID を探す
node poc.mjs matches 2158 10     # 直近 10 試合の結果、先発、交代、監督、品質
node poc.mjs estimate 2158 10    # 保持時・非保持時の形
node opendata.mjs compare        # 方法の比較（下の表を再現）
node opendata.mjs prior          # 本番用の役割の平均位置（../../data/skillcorner-role-prior.json）を作り直す
```

## 契約で使えるデータ（2026-12-20 時点）

- 大会は 27 件。ACLE（API では「AFC - Champions League」）、ACL2、J1、K リーグ 1、中国スーパーリーグ、A リーグなど。
  西アジアのリーグ（サウジ、カタール、UAE、イランなど）は含まれない。
- `component_permission_for` ごとの件数は、physical・gi_in_possession・gi_out_of_possession が 27、**tracking が 0**。
  `/match/{id}/tracking/` は 403 になるため、`shapes.mjs`（`poc.mjs tracking`）の方法は今は使えない。
- 局面（phases_of_play）、イベント（dynamic_events）、physical は取得できる。
- 試合情報の監督（`home_team_coach`・`away_team_coach`）は値が入っていない。ACLE の節は「Round 0」。

## 方法（`estimate.mjs`）

**保持時**：先発 10 人（GK を除く）の位置を次の 2 つの加重平均で求め、`shapes.py` と同じ型の当てはめ
（ライン内の前後方向のばらつき＋ライン数 × 4.0 が最小の型）を行う。

- イベント位置（重み 0.8）：保持局面（build_up・create・finish）の `player_possession`・`passing_option`・`off_ball_run` の
  `x_start`・`y_start` を選手ごとに平均し、チームの重心からの相対にする。座標は各選手のチームが +x に攻める向きにそろっている。
  イベントはボールの近くで記録されるため前後に広がりやすいので、前後方向の広がりを役割の平均位置にそろえる。
- 役割の平均位置（重み 0.2）：SkillCorner の役割（LB、RDM など）ごとの、Open Data の正解での平均位置。
  学習データに少ない役割（CM、LF、RF など）は近い役割で代用する。

**非保持時**：相手の保持時のイベントに付く `defensive_structure`（SkillCorner が瞬間ごとに判定した、守備側の組織だった
守備ブロック。例：`442`）を、ブロック局面（high・medium・low_block）で `organised_defense` が True のものに限り、
同じ瞬間は 1 回だけ数えて分布にする。1 つの型に絞らず「4-4-2 21%、5-4-1 17%…」のように示す。

## 検証（Open Data 20 試合、40 チーム、1 試合を除く交差検証）

正解は `shapes.mjs`（トラッキング）による推定。基準は「いつも最頻の型と答える」。

保持時

| 方法 | 型の一致 | 最終ライン人数の一致 | ライン分けの一致度 |
| --- | --- | --- | --- |
| 最頻の型（2-4-4） | 24/40（60%） | 29 | — |
| イベント位置だけ | 24/40（60%） | 37 | 0.92 |
| 役割の平均位置だけ | 24/40（60%） | 33 | 0.93 |
| 役割 0.4 ＋ イベント 0.6 | 25/40（63%） | 35 | 0.94 |
| 役割 0.3 ＋ イベント 0.7 | 28/40（70%） | 37 | 0.95 |
| **役割 0.2 ＋ イベント 0.8（採用）** | **29/40（73%）** | **37** | **0.95** |
| 役割 0.1 ＋ イベント 0.9 | 28/40（70%） | 38 | 0.94 |

非保持時

| 方法 | 型の一致 | 最終ライン人数の一致 | ライン分けの一致度 |
| --- | --- | --- | --- |
| 最頻の型（4-2-3-1） | 19/40（48%） | 37 | — |
| イベント位置だけ（守備でボールに関わった場面） | 9/40（23%） | 19 | 0.82 |
| 役割の平均位置だけ | 17/40（43%） | 34 | 0.89 |
| `defensive_structure` の最頻値（採用） | 2/40（5%） | 35 | — |

- 非保持時のイベント位置は、守備の記録がボールの近くでしか取れないため、基準より悪い。
- `defensive_structure` と正解は、型の名前がほとんど一致しないが、最終ラインの人数は 35/40 で一致する。
  正解は「時間で平均した位置を 4 本までのラインの型に当てはめたもの」、`defensive_structure` は「瞬間ごとのライン構成」で、
  定義が違う（トップ下が前に出た瞬間は 4-2-3-1 が 4-4-2 になる）。3 バックのチームは `defensive_structure` では 5 バックになり、
  守備の実態に近い。

## 確認済みの結果（Jeonbuk Motors、2026-10-24〜12-06 の 10 試合）

| 局面 | 結果 |
| --- | --- |
| 保持時 | 2-4-4 が 7 試合、2-5-3 が 2 試合、3-4-2-1 が 1 試合 |
| 非保持時（4,347 瞬間） | 4-4-2 21%、5-4-1 17%、4-2-4 13%、4-5-1 8%、4-2-3-1 7%、4-1-4-1 7%。最終ラインは 4 人 67%、5 人 30% |

## 限界

- 正解はトラッキングによる推定で、分析担当の判断ではない。運用の前に、10 試合程度を分析担当の判断と突き合わせる。
- 役割の平均位置は A リーグで学習している。K リーグや J1 で同じように当てはまるかは確かめていない。
- 重み 0.8 は、評価に使ったのと同じ 20 試合で選んでいるため、73% はやや甘めに出ている可能性がある。
- 保持時の型の一致は、基準（最頻の型）と比べて 29/40 対 24/40。食い違った 9 件の内訳は「採用した方法だけ正解」7 件、
  「基準だけ正解」2 件で、正確な McNemar 検定の p 値は 0.18。40 件では、型の一致で基準より良いとまでは言えない。
  差がはっきりしているのは最終ラインの人数で、37 対 29（食い違い 8 件はすべて採用した方法だけ正解、p 値 0.008）。
- 非保持時の `defensive_structure` は、最終ラインの人数の一致でも基準（35 対 37）を上回らない。
  正解と定義が違うため、この表は「正解に近いか」ではなく「何を表しているか」を確かめる材料として扱う。
