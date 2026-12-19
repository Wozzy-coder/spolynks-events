-- 参加者が作るイベント。作った人（ホスト）の連絡先と、管理用リンクのトークンを持つ。
-- created_by: 'organizer'（主催者画面で作成）| 'host'（参加者が /new で作成）
ALTER TABLE events ADD COLUMN created_by TEXT NOT NULL DEFAULT 'organizer';
ALTER TABLE events ADD COLUMN host_name TEXT NOT NULL DEFAULT '';
ALTER TABLE events ADD COLUMN host_email TEXT NOT NULL DEFAULT '';
ALTER TABLE events ADD COLUMN host_token TEXT;
CREATE UNIQUE INDEX events_host_token ON events(host_token) WHERE host_token IS NOT NULL;
