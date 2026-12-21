# 対戦相手 基礎情報レポート

対戦するプロサッカーチームの基礎情報（直近の戦績・監督情報・基本システム）を、画面で条件を入れて PPTX / PDF に出力する Web アプリです。

- 画面：Firebase Hosting（`https://<プロジェクト ID>.web.app/`）。以前の公開先（GitHub Pages）は新しい公開先へ案内します
- データ基盤：Google Cloud（Firebase）— Authentication（Google ログイン）と Firestore（データ・顔写真・ロゴ）
- 費用：すべて無料の範囲（Firebase の Spark プラン、請求先アカウントの登録なし。GitHub Actions、Gemini API の無料枠）
- データ項目の一覧と算出の定義：[docs/data-spec.md](docs/data-spec.md)
- 同梱のデモデータ（`data/demo.json`）は架空のチーム・人物です。

## 構成

```
ブラウザ（Firebase Hosting の静的な画面）
   │ Google でログイン（Firebase Authentication）
   ▼
Firestore（Google Cloud）……セキュリティルールで「登録メンバーだけ読める・管理者だけ書ける」
   members/       利用できる Google アカウント（管理者 / 閲覧）
   teams/…        チーム、試合、所属、監督のシーズン成績、所見の文章
   people/        監督・コーチ・選手
   competitions/  大会
   photos/        顔写真・ロゴ（縮小して保存）
```

- サーバーはありません。集計（`src/shared/report.js`）と資料の作成はブラウザの中で行い、資料はどこにも保存しません。
- 画面のファイルはだれでも取得できますが、データは含みません（本番ではソースマップも載せません）。埋め込みの禁止などのセキュリティヘッダーは `firebase.json` で付け、画面側でも埋め込まれたら動作を止めます。データは Firestore にだけあり、ルール（`firestore.rules`）で守ります。
- 1 つの配置データ（`src/client/slides.js`）を、プレビュー（HTML）、PPTX（pptxgenjs。文字と表は編集できる形）、PDF（pdf-lib。フォントは使う文字だけ埋め込み）の 3 通りに描くので、見た目がそろいます。

## 権限

| 人 | できること |
| --- | --- |
| オーナー（GitHub のシークレット `OPPONENT_ADMIN_EMAIL`、なければ `ALLOWED_EMAIL` のアカウント） | 常に管理者。初回ログイン時に自動でメンバー登録される |
| 管理者（members の role が admin） | データの投入・書き出し、写真・ロゴの登録、メンバーの追加・削除、レポート作成 |
| 閲覧者（role が viewer） | レポート作成（PPTX / PDF 出力）だけ |
| 未登録のアカウント・未ログイン | 何も読めない |

オーナーのメールアドレスはリポジトリに書かず、デプロイ時にルールへ埋め込みます。ルールは `tests/rules.test.mjs` で検証しています。

## 公開の手順（初回だけ）

Match Lens とは別の Firebase プロジェクトを使います（同じプロジェクトに入れると、お互いのセキュリティルールを上書きしてしまうため）。

