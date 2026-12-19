-- 承認制：主催者が承認した申込みだけ参加確定にする。
-- 有料イベントは申込みのときにカードを仮押さえ（Stripe の manual capture）し、承認したときに引き落とす。見送ったら押さえを外す（請求も手数料もなし）。
ALTER TABLE events ADD COLUMN approval_required INTEGER NOT NULL DEFAULT 0;
-- approval: NULL（承認制でない）| 'pending'（承認待ち）| 'approved' | 'declined'
-- 承認待ちの人は status = 'confirmed' のまま席を取っておく
ALTER TABLE registrations ADD COLUMN approval TEXT CHECK (approval IN ('pending','approved','declined'));
-- カードの仮押さえを引き落とせる期限（UTC）。これまでに承認しなければ自動で見送る
ALTER TABLE registrations ADD COLUMN authorized_until TEXT;
CREATE INDEX registrations_auth ON registrations(authorized_until) WHERE authorized_until IS NOT NULL;
