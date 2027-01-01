// D1 の読み書き
import { randomId, nowJst } from './util.js';

const COUNTS = `
  (SELECT COUNT(*) FROM registrations r WHERE r.event_id = e.id AND r.status = 'confirmed') AS confirmed_count,
  (SELECT COUNT(*) FROM registrations r WHERE r.event_id = e.id AND r.status = 'waitlisted') AS waitlisted_count,
  (SELECT COUNT(*) FROM registrations r WHERE r.event_id = e.id AND r.status = 'confirmed' AND r.approval = 'pending') AS pending_count,
  (SELECT version FROM event_images i WHERE i.event_id = e.id) AS image_version`;

export async function listPublicEvents(db, now = nowJst()) {
  const { results } = await db
    .prepare(`SELECT e.*, ${COUNTS} FROM events e WHERE e.status IN ('open','closed') AND e.visibility = 'public' AND COALESCE(e.ends_at, e.starts_at) >= ? ORDER BY e.starts_at`)
    .bind(now)
    .all();
  return results;
}

export async function listAllEvents(db) {
  const { results } = await db.prepare(`SELECT e.*, ${COUNTS} FROM events e ORDER BY e.starts_at DESC`).all();
  return results;
}

export async function getEvent(db, id) {
  return db.prepare(`SELECT e.*, ${COUNTS} FROM events e WHERE e.id = ?`).bind(id).first();
}

export const EVENT_FIELDS = ['title', 'starts_at', 'ends_at', 'apply_deadline', 'venue_name', 'venue_address', 'venue_url', 'level', 'capacity', 'fee_yen', 'description', 'status', 'waitlist_enabled', 'visibility', 'approval_required', 'onsite_enabled', 'onsite_fee_yen'];

export async function createEvent(db, data) {
  const id = randomId(8);
  const cols = EVENT_FIELDS;
  await db
    .prepare(`INSERT INTO events (id, ${cols.join(', ')}) VALUES (?, ${cols.map(() => '?').join(', ')})`)
    .bind(id, ...cols.map((c) => data[c]))
    .run();
  return id;
}

/** 参加者が作るイベント。管理用リンクのトークンを作って返す */
export async function createHostEvent(db, data, host) {
  const id = randomId(8);
  const token = randomId(24);
  const cols = EVENT_FIELDS;
  await db
    .prepare(
      `INSERT INTO events (id, ${cols.join(', ')}, created_by, host_name, host_email, host_token)
       VALUES (?, ${cols.map(() => '?').join(', ')}, 'host', ?, ?, ?)`,
    )
    .bind(id, ...cols.map((c) => data[c]), host.host_name, host.host_email, token)
    .run();
  return { id, token };
}

export async function getEventByHostToken(db, token) {
  if (!token || token.length < 20) return null;
  return db.prepare(`SELECT e.*, ${COUNTS} FROM events e WHERE e.host_token = ?`).bind(token).first();
}

export async function updateEvent(db, id, data) {
  const cols = EVENT_FIELDS;
  await db
    .prepare(`UPDATE events SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`)
    .bind(...cols.map((c) => data[c]), id)
    .run();
  // 定員を増やしたらキャンセル待ちを繰り上げる
  const before = await db.prepare(`SELECT id FROM registrations WHERE event_id = ? AND status = 'waitlisted'`).bind(id).all();
  if (!before.results.length) return { promoted: [] };
  await db.batch(promoteStatements(db, id, data.capacity));
  const waitIds = new Set(before.results.map((r) => r.id));
  const { results } = await db.prepare(`SELECT * FROM registrations WHERE event_id = ? AND status = 'confirmed'`).bind(id).all();
  return { promoted: results.filter((r) => waitIds.has(r.id)) };
}

/**
 * 申込み。定員内なら confirmed、超えたら waitlisted（キャンセル待ちが無効なら入れない）。
 * 承認制のイベントでは approval = 'pending'（席は取っておき、主催者が承認したら参加確定）。
 * 1つの INSERT で数えて決めるので、同時に申し込まれても定員を超えない。
 * pay: カード払い { method: 'card', amount, holdUntil }（定員内なら支払い待ちで席を hold_until まで取っておく）
 *      現地払い { method: 'onsite', amount }（支払いはサイトで扱わず、当日払う額だけ覚えておく）
 * 返り値: { ok:true, registration } / { ok:false, reason:'duplicate'|'full'|'gone' }
 */
