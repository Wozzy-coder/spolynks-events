-- 現地払い：基本は事前のカード払いで、イベントごとに「当日、会場で払う」も選べるようにする。金額はそれぞれ決められる。
ALTER TABLE events ADD COLUMN onsite_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE events ADD COLUMN onsite_fee_yen INTEGER NOT NULL DEFAULT 0 CHECK (onsite_fee_yen >= 0);
-- 申込みで選んだ払い方：'card'（事前のカード払い）| 'onsite'（当日、会場で払う）| NULL（支払いなし・これまでの申込み）
-- 現地払いは pay_state を NULL のままにし、amount_yen に当日払う額を入れる
ALTER TABLE registrations ADD COLUMN pay_method TEXT CHECK (pay_method IN ('card','onsite'));