1. **Firebase プロジェクトを作る**：[Firebase コンソール](https://console.firebase.google.com/) →「プロジェクトを追加」（例：`opponent-report`）。無料の Spark プランで動きます。
2. **Google ログインを有効にする**：Authentication → 始める → ログイン方法 → Google → 有効にする → 保存。
3. **Firestore を作る**：Firestore Database → データベースを作成 → 本番環境モード、ロケーション `asia-northeast1`（東京）。
   - Firestore の無料枠は、プロジェクトで最初に作ったデータベースが対象です（ID は問いません）。
   - それ以外の ID のデータベースを使う場合は、ID を GitHub の変数で指定します（手順 5 の下の表）。このリポジトリの本番は ID `default`（かっこなし）を使う設定です。
4. **デプロイ用のサービスアカウント鍵を作る**：[Google Cloud コンソールの IAM](https://console.cloud.google.com/iam-admin/serviceaccounts)（上部でこのプロジェクトを選ぶ）でサービスアカウントを作り、ロール **Firebase 管理者**（`roles/firebase.admin`）を付けて、「鍵」→「鍵を追加」→ JSON を発行する。ルールと画面（Firebase Hosting）の公開、Web アプリの設定、公式サイトからの自動取得の書き込みに使います。
5. **GitHub のシークレットを登録する**：リポジトリ → Settings → Secrets and variables → Actions → New repository secret

   | 名前 | 値 |
   | --- | --- |
   | `OPPONENT_FIREBASE_SERVICE_ACCOUNT` | 4 の JSON ファイルの中身をそのまま |
   | `OPPONENT_FIREBASE_PROJECT_ID` | プロジェクト ID（コンソールの「プロジェクトの設定」に表示） |
   | `OPPONENT_ADMIN_EMAIL` | オーナーの Google アカウント（省略すると Match Lens 用の `ALLOWED_EMAIL` を使う） |
   | `GEMINI_API_KEY` | 公式サイトからの自動取得で使う Gemini API のキー（無料枠。自動取得を使うときだけ。下記「公式サイトからの自動取得」） |
   | `SKILLCORNER_USERNAME` / `SKILLCORNER_PASSWORD` | SkillCorner API のユーザー名とパスワード（形の推定を使うときだけ。下記「SkillCorner からの形の推定」） |

   変数（任意）：同じ画面の **Variables** タブ → New repository variable

   | 名前 | 値 |
   | --- | --- |
   | `OPPONENT_FIRESTORE_DATABASE_ID` | Firestore のデータベース ID。未設定のときは `default`（ワークフローの既定値）。標準の `(default)` を使う場合は `(default)` と設定する |
   | `GEMINI_MODEL` | 自動取得で使う Gemini のモデル名。未設定なら、安定版の最新の Flash を自動で選ぶ（無料枠で使えないモデルに当たったときに指定する） |

6. **GitHub Pages を有効にする**（以前の公開先に移転のお知らせを置くため。任意）：リポジトリ → Settings → Pages → Build and deployment の Source を **GitHub Actions** にする。
7. **main に反映する**：この変更を main にマージすると、GitHub Actions（`.github/workflows/opponent-report.yml`）が次を行います。
   - テスト（単体・セキュリティルール・画面操作で PPTX / PDF を出力）
   - Firebase の確認と設定：Firestore と Google ログインが有効か確認し、Hosting のサイト（なければプロジェクト ID と同じ名前で作成）と Web アプリの設定を取得（なければ作成）
   - Firestore のルールの反映、Firebase Hosting への公開（公開先は Actions の実行結果の Summary に表示）
   - GitHub Pages（以前の公開先）に、新しい公開先へ案内するページを置く
8. **ログインしてデータを入れる**：`https://<プロジェクト ID>.web.app/admin.html` をオーナーのアカウントで開き、JSON を投入し、写真を登録し、使う人をメンバーに追加します。

以降は main にマージするたびに自動でテストと公開が行われます。

### パソコンからの操作（`scripts/deploy.mjs`）

GitHub Actions と同じスクリプトを、パソコンからも実行できます。必要なものは Node.js 22 以上と、手順 4 の JSON キーです。

```bash
npm ci
npm run deploy -- --project プロジェクトID --key JSONキーの場所 --admin オーナーのメール --target hosting --database default --dry-run
```

- `--target hosting`（本番の公開先）は、Firebase の確認と設定、ビルド、Firestore のルールと画面の Firebase Hosting への公開までを行います。
- `--target pages`（既定。以前の方式）は、GitHub Pages のドメインを許可ドメインに追加し、ルールの反映までを行います（画面の公開は GitHub Actions）。
- `--database` で Firestore のデータベース ID を指定します（省略すると `(default)`）。このリポジトリの本番では `--database default` を付けます。
- `--dry-run` を付けると、ルールの反映の手前で止まります。

## データの投入

### 管理画面（`admin.html`）

1. **メンバー**：使う人の Google アカウントを「閲覧」または「管理者」で追加・削除。
2. **データの投入**：JSON ファイルを選んで投入。誤りがあれば一覧を表示し、何も書き込みません。
3. **顔写真・ロゴ**：チームを選ぶと所属者の一覧が出るので、行ごとに写真を登録（自動で縮小。最大 600×750 の JPEG）。まとめて入れるときは「顔写真をフォルダから一括登録」で写真のフォルダを選びます。ファイル名（人物 ID、氏名、背番号、`監督`）から登録先を決めて一覧に出すので、確認・修正してから「一括登録する」を押します。登録した写真はそのままレポートに使われます。
4. 「このチームの JSON を書き出す」で現在の内容を取り出し、編集して再投入できます。

### 公式サイトからの自動取得

チーム・監督・コーチ・選手の基本情報と顔写真・エンブレムを、各クラブの公式サイトから取得して登録します（詳細は [docs/app-spec.md の 4-3](docs/app-spec.md#4-3-公式サイトからの自動取得)）。

1. **準備（初回だけ）**：[Google AI Studio](https://aistudio.google.com/apikey) で API キーを発行し（このアプリの Firebase プロジェクトを選んでよい。**請求先アカウントを紐づけていないプロジェクト**にすること。紐づいていると有料扱いになる）、GitHub のリポジトリの Settings → Secrets and variables → Actions → **New repository secret** で、名前 `GEMINI_API_KEY` として登録する（チャットやファイルには貼らない）。
2. **チームの登録**：管理画面の「公式サイトからの自動取得」で、公式サイトの URL・チーム名・チーム ID を入れて「登録して取得」。
3. **反映**：GitHub Actions（`.github/workflows/opponent-ingest.yml`）が 5 分ごとに依頼を確認し、5〜20 分ほどで登録されます。レポート作成画面でそのチームを開いていれば、自動で読み込み直します。
   - 読むページ（選手一覧・スタッフ・クラブ概要）はリンクの文言から規則で選び、Gemini の呼び出しは 1 チーム 1 回です。選手一覧が見つからないサイトは、**選手一覧のページの URL を公式サイトとして登録**すると、そのページを直接読みます。
4. **更新**：最後の取得から 7 日たつと、チームを選んだときと毎晩 02:23 に取り直します（毎晩は古い順に 4 チームまで。無料枠の回数を日ごとに分散するため）。管理者は「今すぐ取得」でいつでも取り直せます。

- 手で入れた項目（JSON 投入・写真の登録）は上書きしません。自動取得が入れた項目だけを更新します。
- 選手が 11 人未満、または前回の半分未満に減ったときは「要確認」で止まります。結果を確認して「確認して反映」を押してください。
- 失敗したときは、管理画面のメッセージと、GitHub の Actions 画面の「Opponent report — official-site ingest」の記録を確認してください。
- Gemini API の無料枠：1 分・1 日あたりの回数と量に上限があります（Google が変更することがあります）。上限に当たると「失敗」と表示され、翌日以降に取り直します。無料枠に送った内容は Google の製品改善に使われることがあるため、送るのは公式サイトの公開情報と登録済みの人名だけにしています（所見などの社内の文章は送りません）。
- 任意：`GEMINI_API_KEY` の代わりに `ANTHROPIC_API_KEY`（Claude API、従量課金）を登録すると Claude で取り出します。
- 手元で試す：`GOOGLE_APPLICATION_CREDENTIALS=sa.json GEMINI_API_KEY=… node scripts/ingest-official.mjs --project <プロジェクトID> --database <データベースID> --process`（`--check` で処理待ちの件数だけ確認）。

### SkillCorner からの形の推定

SkillCorner の試合データから、対戦相手の **保持時・非保持時の形** を推定し、レポートの③（基本システム）に使います（詳細は [docs/app-spec.md の 4-4](docs/app-spec.md#4-4-skillcorner-からの形の推定)、方法と検証は [prototypes/skillcorner/README.md](prototypes/skillcorner/README.md)）。

1. **準備（初回だけ）**：GitHub のリポジトリの Settings → Secrets and variables → Actions → **New repository secret** で、`SKILLCORNER_USERNAME` と `SKILLCORNER_PASSWORD` を登録する（チャットやファイルには貼らない）。SkillCorner の API はクラウドの Claude からは届かないため、GitHub Actions から呼びます。
2. **チームを選ぶだけ**：レポート作成画面でチームを選ぶと、推定の取得を自動で依頼します（最後の取得から 20 時間以上たっているとき）。**SkillCorner のチーム ID を入れる必要はありません**。処理係が、契約範囲の大会のチーム一覧とチームの英字名（`name_en`。なければ略称・チーム ID）を照合して SkillCorner のチームを決めます。
3. **反映**：GitHub Actions（`.github/workflows/opponent-skillcorner.yml`）が 10 分ごとに依頼を確認し、直近 15 試合を取得して推定します（10〜25 分ほど）。終わると画面のレポートに自動で反映します。以後は毎晩 03:41 に新しい試合だけを取り込み、まだ照合していないチームも毎晩照合します。
4. **決めきれないとき（要確認）**：英字名が登録されていない、近い名前のチームが複数ある、などで自動で決められなければ「要確認」になり、候補を一覧で出します。管理者がレポート作成画面または管理画面で候補から選んで「確定」すると取得します。候補が出ないとき（日本語名と数字の ID しかないチームなど）は、同じ画面の「英字のチーム名」に SkillCorner での表記（例 `Kyoto Sanga FC`）を入れて「英字のチーム名で照合し直す」（管理画面は「英字名で照合」）を押すと、英字名を保存して照合し直します。自動で決めたチームが違っていたときも「SkillCorner のチームを変更」で選び直せます（前のチームから取り込んだ試合は片付け、手入力の試合は推定だけを外します）。

- 照合の基準：表記を正規化（大文字小文字・記号・FC などの語を無視）した名前の一致度が 80% 以上で、2 番目の候補と 15 ポイント以上の差があるときだけ自動で決めます。数字だけのチーム ID は照合に使いません。JSON の `teams[].name_en` で英字名を入れることも、`teams[].skillcorner_team_id` で ID を直接入れることもできます（ID を入れた場合は照合しません）。
- SkillCorner のチーム ID を手で調べたいとき：GitHub の Actions →「Opponent report — SkillCorner shapes」→「Run workflow」の `search` にチーム名の一部（例 `Jeonbuk`）を入れて実行すると、Summary に出ます。

- 基本フォーメーション（① の基本布陣、② 監督の基本フォーメーション、③ のサマリー）も、手入力のない試合は SkillCorner の先発選手の役割から推定します。**精度は低い参考値**（Open Data の検証で、型の一致は「いつも最頻の型と答える」より低い）なので、資料では「*」「推定」と明記します。
- 推定は試合の `shapes_auto` に入れ、分析担当が入力した形（`shapes`）は変えません。レポートは局面ごとに **手入力を優先** し、手入力のない試合だけ推定を使います（レポート作成画面の「形が未入力の試合は SkillCorner の推定を使う」で切り替え）。
- 試合がまだ登録されていなければ、日付・大会・相手・スコアも SkillCorner から登録します（手入力の試合と同じ日付・スコアなら、その試合に推定だけを足します）。
- 選手は、名簿（公式サイトからの取得や JSON）と背番号・生年月日・英字名で照合します。照合できない選手は、図に SkillCorner の表記名（例 `K. Min-jae`）を出します。
- 推定は分析担当の確認前の参考値です。資料にも「推定」と明記します。精度と限界は [prototypes/skillcorner/README.md](prototypes/skillcorner/README.md) の「検証」「限界」を参照してください。
- 手元で試す：`GOOGLE_APPLICATION_CREDENTIALS=sa.json SKILLCORNER_USERNAME=… SKILLCORNER_PASSWORD=… node scripts/ingest-skillcorner.mjs --project <プロジェクトID> --database <データベースID> --process`。

### コマンド（大量の写真をまとめて入れるとき）

```bash
GOOGLE_APPLICATION_CREDENTIALS=sa.json node scripts/seed-firestore.mjs --project <プロジェクトID> --database <データベースID> team.json --images photos/
```

画像フォルダのファイル名は `<person_id>.jpg`（ロゴは `team-<team_id>.png`）。1 枚 600KB 以下。この方法はルールを通らないので、鍵の扱いに注意してください。

### データ投入用 JSON

```json
{
  "teams": [{ "id": "sample-united", "name_ja": "サンプル・ユナイテッド", "primary_color": "#B3122E" }],
  "competitions": [{ "id": "acle-2026-27", "name_ja": "AFCチャンピオンズリーグエリート 2026/27", "short_name": "ACLE", "category": "acle" }],
  "people": [{
    "id": "mgr-x", "name_ja": "監督 名前", "birth_date": "1979-03-14", "nationality": "アルゼンチン",
    "playing_position": "ボランチ", "personality": "…",
    "coaching_career": [{ "period": "2024.7–", "team_name": "サンプル・ユナイテッド", "role_title": "監督" }]
  }],
  "memberships": [{ "team_id": "sample-united", "person_id": "mgr-x", "role": "manager", "title": "監督", "start_date": "2024-07-01" }],
  "matches": [{
    "id": "su-2026-30", "team_id": "sample-united", "competition_id": "acle-2026-27", "match_date": "2026-12-02",
    "round_label": "リーグステージ MD6", "venue": "A", "opponent_name": "ガルフ・スターズ", "goals_for": 1, "goals_against": 1,
    "manager_id": "mgr-x",
    "shapes": {
      "base": { "formation": "4-2-3-1", "positions": { "GK": "p-1", "LB": "p-3", "…": "…" } },
      "in_possession": { "formation": "3-2-5", "positions": {} },
      "out_of_possession": { "formation": "4-4-2", "positions": {} }
    },
    "substitutions": [{ "minute": 64, "out": "p-9", "in": "p-18" }]
  }],
  "manager_season_records": [{ "person_id": "mgr-x", "team_id": "sample-united", "season": "2025", "competition_name": "サンプル・プロリーグ", "final_rank": 2, "league_size": 20, "played": 38, "won": 22, "drawn": 9, "lost": 7, "goals_for": 64, "goals_against": 33, "points": 75 }],
  "team_notes": [{ "team_id": "sample-united", "key": "system_summary", "body": "…" }]
}
```

- 各行は、含めた項目だけを更新します（例：`people` に `id`・`name_ja`・`personality` だけを書けば性格だけ更新）。
- 試合の `shapes`・`substitutions` と人物の `coaching_career` は、書いた場合は丸ごと置き換えます。
- ID は英数字・`-`・`_`（100 文字以内）。枠コード（`positions` のキー）はフォーメーションから決まります（[docs/data-spec.md](docs/data-spec.md#match_shapes--match_positions形と配置)）。

## ローカルで動かす

Node.js 22 以上、Java 21 以上（Firebase エミュレーター用）、Python 3 + Pillow（デモ写真用）。

```bash
cd opponent-report
npm install
npm run demo:data && npm run demo:images
npm run build:emulator
npm run emulators          # 別のターミナルで起動したままにする（画面は http://127.0.0.1:5002/）
npm run seed:emulator
```

エミュレーターでは Google のログイン画面の代わりにテスト用のアカウントを選べます（オーナーは `owner@example.com`）。

テスト：

```bash
npm test                   # 集計・取り込み・フォーメーションの単体テスト
npm run test:all           # 単体＋セキュリティルール＋画面操作で PPTX・PDF を出力（エミュレーターを自動で起動。他サイトへの埋め込みの拒否も確認）
```

## 補足

- フォントは BIZ UDPゴシック（SIL Open Font License 1.1、ビルド時に取得して SHA-256 を照合）。PDF には使う文字だけを HarfBuzz で絞って埋め込みます。PPTX はフォント名で指定するので、Windows 10 以降は標準で同じ見た目になります。Mac などで入っていない場合は [Google Fonts](https://fonts.google.com/specimen/BIZ+UDPGothic) から入れると崩れません。
- 費用：Firestore の無料枠（1 日 5 万読み取り・2 万書き込み）で、1 回のレポート作成はおよそ 60〜100 読み取りです。公式サイトからの自動取得は、GitHub Actions（公開リポジトリは無料）、Firestore と Gemini API の無料枠に収まります。Firebase は Spark プラン（請求先アカウントの登録なし）のままなので、料金は発生しません。
- 顔写真・ロゴは、利用範囲（肖像権・著作権）を確認したうえで登録してください。
- 検索エンジン除外は `firebase.json` のヘッダーと各ページの `<meta name="robots">` で行います。
- 実際のデータや写真はリポジトリに入れないでください（Firestore にだけ入れる）。リポジトリは公開のままにしてください（非公開にすると、5 分ごとの自動取得の確認が GitHub Actions の無料枠（月 2,000 分）を超えます）。