export async function register(db, event, p, pay = null) {
  const id = randomId(12);
  const token = randomId(24);
  let res;
  try {
    res = await db
      .prepare(
        `INSERT INTO registrations (id, event_id, seq, name, email, phone, level, note, status, manage_token, pay_state, amount_yen, hold_until, approval, pay_method)
         SELECT ?1, e.id,
           (SELECT COALESCE(MAX(seq), 0) + 1 FROM registrations WHERE event_id = e.id),
           ?2, ?3, ?4, ?5, ?6,
           CASE WHEN (SELECT COUNT(*) FROM registrations WHERE event_id = e.id AND status = 'confirmed') < e.capacity
                THEN 'confirmed' ELSE 'waitlisted' END,
           ?7,
           CASE WHEN ?11 = 'card' THEN 'unpaid' ELSE NULL END,
           COALESCE(?9, 0),
           CASE WHEN ?11 = 'card' AND (SELECT COUNT(*) FROM registrations WHERE event_id = e.id AND status = 'confirmed') < e.capacity
                THEN ?10 ELSE NULL END,
           CASE WHEN e.approval_required = 1 THEN 'pending' ELSE NULL END,
           ?11
         FROM events e
         WHERE e.id = ?8 AND e.status = 'open'
           AND (e.waitlist_enabled = 1 OR (SELECT COUNT(*) FROM registrations WHERE event_id = e.id AND status = 'confirmed') < e.capacity)`,
      )
      .bind(id, p.name, p.email, p.phone, p.level, p.note, token, event.id, pay ? pay.amount : null, pay?.holdUntil ?? null, pay ? pay.method || 'card' : null)
      .run();
  } catch (e) {
    if (/UNIQUE/i.test(String(e?.message || e))) return { ok: false, reason: 'duplicate' };
    throw e;
  }
  if (!res.meta.changes) {
    const fresh = await getEvent(db, event.id);
    return { ok: false, reason: fresh && fresh.status === 'open' ? 'full' : 'gone' };
  }
  return { ok: true, registration: await getRegistrationByToken(db, token) };
}

/** 主催者が手動で参加者を足す。状態（参加確定・キャンセル待ち）と払い方は主催者が選ぶ。メールアドレスが同じ申込みがあれば { ok: false } */
export async function addManualRegistration(db, eventId, p) {
  const id = randomId(12);
  try {
    await db
      .prepare(
        `INSERT INTO registrations (id, event_id, seq, name, email, phone, level, note, status, manage_token, amount_yen, pay_method, pay_state, paid_at, source)
         VALUES (?1, ?2, (SELECT COALESCE(MAX(seq), 0) + 1 FROM registrations WHERE event_id = ?2), ?3, ?4, ?5, '', ?6, ?7, ?8, ?9, ?10, ?11,
                 CASE WHEN ?11 = 'paid' THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') END, 'manual')`,
      )
      .bind(id, eventId, p.name, p.email, p.phone, p.note, p.status, randomId(24), p.amount, p.pay_method, p.pay_state || null)
      .run();
  } catch (e) {
    if (/UNIQUE/i.test(String(e?.message || e))) return { ok: false, reason: 'duplicate' };
    throw e;
  }
  return { ok: true, id };
}

/** 主催者が参加者を直す：名前・連絡先・連絡事項（備考）。pay を渡すと払い方も（手動で追加した人だけ）。メールアドレスが同じ申込みがあれば { ok: false } */
export async function updateRegistration(db, id, p, pay = null) {
  try {
    await db.prepare('UPDATE registrations SET name = ?2, email = ?3, phone = ?4, note = ?5 WHERE id = ?1').bind(id, p.name, p.email, p.phone, p.note).run();
    if (pay)
      await db
        .prepare(
          `UPDATE registrations SET pay_method = ?2, pay_state = ?3, amount_yen = ?4,
             paid_at = CASE WHEN ?3 = 'paid' THEN COALESCE(paid_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')) END
           WHERE id = ?1 AND source = 'manual'`,
        )
        .bind(id, pay.pay_method, pay.pay_state, pay.amount)
        .run();
  } catch (e) {
    if (/UNIQUE/i.test(String(e?.message || e))) return { ok: false, reason: 'duplicate' };
    throw e;
  }
  return { ok: true };
}

export async function getRegistrationByToken(db, token) {
  if (!token || token.length < 20) return null;
  return db.prepare('SELECT * FROM registrations WHERE manage_token = ?').bind(token).first();
}

