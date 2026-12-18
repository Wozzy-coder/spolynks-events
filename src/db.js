// D1 の読み書き
import { randomId, nowJst } from './util.js';

const COUNTS = `
  (SELECT COUNT(*) FROM registrations r WHERE r.event_id = e.id AND r.status = 'confirmed') AS confirmed_count,
  (SELECT COUNT(*) FROM registrations r WHERE r.event_id = e.id AND r.status = 'waitlisted') AS waitlisted_count`;

export async function listPublicEvents(db, now = nowJst()) {
  const { results } = await db
    .prepare(`SELECT e.*, ${COUNTS} FROM events e WHERE e.status IN ('open','closed') AND COALESCE(e.ends_at, e.starts_at) >= ? ORDER BY e.starts_at`)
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

export const EVENT_FIELDS = ['title', 'starts_at', 'ends_at', 'apply_deadline', 'venue_name', 'venue_address', 'venue_url', 'level', 'capacity', 'fee_yen', 'payment_note', 'description', 'status', 'waitlist_enabled'];

export async function createEvent(db, data) {
  const id = randomId(8);
  const cols = EVENT_FIELDS;
  await db
    .prepare(`INSERT INTO events (id, ${cols.join(', ')}) VALUES (?, ${cols.map(() => '?').join(', ')})`)
    .bind(id, ...cols.map((c) => data[c]))
    .run();
  return id;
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
 * 1つの INSERT で数えて決めるので、同時に申し込まれても定員を超えない。
 * 返り値: { ok:true, registration } / { ok:false, reason:'duplicate'|'full'|'gone' }
 */
export async function register(db, event, p) {
  const id = randomId(12);
  const token = randomId(24);
  let res;
  try {
    res = await db
      .prepare(
        `INSERT INTO registrations (id, event_id, seq, name, email, phone, level, note, status, manage_token)
         SELECT ?1, e.id,
           (SELECT COALESCE(MAX(seq), 0) + 1 FROM registrations WHERE event_id = e.id),
           ?2, ?3, ?4, ?5, ?6,
           CASE WHEN (SELECT COUNT(*) FROM registrations WHERE event_id = e.id AND status = 'confirmed') < e.capacity
                THEN 'confirmed' ELSE 'waitlisted' END,
           ?7
         FROM events e
         WHERE e.id = ?8 AND e.status = 'open'
           AND (e.waitlist_enabled = 1 OR (SELECT COUNT(*) FROM registrations WHERE event_id = e.id AND status = 'confirmed') < e.capacity)`,
      )
      .bind(id, p.name, p.email, p.phone, p.level, p.note, token, event.id)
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

/** 空きがあれば、キャンセル待ちを申込み順に繰り上げる文 */
function promoteStatements(db, eventId, capacity) {
  // 繰り上げは最大で定員ぶん。1文ずつ「空きがあれば先頭を1人」繰り上げる。
  const stmt = db.prepare(
    `UPDATE registrations SET status = 'confirmed'
     WHERE id = (SELECT id FROM registrations WHERE event_id = ?1 AND status = 'waitlisted' ORDER BY seq LIMIT 1)
       AND (SELECT COUNT(*) FROM registrations WHERE event_id = ?1 AND status = 'confirmed')
           < (SELECT capacity FROM events WHERE id = ?1)`,
  );
  const n = Math.max(1, Math.min(Number(capacity) || 1, 100));
  return Array.from({ length: n }, () => stmt.bind(eventId));
}

/**
 * 申込みを取り消し、空いた枠にキャンセル待ちを繰り上げる（まとめて1つのトランザクション）。
 * 返り値: 繰り上がった申込み（いなければ空配列）
 */
export async function cancelRegistration(db, reg, by) {
  const before = await db.prepare(`SELECT id FROM registrations WHERE event_id = ? AND status = 'waitlisted'`).bind(reg.event_id).all();
  const ev = await db.prepare('SELECT capacity FROM events WHERE id = ?').bind(reg.event_id).first();
  const results = await db.batch([
    db
      .prepare(`UPDATE registrations SET status = 'cancelled', cancelled_by = ?, cancelled_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND status <> 'cancelled'`)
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
