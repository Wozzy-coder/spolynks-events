-- 参加費の支払い方法。card：申込みのときにカード払い（Stripe）/ onsite：当日、会場で支払う（サイトでは決済しない）
ALTER TABLE events ADD COLUMN payment_method TEXT NOT NULL DEFAULT 'card' CHECK (payment_method IN ('card','onsite'));
