-- コートの予約の記録（予約は各施設のサイトで行う。何日の何時にいくらで取ったかを主催者が書き残す）
CREATE TABLE court_bookings (
  id TEXT PRIMARY KEY,
  facility_id TEXT,                         -- 「予約する」の施設（消したり、登録にない施設なら NULL）
  facility_name TEXT NOT NULL,              -- 記録したときの施設名
  date TEXT NOT NULL,                       -- 'YYYY-MM-DD'（日本時間）
  start_time TEXT NOT NULL,                 -- 'HH:MM'
  end_time TEXT,                            -- 'HH:MM'
  amount_yen INTEGER NOT NULL DEFAULT 0 CHECK (amount_yen >= 0),
  event_id TEXT,                            -- このコートを使うイベント（なくてもよい）
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX court_bookings_when ON court_bookings (date, start_time);
CREATE INDEX court_bookings_event ON court_bookings (event_id);
