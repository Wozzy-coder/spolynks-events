-- 主催者が手動で追加した参加者（source = 'manual'）。連絡先は任意なので、メールアドレスが空の申込みは
-- 同じイベントでの重複チェック（メールアドレスごとに1件）から外す
ALTER TABLE registrations ADD COLUMN source TEXT CHECK (source IN ('manual'));
DROP INDEX registrations_active_email;
CREATE UNIQUE INDEX registrations_active_email ON registrations(event_id, email) WHERE status <> 'cancelled' AND email <> '';
