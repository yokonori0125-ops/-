# 対戦相手 基礎情報レポート

対戦するプロサッカーチームの基礎情報（直近の戦績・監督情報・基本システム）を、画面で条件を入れて PPTX / PDF に出力する Web アプリです。
データ基盤は Cloudflare 上に置きます（D1：構造化データ、R2：顔写真・ロゴ）。

- データ項目の一覧と算出の定義：[docs/data-spec.md](docs/data-spec.md)
- 同梱のデモデータ（`data/demo.json`）は架空のチーム・人物です。

## 構成

```
ブラウザ ── Cloudflare Access（社内ユーザーのみ）
   │
   ▼
Cloudflare Worker（src/worker/index.js）
   ├─ 静的ファイル（public/）……入力画面・データ管理画面・フォント
   ├─ GET  /api/teams, /api/report …… D1 から集計したレポート JSON
   ├─ GET  /img/<key> …………………… R2 の画像
   └─ /api/admin/* ……………………… 投入・書き出し・画像登録（ADMIN_TOKEN 必須）
         │                 │
         ▼                 ▼
   D1（opponent-report）   R2（opponent-report-images）
```

PPTX と PDF はブラウザの中で作ります（サーバーに資料は残りません）。
1 つの配置データ（`src/client/slides.js`）を、プレビュー（HTML）、PPTX（pptxgenjs。文字と表は編集できる形）、PDF（pdf-lib。フォントは使う文字だけ埋め込み）の 3 通りに描くので、見た目がそろいます。

## 出力されるスライド

| # | スライド | 内容 |
| --- | --- | --- |
| 1 | 表紙 | チーム名、対戦する試合・試合日、基準日、作成者、取扱区分 |
| 2 | ① 直近5試合の戦績 | 1.1 ACLE のみ／1.2 ACLE＋リーグ戦・国内カップ戦。日付・大会・節・H/A・相手・スコア・結果・基本布陣、勝敗と得失点 |
| 3 | ② 監督プロフィール | 2-1 顔写真、2-2 氏名・生年月日・年齢・国籍、2-3 基本フォーメーション（図）、2-4 現役時代のポジション・性格 |
| 4 | ② 通算成績・指導者キャリア | 2-5 就任時期とシーズンごとの最終順位・勝敗、通算、2-6 在籍チームと肩書 |
| 5 | ③ 3-1 サマリー | 最多の基本フォーメーション（選手配置図）と使用率、主なシステム（基本→保持→非保持）、多い交代の組み合わせ |
| 6 | ③ 3-2 保持時／3-3 非保持時 | それぞれ最多の形を選手配置図で並べ、所見メモ |
| 付録 | コーチングスタッフ・選手一覧 | 顔写真付き（画面でオンにしたときだけ） |

画面で入れる条件：対戦相手チーム、基準日、システム集計に使う試合数、表紙の文言、出力するスライド、文章（性格・システムの所見。データ基盤の内容を初期値として編集可）。

## ローカルで動かす

Node.js 22 以上。

```bash
cd opponent-report
npm install
npm run demo:data          # data/demo.json（架空データ）を作る
npm run demo:images        # デモ用の顔写真の代わり（Python 3 + Pillow）
npm run db:migrate:local
npm run seed:local
echo 'ADMIN_TOKEN=local-dev-token' > .dev.vars
npm run dev                # http://127.0.0.1:8787
```

テスト：

```bash
npm test                   # 集計・取り込み・フォーメーションの単体テスト
npm run test:e2e           # npm run dev の起動中に。画面を操作して PPTX・PDF を実際に出力して確認
```

## Cloudflare へのデプロイ

1. リソースを作る。

   ```bash
   npx wrangler login
   npx wrangler d1 create opponent-report
   npx wrangler r2 bucket create opponent-report-images
   ```

2. `wrangler.jsonc` の `database_id` を、表示された ID に置き換える（CI を使う場合はシークレット `D1_DATABASE_ID` で置換されるので、リポジトリは書き換えなくてよい）。
3. テーブルを作り、管理トークンを登録する。

   ```bash
   npx wrangler d1 migrations apply DB --remote
   npx wrangler secret put ADMIN_TOKEN
   ```

4. デプロイする：`npm run deploy`
5. **公開前にアクセスを制限する。** Cloudflare Zero Trust → Access → Applications で、Worker のドメインに社内ユーザーだけを許可するアプリケーションを作り、`wrangler.jsonc` の `ACCESS_TEAM_DOMAIN`（例 `yourteam.cloudflareaccess.com`）と `ACCESS_AUD`（Application Audience タグ）を設定して再デプロイする。設定すると Worker が API と画像へのリクエストで Access の JWT を検証し、Access を通らないリクエスト（workers.dev 経由など）は 403 になります（画面のファイルとフォントにはデータを含みません）。未設定のままだと URL を知っている人は誰でもデータを見られます。

### GitHub Actions（`.github/workflows/opponent-report.yml`）

- プルリクエストと main への push で、単体テストと E2E（ローカル D1 にデモデータを入れて PPTX・PDF を出力）を実行します。
- main への push では、続けて D1 のマイグレーションとデプロイを行います。リポジトリのシークレットに `CLOUDFLARE_API_TOKEN`（Workers・D1・R2 の編集権限）、`CLOUDFLARE_ACCOUNT_ID`、`D1_DATABASE_ID` を登録してください。未登録のあいだはデプロイを飛ばします。

## データの投入

### 管理画面（`/admin.html`）

1. `ADMIN_TOKEN` を入れて「確認」。
2. 「データの投入」で JSON ファイルを選んで投入。誤りがあれば一覧を表示し、何も書き込みません。
3. チームを選ぶと所属者の一覧が出るので、行ごとに顔写真を登録。ロゴも登録できます。
4. 「このチームの JSON を書き出す」で現在の内容を取り出し、編集して再投入できます。

### コマンド

```bash
node scripts/seed.mjs --remote path/to/team.json --images path/to/photos
```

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

- 各行はアップサートで、含めた項目だけを更新します（例：`people` に `id` と `personality` だけを書けば性格だけ更新）。
- 試合の `shapes`・`substitutions` と人物の `coaching_career` は、書いた場合は丸ごと置き換えます。
- 枠コード（`positions` のキー）はフォーメーションから決まります。一覧は [docs/data-spec.md](docs/data-spec.md#match_shapes--match_positions形と配置) を参照。存在しない枠はエラーになります。

## 補足

- フォントは BIZ UDPゴシック（SIL Open Font License 1.1、`npm run build` 時に取得して SHA-256 を照合）。PDF には使う文字だけを HarfBuzz で絞って埋め込みます。PPTX はフォント名で指定するので、Windows 10 以降は標準で同じ見た目になります。Mac などで入っていない場合は [Google Fonts](https://fonts.google.com/specimen/BIZ+UDPGothic) から入れると崩れません。
- 顔写真・ロゴは、利用範囲（肖像権・著作権）を確認したうえで登録してください。
