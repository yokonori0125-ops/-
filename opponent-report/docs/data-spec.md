# データ基盤の項目一覧

手書きの出力仕様（①〜③）を出力するために、データ基盤（Google Cloud Firestore）に持つデータを書き出したものです。
取り込み時の検証と保存先の正本は [`src/shared/import.js`](../src/shared/import.js)、集計の実装は [`src/shared/report.js`](../src/shared/report.js)、アクセス権は [`firestore.rules`](../firestore.rules) です。

以下の「表」は、データ投入用 JSON の配列名（`teams`、`matches` など）と、その項目です。Firestore での保存先は「2-0 保存先」のとおりです。

## 1. 出力項目と必要なデータの対応

| 出力項目 | 必要なデータ | 表.項目 | 入力 or 算出 |
| --- | --- | --- | --- |
| ① 1.1 直近5試合（ACLE のみ） | 試合日、大会、節・ラウンド、H/A、対戦相手、得点・失点、PK 戦・延長の有無、基本フォーメーション | `matches.*`、`competitions.category = 'acle'`、`match_shapes(phase='base')` | 入力（試合ごと） |
| ① 1.2 直近5試合（ACLE＋リーグ戦・国内カップ戦） | 同上（全大会） | 同上（`category` で絞らない） | 入力 |
| ①（両方）勝敗・合計 | 勝・分・敗、得点・失点の合計 | — | 算出 |
| ② 2-1 顔写真 | 監督の顔写真 | `people.photo_key` → `photos/{key}` | 入力（画像） |
| ② 2-2 氏名・生年月日・年齢・国籍 | 氏名（日本語・英字）、生年月日、国籍 | `people.name_ja / name_en / birth_date / nationality` | 入力。年齢は基準日から算出 |
| ② 2-3 基本フォーメーション | 在任中の各試合の基本フォーメーション | `match_shapes(phase='base')`、`matches.manager_id` | 算出（在任中で最多） |
| ② 2-4 現役時代のポジション・性格 | 現役時代のポジション、主な所属、性格・人物像 | `people.playing_position / playing_career / personality` | 入力（文章）。出力画面で編集可 |
| ② 2-5 現チームでの通算成績 | 就任日、シーズンごとの最終リーグ順位・試合・勝・分・敗・得失点・勝点・備考 | `memberships(role='manager').start_date`、`manager_season_records.*` | 入力。通算・勝率は算出 |
| ② 2-6 指導者キャリア | 期間、チーム、肩書（役割） | `people.coaching_career` | 入力 |
| ③ 3-1 サマリー：最多フォーメーションとシステム | 試合ごとの基本・保持時・非保持時の形 | `match_shapes(phase=base / in_possession / out_of_possession)` | 算出（直近 N 試合で最多） |
| ③ 3-1 サマリー：最多の交代の組み合わせ | 試合ごとの交代（分、OUT 選手、IN 選手） | `substitutions.*` | 算出（OUT→IN の組の回数・平均時間、ポジション別） |
| ③ 3-1 サマリー：概要文 | 分析担当のまとめ | `team_notes(key='system_summary')` | 入力（文章）。出力画面で編集可 |
| ③ 3-2 保持時のフォーメーション | 保持時の形と、各枠に入った選手 | `match_shapes(phase='in_possession')`、`match_positions(phase='in_possession')` | 算出（最多の形、枠ごとの最多起用選手） |
| ③ 3-3 非保持時のフォーメーション | 非保持時の形と、各枠に入った選手 | `match_shapes(phase='out_of_possession')`、`match_positions(phase='out_of_possession')` | 算出 |
| ③ 3-2・3-3 メモ | 分析担当の所見 | `team_notes(key='in_possession' / 'out_of_possession')` | 入力（文章） |
| 図の選手名・背番号・写真 | 選手の氏名、背番号、ポジション、顔写真 | `people.*`、`memberships(role='player')`、`photos` | 入力 |
| 表紙・配色 | チーム名、英字名、リーグ名、チームカラー、ロゴ | `teams.*`、`teams.logo_key` → `photos/{key}` | 入力 |
| 付録（任意） | コーチ・スタッフ（肩書）、全選手 | `memberships(role='coach' / 'staff' / 'player')`、`people.*`、`photos` | 入力 |

## 2. 表と項目

必須は ◎。日付はすべて `YYYY-MM-DD`（現地日付）。