export async function listRegistrations(db, eventId) {
  const { results } = await db
    .prepare(
      `SELECT * FROM registrations WHERE event_id = ?
       ORDER BY CASE status WHEN 'confirmed' THEN 0 WHEN 'waitlisted' THEN 1 ELSE 2 END, seq`,
    )
    .bind(eventId)
    .all();
  return results;
}

const PROMOTED_HOLD_MS = 12 * 3600 * 1000; // 有料イベントで繰り上がった人の支払い期限（stripe.js の HOLD_PROMOTED_HOURS）

/** 空きがあれば、キャンセル待ちを申込み順に繰り上げる文。支払いが要る人は支払い待ちにして期限をつける */
function promoteStatements(db, eventId, capacity) {
  // 繰り上げは最大で定員ぶん。1文ずつ「空きがあれば先頭を1人」繰り上げる。
  const hold = new Date(Date.now() + PROMOTED_HOLD_MS).toISOString();
  const stmt = db.prepare(
    `UPDATE registrations SET status = 'confirmed', hold_until = CASE WHEN pay_state = 'unpaid' THEN ?2 ELSE hold_until END
     WHERE id = (SELECT id FROM registrations WHERE event_id = ?1 AND status = 'waitlisted' ORDER BY seq LIMIT 1)
       AND (SELECT COUNT(*) FROM registrations WHERE event_id = ?1 AND status = 'confirmed')
           < (SELECT capacity FROM events WHERE id = ?1)`,
  );
  const n = Math.max(1, Math.min(Number(capacity) || 1, 100));
  return Array.from({ length: n }, () => stmt.bind(eventId, hold));
}

/**
 * 申込みを取り消し、空いた枠にキャンセル待ちを繰り上げる（まとめて1つのトランザクション）。
 * decline: 承認制で見送る（承認待ちの申込みだけ。by = 'system' は承認の期限切れ）
 * 返り値: { changed, promoted: 繰り上がった申込み（いなければ空配列） }
 */
export async function cancelRegistration(db, reg, by, { decline = false } = {}) {
  const before = await db.prepare(`SELECT id FROM registrations WHERE event_id = ? AND status = 'waitlisted'`).bind(reg.event_id).all();
  const ev = await db.prepare('SELECT capacity FROM events WHERE id = ?').bind(reg.event_id).first();
  const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ','now')`;
  let guard = '';
  // 期限切れ（by = 'system'）は、その間に支払い・承認が済んでいたら取り消さない
  if (decline) guard = ` AND approval = 'pending'${by === 'system' ? ` AND authorized_until < ${NOW}` : ''}`;
  else if (by === 'system') guard = ` AND pay_state = 'unpaid' AND authorized_until IS NULL AND hold_until < ${NOW}`;
  const results = await db.batch([
    db
      .prepare(
        `UPDATE registrations SET status = 'cancelled', cancelled_by = ?, cancelled_at = ${NOW}, hold_until = NULL, authorized_until = NULL${decline ? `, approval = 'declined'` : ''}
         WHERE id = ? AND status <> 'cancelled'${guard}`,
      )
      .bind(by, reg.id),
    ...promoteStatements(db, reg.event_id, ev?.capacity),
  ]);
  if (!results[0].meta.changes) return { changed: false, promoted: [] };
  const waitIds = new Set(before.results.map((r) => r.id));
  const { results: now } = await db
    .prepare(`SELECT * FROM registrations WHERE event_id = ? AND status = 'confirmed'`)
    .bind(reg.event_id)
    .all();
  return { changed: true, promoted: now.filter((r) => waitIds.has(r.id)) };
}

/* ---------- 支払い ---------- */

export const getRegistration = (db, id) => db.prepare('SELECT * FROM registrations WHERE id = ?').bind(id).first();

/** 支払い画面を作ったら覚えておく。席は支払い画面が閉じるまで取っておく */
export async function setCheckoutSession(db, regId, sessionId, holdAtLeast) {
  await db
    .prepare(
      `UPDATE registrations SET stripe_session_id = ?2,
         hold_until = CASE WHEN hold_until IS NULL OR hold_until < ?3 THEN ?3 ELSE hold_until END
       WHERE id = ?1 AND status = 'confirmed' AND pay_state = 'unpaid'`,
    )
    .bind(regId, sessionId, holdAtLeast)
    .run();
}

