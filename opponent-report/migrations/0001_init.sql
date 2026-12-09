-- 対戦相手 基礎情報レポート：データ基盤（Cloudflare D1）
-- 日付はすべて 'YYYY-MM-DD'（現地日付）の文字列。

-- 分析対象チーム（対戦相手）
CREATE TABLE teams (
  id            TEXT PRIMARY KEY,          -- スラッグ（例: sample-united）
  name_ja       TEXT NOT NULL,
  name_en       TEXT,
  short_name    TEXT,
  country       TEXT,
  league_name   TEXT,
  primary_color TEXT,                      -- '#RRGGBB'。資料のアクセント色
  logo_key      TEXT,                      -- R2 のキー
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 大会。category で「ACLE のみ」「全公式戦」を切り替える
CREATE TABLE competitions (
  id         TEXT PRIMARY KEY,
  name_ja    TEXT NOT NULL,
  short_name TEXT,
  category   TEXT NOT NULL CHECK (category IN ('acle', 'league', 'domestic_cup', 'other'))
);

-- 人物（監督・コーチ・選手）
CREATE TABLE people (
  id               TEXT PRIMARY KEY,
  name_ja          TEXT NOT NULL,
  name_en          TEXT,
  birth_date       TEXT,
  nationality      TEXT,                   -- 表示用の国名（例: 日本、アルゼンチン）
  photo_key        TEXT,                   -- R2 のキー（顔写真）
  playing_position TEXT,                   -- 現役時代のポジション（監督・コーチ）
  playing_career   TEXT,                   -- 現役時代の主な所属（自由記述）
  personality      TEXT,                   -- 性格・人物像（自由記述）
  updated_at       TEXT NOT NULL DEFAULT (datetime('now'))
);

-- チームへの所属（選手・監督・コーチ）。end_date が NULL なら在籍中
CREATE TABLE memberships (
  team_id         TEXT NOT NULL REFERENCES teams(id),
  person_id       TEXT NOT NULL REFERENCES people(id),
  role            TEXT NOT NULL CHECK (role IN ('player', 'manager', 'coach', 'staff')),
  title           TEXT,                    -- 肩書（例: ヘッドコーチ、GKコーチ）
  squad_number    INTEGER,
  position        TEXT CHECK (position IS NULL OR position IN ('GK', 'DF', 'MF', 'FW')),
  detail_position TEXT,                    -- 例: CB, 右SB, ボランチ
  start_date      TEXT,                    -- 加入日・就任日
  end_date        TEXT,
  sort_order      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (team_id, person_id, role)
);
CREATE INDEX idx_memberships_person ON memberships(person_id);

-- 試合（分析対象チーム視点で 1 行）
CREATE TABLE matches (
  id             TEXT PRIMARY KEY,
  team_id        TEXT NOT NULL REFERENCES teams(id),
  competition_id TEXT NOT NULL REFERENCES competitions(id),
  season         TEXT,                     -- '2026' または '2026-27'
  round_label    TEXT,                     -- 例: 第15節、リーグステージ MD6
  match_date     TEXT NOT NULL,
  venue          TEXT CHECK (venue IN ('H', 'A', 'N')),
  opponent_name  TEXT NOT NULL,
  goals_for      INTEGER,                  -- NULL なら未実施
  goals_against  INTEGER,
  decided_in     TEXT NOT NULL DEFAULT 'regular' CHECK (decided_in IN ('regular', 'extra_time', 'penalties')),
  pk_for         INTEGER,
  pk_against     INTEGER,
  manager_id     TEXT REFERENCES people(id),
  source_url     TEXT
);
CREATE INDEX idx_matches_team_date ON matches(team_id, match_date);

-- 試合ごとの形（基本・保持時・非保持時）
CREATE TABLE match_shapes (
  match_id  TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  phase     TEXT NOT NULL CHECK (phase IN ('base', 'in_possession', 'out_of_possession')),
  formation TEXT NOT NULL,                 -- 'N-N-N'（合計 10）
  PRIMARY KEY (match_id, phase)
);

-- 形ごとの配置（slot は src/shared/formations.js が生成するコード）
CREATE TABLE match_positions (
  match_id  TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  phase     TEXT NOT NULL CHECK (phase IN ('base', 'in_possession', 'out_of_possession')),
  slot      TEXT NOT NULL,
  person_id TEXT NOT NULL REFERENCES people(id),
  PRIMARY KEY (match_id, phase, slot)
);

-- 選手交代
CREATE TABLE substitutions (
  match_id      TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  seq           INTEGER NOT NULL,
  minute        INTEGER,
  player_out_id TEXT NOT NULL REFERENCES people(id),
  player_in_id  TEXT NOT NULL REFERENCES people(id),
  PRIMARY KEY (match_id, seq)
);

-- 監督の現チームでのシーズン成績（最終リーグ順位・勝敗）
CREATE TABLE manager_season_records (
  person_id        TEXT NOT NULL REFERENCES people(id),
  team_id          TEXT NOT NULL REFERENCES teams(id),
  season           TEXT NOT NULL,
  competition_name TEXT NOT NULL,
  final_rank       INTEGER,
  league_size      INTEGER,
  played           INTEGER,
  won              INTEGER,
  drawn            INTEGER,
  lost             INTEGER,
  goals_for        INTEGER,
  goals_against    INTEGER,
  points           INTEGER,
  note             TEXT,                   -- 例: 途中就任（第12節から）、第30節終了時点
  PRIMARY KEY (person_id, team_id, season, competition_name)
);

-- 指導者キャリア
CREATE TABLE coaching_careers (
  person_id  TEXT NOT NULL REFERENCES people(id),
  seq        INTEGER NOT NULL,
  period     TEXT NOT NULL,                -- 例: 2019–2021、2024.7–
  team_name  TEXT NOT NULL,
  role_title TEXT NOT NULL,                -- 肩書（役割）
  PRIMARY KEY (person_id, seq)
);

-- 分析担当者のメモ（資料の文章欄の初期値）
CREATE TABLE team_notes (
  team_id    TEXT NOT NULL REFERENCES teams(id),
  key        TEXT NOT NULL CHECK (key IN ('system_summary', 'in_possession', 'out_of_possession', 'manager')),
  body       TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (team_id, key)
);
