-- コートの予約の記録：コートの種類（施設の料金の見出し）と面数。金額を時間から計算するのに使う
ALTER TABLE court_bookings ADD COLUMN court_type TEXT NOT NULL DEFAULT '';
ALTER TABLE court_bookings ADD COLUMN courts INTEGER NOT NULL DEFAULT 1 CHECK (courts >= 1);