### 2-0 保存先（Firestore）

| 表（JSON の配列名） | Firestore の文書 | 備考 |
| --- | --- | --- |
| teams | `teams/{team_id}` | `notes.<key>` に分析担当の文章（team_notes） |
| competitions | `competitions/{id}` | — |
| people | `people/{id}` | `coaching_career` を配列で埋め込み |
| memberships | `teams/{team_id}/roster/{person_id}__{role}` | 同じ人が選手と監督を兼ねる場合も区別できる |
| matches | `teams/{team_id}/matches/{id}` | `shapes`（局面ごとの形と配置）、`substitutions` を埋め込み |
| manager_season_records | `teams/{team_id}/seasonRecords/{person_id}__{season}__{competition_name}` | キーは URL エンコード |
| team_notes | `teams/{team_id}` の `notes.<key>` | — |
| （画像） | `photos/{key}` | `{ mime, data（base64）, subject, updated_at }` |
| （利用者） | `members/{メールアドレス（小文字）}` | `{ role: 'admin' / 'viewer', addedAt, addedBy }` |
| （SkillCorner のチーム一覧） | `skillcornerCatalog/teams` | 契約範囲の大会のチーム `{ teams: [{ id, name, recent }], updated_at }`。チームの登録で候補に出す。処理係が 7 日ごとに書く |
| （SkillCorner からの取得の依頼） | `shapeRequests/{team_id}` | 下記「取得依頼」。SkillCorner のチームを自動で決められなければ `review`（要確認）とし、`candidates`（候補 `{ id, name, score }` の配列）を付ける |

- 自動取得で作った人物の ID は `sc-<SkillCorner の選手 ID>`。日本語名などを直すときは、書き出した JSON の ID をそのまま使います（別の ID で入れると同じ選手が重複します）。
- 取り込みは、JSON に書いた項目だけを更新します（他の項目は残る）。`shapes`・`substitutions`・`coaching_career` は書いた場合は丸ごと置き換え。
- 削除は Firebase コンソールで行います（取り込みでは削除しない）。

### teams（分析対象チーム）

| 列 | 必須 | 内容 | 例 |
| --- | --- | --- | --- |
| id | ◎ | 英小文字・数字・`-` `_` の ID | `sample-united` |
| name_ja | ◎ | チーム名 | サンプル・ユナイテッド |
| name_en |  | 英字名 | Sample United FC |
| short_name |  | 略称（ファイル名にも使う） | サンプルU |
| country / league_name |  | 国、所属リーグ | — |
| primary_color |  | チームカラー（資料のアクセント色。白地で読みにくい色は自動で濃くする） | `#B3122E` |
| logo_key |  | ロゴの画像キー（管理画面で登録すると自動設定） | `t_sample-united_m1x2y3` |
| skillcorner_team_id |  | SkillCorner のチーム ID（正の整数）。**入れなくてよい**：なければ処理係がチーム名（`name_en`・`short_name`・`id`）から自動で照合して書く。JSON で入れた ID は照合し直さない | `2158` |
| skillcorner_team_name / skillcorner_matched_by |  | 照合した SkillCorner のチーム名と決め方（`auto` 自動で照合／`admin` 管理者が候補から選択。なければ ID を直接登録）。処理係・画面が書く。JSON では入れない | — |
| skillcorner_candidates |  | 照合の候補（上位 8 件の `{ id, name, score }`。要確認のとき画面に出す）。処理係が書く | — |
| skillcorner_ingested_team_id |  | 最後に取り込んだ SkillCorner のチーム ID（選び直したとき前のチームの試合を片付けるため）。処理係が書く | — |
| skillcorner_fetched_at / skillcorner_status |  | 最後に SkillCorner から取得した日時と結果（`done`・`review`・`error`。処理係が書く。JSON では入れない） | — |

#### 自動取得の記録（teams・people・roster・matches の各文書に付く `auto`）

| 項目 | 内容 |
| --- | --- |
| auto.fields | 自動取得が入れた項目の名前。次回の自動取得はここにある項目と空の項目だけを書き換える。管理画面の JSON 投入・写真の登録で書いた項目はここから外れ、以後は上書きされない |
| auto.created / auto.source | 自動取得で作った文書は `true` と `skillcorner` |

書き出し（管理画面）では、`auto` と、処理係が書く `skillcorner_*`（`skillcorner_team_id` を除く）・`sc_*`・`shapes_auto`・`substitutions_auto` は出力しません。

