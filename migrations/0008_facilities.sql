-- 予約できる施設（コートの予約は各施設のページで行う。ここは施設の一覧と予約ページへのリンクだけ）
CREATE TABLE facilities (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,                    -- 正式名称
  url TEXT NOT NULL,                     -- 予約ページ
  sports TEXT NOT NULL DEFAULT '[]',     -- 対象スポーツ（JSON の配列）
  place TEXT CHECK (place IN ('indoor','outdoor','both')),  -- 屋内・屋外。NULL は未入力
  address TEXT NOT NULL DEFAULT '',
  station TEXT NOT NULL DEFAULT '',      -- 例：赤羽橋駅 徒歩約5分
  price TEXT NOT NULL DEFAULT '',        -- 例：1面1時間 4,400円〜
  rental TEXT CHECK (rental IN ('none','free','paid')),     -- ラケットの貸し出し。NULL は未確認
  rental_fee TEXT NOT NULL DEFAULT '',   -- 有料のときの料金
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
