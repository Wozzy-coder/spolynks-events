-- イベントと申込み
CREATE TABLE events (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  starts_at TEXT NOT NULL,          -- 日本時間 'YYYY-MM-DDTHH:MM'
  ends_at TEXT,                     -- 日本時間 'YYYY-MM-DDTHH:MM'
  apply_deadline TEXT,              -- 日本時間 'YYYY-MM-DDTHH:MM'。空なら開始時刻まで
  venue_name TEXT NOT NULL DEFAULT '',
  venue_address TEXT NOT NULL DEFAULT '',
  venue_url TEXT NOT NULL DEFAULT '',
  level TEXT NOT NULL DEFAULT '',
  capacity INTEGER NOT NULL CHECK (capacity > 0),
  fee_yen INTEGER NOT NULL DEFAULT 0 CHECK (fee_yen >= 0),
  payment_note TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','open','closed','cancelled')),
  waitlist_enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX events_status_starts ON events(status, starts_at);

CREATE TABLE registrations (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id),
  seq INTEGER NOT NULL,             -- 申込み順（キャンセル待ちの繰り上げ順）
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  level TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('confirmed','waitlisted','cancelled')),
  manage_token TEXT NOT NULL UNIQUE,
  cancelled_by TEXT,                -- 'participant' | 'organizer'
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  cancelled_at TEXT
);
CREATE INDEX registrations_event_status ON registrations(event_id, status, seq);
-- 同じイベントに同じメールで二重に申し込めない（キャンセル済みは除く）
CREATE UNIQUE INDEX registrations_active_email ON registrations(event_id, email) WHERE status <> 'cancelled';