以前の公式サイトからの自動取得（2026-12-22 に廃止）が書いた `official_url`・`official_fetched_at`・`official_status` と `ingestRequests` が残っていても、使いません。JSON に `official_url` があれば、注意を表示して無視します。

#### 取得依頼（`shapeRequests/{team_id}`）

| 項目 | 書く人 | 内容 |
| --- | --- | --- |
| team_id, requested_by, requested_at | 画面（メンバー）・毎晩の処理 | 依頼したチーム・人（毎晩の処理は `schedule`）・日時 |
| status | 画面は `pending` のみ。以降は処理係 | `pending`（処理待ち）→ `running`（取得中）→ `done`（完了）／`review`（要確認）／`error`（失敗） |
| message, warnings, summary, candidates, started_at, finished_at, run_url | 処理係 | 結果の説明、注意点（最大 40 件）、件数（試合・推定・選手・交代・対応しない選手）、要確認のときの候補（`{ id, name, score }`）、GitHub Actions の実行記録 |

### competitions（大会）

| 列 | 必須 | 内容 |
| --- | --- | --- |
| id | ◎ | `acle-2026-27` など |
| name_ja | ◎ | 正式名 |
| short_name |  | 表に出す略称（ACLE、リーグ、カップ） |
| category | ◎ | `acle` / `league` / `domestic_cup` / `other`。①の 1.1 と 1.2 の切り分けに使う |

### people（監督・コーチ・選手）

| 列 | 必須 | 内容 |
| --- | --- | --- |
| id | ◎ | 人物 ID（画像ファイル名にも使う） |
| name_ja | ◎ | 氏名（日本語表記） |
| name_en |  | 英字表記 |
| birth_date |  | 生年月日（年齢は基準日で算出） |
| sc_player_id |  | SkillCorner の選手 ID。処理係が書く。JSON では入れない |
| nationality |  | 国籍（表示用の国名） |
| photo_key |  | 顔写真の画像キー（管理画面で登録すると自動設定） |
| playing_position |  | 現役時代のポジション（監督・コーチ） |
| playing_career |  | 現役時代の主な所属（自由記述） |
| personality |  | 性格・人物像（自由記述） |
| coaching_career |  | 指導者キャリアの配列 `[{ period, team_name, role_title }]`（古い順） |

### memberships（チームへの所属）

| 列 | 必須 | 内容 |
| --- | --- | --- |
| team_id, person_id, role | ◎ | role は `player` / `manager` / `coach` / `staff` |
| title |  | 肩書（監督、ヘッドコーチ、GK コーチ など） |
| squad_number |  | 背番号 |
| position |  | `GK` / `DF` / `MF` / `FW` |
| detail_position |  | 詳細ポジション（CB、右SB、ボランチ など）。交代の「ポジション別」集計に使う |
| start_date |  | 加入日・就任日（監督の「就任時期」） |
| end_date |  | 退団日・退任日。空なら在籍中（基準日時点で在籍中の人だけを出力） |

### matches（試合。分析対象チーム視点で 1 行）

| 列 | 必須 | 内容 |
| --- | --- | --- |
| id | ◎ | 試合 ID |
| team_id, competition_id | ◎ | — |
| match_date | ◎ | 試合日 |
| opponent_name | ◎ | 対戦相手 |
| season, round_label |  | シーズン、節・ラウンド（第15節、リーグステージ MD6 など） |
| venue |  | `H` / `A` / `N`（中立地） |
| goals_for, goals_against |  | 得点・失点（90 分＋延長）。空なら未実施として集計しない |
| decided_in |  | `regular` / `extra_time` / `penalties` |
| pk_for, pk_against |  | PK 戦のスコア |
| manager_id |  | その試合で指揮した監督（暫定監督・途中交代の区別に使う） |
| shapes |  | 局面ごとの形と配置（下記） |
| substitutions |  | 交代の配列 `[{ minute, out, in }]` |

### match_shapes / match_positions（形と配置）

試合の `shapes` に `{ 局面: { formation, positions } }` の形で入れます。

局面（phase）は 3 つ：`base`（基本＝スタメン発表時の並び）、`in_possession`（保持時）、`out_of_possession`（非保持時）。

