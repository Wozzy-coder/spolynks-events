-- 参加費のカード払い（Stripe Checkout）。Spolynks 主催の有料イベントだけで使う。
-- pay_state: NULL（支払いなし）| 'unpaid'（支払い待ち）| 'paid'（支払い済み）| 'refunded'（全額または一部を返金済み）
-- 支払い待ちの人は status = 'confirmed' のまま席を取っておき、hold_until を過ぎたら取り消して次の人に回す。
ALTER TABLE registrations ADD COLUMN pay_state TEXT CHECK (pay_state IN ('unpaid','paid','refunded'));
ALTER TABLE registrations ADD COLUMN amount_yen INTEGER NOT NULL DEFAULT 0;
ALTER TABLE registrations ADD COLUMN refund_yen INTEGER NOT NULL DEFAULT 0;
ALTER TABLE registrations ADD COLUMN fee_yen INTEGER NOT NULL DEFAULT 0;      -- Stripe の決済手数料（参加者が取り消したときは返金額から引く）
ALTER TABLE registrations ADD COLUMN hold_until TEXT;
ALTER TABLE registrations ADD COLUMN stripe_session_id TEXT;
ALTER TABLE registrations ADD COLUMN stripe_payment_intent TEXT;
ALTER TABLE registrations ADD COLUMN paid_at TEXT;
CREATE INDEX registrations_hold ON registrations(hold_until) WHERE hold_until IS NOT NULL;
