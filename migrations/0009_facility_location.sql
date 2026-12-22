-- 施設の位置（緯度・経度）。「予約する」で駅名や場所から近い施設（10km 以内）を探すために使う。NULL は未設定
ALTER TABLE facilities ADD COLUMN lat REAL;
ALTER TABLE facilities ADD COLUMN lng REAL;