/** 支払い済みにする。支払い待ちの申込みだけが変わる（変わったら true） */
export async function markPaid(db, regId, { sessionId, paymentIntent, amount }) {
  const r = await db
    .prepare(
      `UPDATE registrations SET pay_state = 'paid', amount_yen = ?4, stripe_session_id = ?2, stripe_payment_intent = ?3,
         paid_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), hold_until = NULL, authorized_until = NULL
       WHERE id = ?1 AND status = 'confirmed' AND pay_state = 'unpaid' AND authorized_until IS NULL`,
    )
    .bind(regId, sessionId, paymentIntent, amount)
    .run();
  return r.meta.changes > 0;
}

/** カードを仮押さえした（承認制）。席は承認か期限（until）まで取っておく。変わったら true */
export async function markAuthorized(db, regId, { sessionId, paymentIntent, amount, until }) {
  const r = await db
    .prepare(
      `UPDATE registrations SET amount_yen = ?4, stripe_session_id = ?2, stripe_payment_intent = ?3, authorized_until = ?5, hold_until = NULL
       WHERE id = ?1 AND status = 'confirmed' AND pay_state = 'unpaid' AND authorized_until IS NULL`,
    )
    .bind(regId, sessionId, paymentIntent, amount, until)
    .run();
  return r.meta.changes > 0;
}

/** 承認する。captured: 仮押さえを引き落とした（支払い済みにする）。変わったら true */
export async function approveRegistration(db, regId, { captured = false } = {}) {
  const r = await db
    .prepare(
      `UPDATE registrations SET approval = 'approved'${
        captured ? `, pay_state = 'paid', paid_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), authorized_until = NULL` : ''
      } WHERE id = ?1 AND status <> 'cancelled' AND approval = 'pending'`,
    )
    .bind(regId)
    .run();
  return r.meta.changes > 0;
}


/** 承認の期限を過ぎた承認待ち（カードを仮押さえ中）の申込み */
export async function listExpiredApprovals(db, eventId = null) {
  const { results } = await db
    .prepare(
      `SELECT * FROM registrations WHERE status <> 'cancelled' AND approval = 'pending'
         AND authorized_until < strftime('%Y-%m-%dT%H:%M:%fZ','now') AND (?1 IS NULL OR event_id = ?1)
       ORDER BY authorized_until LIMIT 50`,
    )
    .bind(eventId)
    .all();
  return results;
}

/** 決済手数料を記録する */
export async function setFee(db, regId, fee) {
  await db.prepare(`UPDATE registrations SET fee_yen = ?2 WHERE id = ?1`).bind(regId, fee).run();
}

/** 返金を記録する（refund_yen は返した合計） */
export async function markRefunded(db, regId, total) {
  await db.prepare(`UPDATE registrations SET pay_state = 'refunded', refund_yen = ?2 WHERE id = ?1`).bind(regId, total).run();
}

/** 支払い期限を過ぎた申込み（eventId を渡すとそのイベントだけ） */
export async function listExpiredHolds(db, eventId = null) {
  const { results } = await db
    .prepare(
      `SELECT * FROM registrations WHERE status = 'confirmed' AND pay_state = 'unpaid'
         AND hold_until < strftime('%Y-%m-%dT%H:%M:%fZ','now') AND (?1 IS NULL OR event_id = ?1)
       ORDER BY hold_until LIMIT 50`,
    )
    .bind(eventId)
    .all();
  return results;
}

/**
 * イベントを消す（写真と、取り消し済みの申込みもいっしょに消す）。
 * 取り消していない申込みが1件でもあれば何もせず false を返す。
 */
export async function deleteEvent(db, eventId) {
  const noActive = `NOT EXISTS (SELECT 1 FROM registrations WHERE event_id = ?1 AND status <> 'cancelled')`;
  const results = await db.batch([
    db.prepare(`DELETE FROM event_images WHERE event_id = ?1 AND ${noActive}`).bind(eventId),
    db.prepare(`DELETE FROM registrations WHERE event_id = ?1 AND ${noActive}`).bind(eventId),
    db.prepare(`DELETE FROM events WHERE id = ?1 AND ${noActive}`).bind(eventId),
  ]);
  return results[2].meta.changes > 0;
}

/* ---------- 写真 ---------- */

export const IMAGE_MAX_BYTES = 1_900_000; // D1 の1値の上限（2MB）より少し下

/** 中身の先頭から画像の種類を判定する（拡張子や申告された種類は信用しない） */
export function sniffImage(bytes) {
  const b = bytes;
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length > 12 && String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP') return 'image/webp';
  return null;
}