- `formation`：`4-2-3-1` のように GK を除く人数を後ろから。合計 10。
- `positions`：枠コード → 人物 ID。枠コードはフォーメーションから自動で決まります（例 `4-2-3-1` は `GK, LB, LCB, RCB, RB, LDM, RDM, LAM, AM, RAM, CF`、`3-2-5` は `GK, LCB, CB, RCB, LCM, RCM, LW, LIH, CF, RIH, RW`）。存在しない枠は取り込み時にエラーになります。
- 配置を入れなくても形だけで集計できます（図に選手名が出ないだけ）。

### shapes_auto（SkillCorner からの推定。処理係が書く。JSON では入れない）

試合の `shapes_auto` に入ります。レポートは局面ごとに `shapes`（手入力）を優先し、ない局面だけこれを使います。

| 項目 | 内容 |
| --- | --- |
| source, method_version, sc_match_id, computed_at | `skillcorner`、方法の版（変えると処理係が計算し直す）、SkillCorner の試合 ID、計算した日時 |
| base.formation / positions / players | 基本フォーメーション（参考値）。先発の役割から推定（`method: 'roles'`）。枠・選手の持ち方は保持時と同じ。`runner_up` / `margin` は次点の型と差 |
| in_possession.formation / positions | 保持時の形と、枠 → 人物 ID（名簿と対応した選手だけ） |
| in_possession.players | 枠 → SkillCorner の選手（`id`、表記名 `name`、背番号 `number`）。対応しない選手は図にこの表記名を出す |
| in_possession.runner_up / margin / events / min_events | 次点の型、次点との差（当てはめの値）、使ったイベント数、1 人あたりの最少イベント数 |
| out_of_possession.formation / moments / dist | 最も多い守備ブロック、数えた瞬間の数、分布の上位 8 つ（`[{ shape, count }]`） |
| base_reason / in_possession_reason / out_of_possession_reason | 推定できなかった理由 |

試合の `sc_match_id` は SkillCorner の試合 ID です（推定を足した手入力の試合にも付きます）。SkillCorner から作った試合は ID が `sc-<試合 ID>`、大会は `sc-<大会 ID>`、`auto.created` が true です。書き出し（管理画面）では `shapes_auto`・`sc_match_id` は出力しません。

### sc_players・substitutions_auto（SkillCorner の出場記録と交代。処理係が書く。JSON では入れない）

| 項目 | 内容 |
| --- | --- |
| sc_players | 出場した選手の配列 `[{ sc_id, person_id, number, role, minutes }]`（SkillCorner の選手 ID、対応した人物 ID、背番号、役割、出場時間）。名簿（roster）はこの記録を集計して作る |
| substitutions_auto | 交代の配列 `[{ minute, out, in }]`。`substitutions`（手入力）がある試合では使わない |
| sc_version | 記録の版（変えると処理係が取り直す） |

### substitutions（交代）

試合の `substitutions` に、交代の順に入れます。

| 項目 | 内容 |
| --- | --- |
| minute | 交代した分（任意。平均時間に使う） |
| out / in | OUT・IN の人物 ID |

### manager_season_records（監督のシーズン成績）

| 列 | 内容 |
| --- | --- |
| person_id, team_id, season, competition_name | キー |
| final_rank, league_size | 最終順位、参加チーム数 |
| played, won, drawn, lost, goals_for, goals_against, points | 試合・勝・分・敗・得点・失点・勝点 |
| note | 途中就任、第 N 節終了時点（シーズン途中）などの注記 |

### coaching_career（指導者キャリア）

人物の `coaching_career` に、`period`（例 2021–2024.6）、`team_name`、`role_title`（肩書・役割）を古い順に。現チームの行は資料で強調表示します。

### team_notes（分析担当の文章）

`{ team_id, key, body }`。key は `system_summary`（3-1）、`in_possession`（3-2）、`out_of_possession`（3-3）。資料作成画面で編集してから出力でき、編集内容はデータ基盤には書き戻しません。

## 3. 画像（Firestore の photos）

| 対象 | キー | 保存形式 |
| --- | --- | --- |
| 監督・コーチ・選手の顔写真 | `p_<person_id>_<版>` | JPEG、最大 600×750px に縮小 |
| チームのロゴ | `t_<team_id>_<版>` | PNG、最大 512px に縮小（透過を保持） |

