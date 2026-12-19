-- イベントの写真（カバー画像）。1イベント1枚。画面で縮小してから送るので数百KB程度。
CREATE TABLE event_images (
  event_id TEXT PRIMARY KEY REFERENCES events(id),
  content_type TEXT NOT NULL CHECK (content_type IN ('image/jpeg','image/png','image/webp')),
  data BLOB NOT NULL,
  version TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