export async function saveImage(db, eventId, contentType, bytes) {
  await db
    .prepare(
      `INSERT INTO event_images (event_id, content_type, data, version) VALUES (?, ?, ?, ?)
       ON CONFLICT(event_id) DO UPDATE SET content_type = excluded.content_type, data = excluded.data, version = excluded.version,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    )
    .bind(eventId, contentType, bytes, randomId(8))
    .run();
}

export async function deleteImage(db, eventId) {
  await db.prepare('DELETE FROM event_images WHERE event_id = ?').bind(eventId).run();
}

export async function getImage(db, eventId) {
  return db.prepare('SELECT content_type, data, version FROM event_images WHERE event_id = ?').bind(eventId).first();
}

// ---- 予約できる施設 ----
export const FACILITY_FIELDS = ['name', 'url', 'sports', 'place', 'address', 'station', 'price', 'rental', 'rental_fee', 'lat', 'lng'];

const parseFacility = (f) => {
  if (!f) return f;
  let sports = [];
  try { sports = JSON.parse(f.sports || '[]'); } catch {}
  return { ...f, sports: Array.isArray(sports) ? sports : [] };
};
const facilityRow = (data) => FACILITY_FIELDS.map((c) => (c === 'sports' ? JSON.stringify(data.sports || []) : data[c] ?? null));

export async function listFacilities(db) {
  const { results } = await db.prepare('SELECT * FROM facilities ORDER BY name COLLATE NOCASE, id').all();
  return results.map(parseFacility);
}

export async function getFacility(db, id) {
  return parseFacility(await db.prepare('SELECT * FROM facilities WHERE id = ?').bind(id).first());
}

export async function createFacility(db, data) {
  const id = randomId(8);
  await db
    .prepare(`INSERT INTO facilities (id, ${FACILITY_FIELDS.join(', ')}) VALUES (?, ${FACILITY_FIELDS.map(() => '?').join(', ')})`)
    .bind(id, ...facilityRow(data))
    .run();
  return id;
}

export async function updateFacility(db, id, data) {
  await db
    .prepare(`UPDATE facilities SET ${FACILITY_FIELDS.map((c) => `${c} = ?`).join(', ')}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`)
    .bind(...facilityRow(data), id)
    .run();
}

export async function deleteFacility(db, id) {
  await db.prepare('DELETE FROM facilities WHERE id = ?').bind(id).run();
}

/** 位置だけを入れる（主催者の画面で、Google から位置をまとめて設定するとき） */
export async function setFacilityLocation(db, id, lat, lng) {
  await db.prepare("UPDATE facilities SET lat = ?, lng = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").bind(lat, lng, id).run();
}

/* ---------- コートの予約の記録 ---------- */

export const BOOKING_FIELDS = ['facility_id', 'facility_name', 'date', 'start_time', 'end_time', 'amount_yen', 'event_id', 'note', 'court_type', 'courts'];

/** 記録の一覧（日時の順）。使うイベントの名前もつける */
export async function listBookings(db) {
  const { results } = await db
    .prepare('SELECT b.*, e.title AS event_title FROM court_bookings b LEFT JOIN events e ON e.id = b.event_id ORDER BY b.date, b.start_time, b.created_at')
    .all();
  return results;
}

export async function listEventBookings(db, eventId) {
  const { results } = await db.prepare('SELECT * FROM court_bookings WHERE event_id = ? ORDER BY date, start_time').bind(eventId).all();
  return results;
}

export async function getBooking(db, id) {
  return db.prepare('SELECT * FROM court_bookings WHERE id = ?').bind(id).first();
}

export async function createBooking(db, data) {
  const id = randomId(8);
  await db
    .prepare(`INSERT INTO court_bookings (id, ${BOOKING_FIELDS.join(', ')}) VALUES (?, ${BOOKING_FIELDS.map(() => '?').join(', ')})`)
    .bind(id, ...BOOKING_FIELDS.map((k) => data[k] ?? null))
    .run();
  return id;
}

export async function updateBooking(db, id, data) {
  await db
    .prepare(`UPDATE court_bookings SET ${BOOKING_FIELDS.map((c) => `${c} = ?`).join(', ')}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`)
    .bind(...BOOKING_FIELDS.map((k) => data[k] ?? null), id)
    .run();
}

export async function deleteBooking(db, id) {
  await db.prepare('DELETE FROM court_bookings WHERE id = ?').bind(id).run();
}