- 元画像は縦 4:5、400×500px 以上を推奨。管理画面で登録すると縮小し、キーを発行して `photo_key` / `logo_key` を更新し、古い画像を削除します。
- 1 枚あたり base64 で 900KB 未満（Firestore の文書は 1MiB まで）。ルールで JPEG / PNG 以外と大きすぎる画像を拒否します。
- 一括で入れる場合は、管理画面の「顔写真をフォルダから一括登録」でフォルダを選びます（ファイル名は人物 ID・氏名・背番号・`監督` のいずれか。縮小も自動）。コマンドで入れる場合は `scripts/seed-firestore.mjs --images <フォルダ>`（ファイル名 `<person_id>.jpg`、ロゴは `team-<team_id>.png`、縮小はしないので 600KB 以下に）。
- 画像は登録メンバーだけが読めます（公開 URL はありません）。
- 資料では、顔写真は枠に合わせて上寄せで切り抜き、ピッチ上の選手は円形に切り抜きます。
- 写真・ロゴの利用権（肖像権・著作権）は、利用範囲を確認したうえで登録してください。

## 4. 算出の定義

| 項目 | 定義 |
| --- | --- |
| 直近5試合 | 基準日以前で得点・失点が入っている試合を、試合日の新しい順に 5 試合。1.1 は `category = 'acle'` だけ |
| 勝敗 | 90 分＋延長のスコアで判定。PK 戦は「分」として数え、表示は「PK勝」「PK負」 |
| 年齢 | 基準日時点の満年齢 |
| 監督の基本フォーメーション | 在任中（`manager_id` が一致、なければ就任日以降）の試合で最も多い基本フォーメーション |
| 通算成績 | `manager_season_records` の合計。勝率＝勝÷試合 |
| 集計対象（③） | 基準日以前の直近 N 試合（全公式戦、N は画面で指定。既定 10） |
| 最多フォーメーション | 局面ごとに、集計対象の試合で最も多い形。同数なら表記順。保持時・非保持時は、手入力がない試合に SkillCorner の推定を使う（画面で切り替え可）。推定を使った試合数を「うち推定 N」と示す |
| 守備ブロックの内訳（3-3） | 推定を使った試合の `shapes_auto.out_of_possession.dist` を合計した分布（上位 6 つ）と、最終ラインの人数（型の先頭の数）ごとの割合 |
| 図の選手 | 最多の形を使った試合だけで、枠ごとに最も多く入った選手 |
| システム（組み合わせ） | 「基本 → 保持 → 非保持」の 3 つがそろった試合での、組み合わせの出現回数 |
| 交代の組み合わせ | OUT→IN の組の回数（多い順、同数なら平均時間が早い順）と平均時間。あわせて 1 試合平均の交代人数、最初の交代の平均時間、ポジション別（OUT は基本配置の枠、IN は登録ポジション）。手入力の `substitutions` がなければ `substitutions_auto` を使い、資料の脚注に示す |

## 5. 入力の運用

| データ | 情報源 | タイミング |
| --- | --- | --- |
| 試合結果・交代・出場した選手・背番号・ポジション・生年月日 | SkillCorner API（自動） | 毎晩と依頼時 |
| PK 戦の結果、SkillCorner の契約にない大会の試合 | 大会・リーグの公式記録（JSON） | 試合後 |
| 形・配置（基本・保持・非保持） | 分析担当が試合映像から判定 | 試合後（対戦が決まったら直近 N 試合ぶん） |
| 基本・保持時・非保持時の形の推定（参考値） | SkillCorner API（自動） | 毎晩と依頼時 |
| 監督・コーチ、選手の日本語名・国籍 | クラブ公式発表、公式記録（JSON） | シーズン前、登録・就任の変更時 |
| 監督のシーズン成績・キャリア | 公式記録、クラブ発表 | 就任時、シーズン終了時 |
| 性格・所見の文章 | 分析担当・スカウト | 随時（出力時に画面で調整） |
| 顔写真・ロゴ | 権利を確認した素材 | 加入・就任時 |

## 6. 決めておきたい点

1. 保持時・非保持時の形を判定する基準（どの時間帯・どの局面の並びを記録するか）と、判定する担当者。
2. 直近 5 試合に含める大会の範囲（親善試合・スーパーカップなどの扱い）。現状は `category` が `other` の大会も 1.2 に含みます。
3. 監督が途中交代したチームで、旧監督の試合を③の集計に含めるか（現状は含める）。
4. 顔写真の入手元と利用許諾の範囲。
