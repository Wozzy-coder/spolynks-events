-- 公開範囲。public：Spolynks のイベント一覧に載せる / private：一覧に出さず、URL を知っている人だけが開ける
ALTER TABLE events ADD COLUMN visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','private'));
