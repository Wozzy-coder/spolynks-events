// 参加費のカード払い（Stripe Checkout）と返金、キャンセル規定。
// 秘密 STRIPE_SECRET_KEY があるときだけ使う。Spolynk Spot 主催（主催者画面で作成）の有料イベントだけが対象で、
// 参加者が作るイベント（created_by = 'host'）は Stripe Connect をつなぐまで無料のまま。
import { hmac, safeEqual, fmtDateTime } from './util.js';

const API = 'https://api.stripe.com/v1';
export const HOLD_NEW_MIN = 35; // 申し込んだ人の席を取っておく時間（Stripe の支払い画面は最短30分で閉じる）
export const HOLD_PROMOTED_HOURS = 12; // キャンセル待ちから繰り上がった人の支払い期限

export const stripeOn = (env) => !!env.STRIPE_SECRET_KEY;
/** このイベントの申込みでカード払いを求めるか */
export const needsPayment = (env, e) => stripeOn(env) && e.created_by !== 'host' && Number(e.fee_yen) > 0;

/** 現地払いを選べるか（Spolynk Spot 主催の有料イベントで、主催者がオンにしたとき） */
export const onsiteAllowed = (e) => !!e.onsite_enabled && e.created_by !== 'host' && (Number(e.fee_yen) > 0 || Number(e.onsite_fee_yen) > 0);
/** 「オンライン決済と現地払い」のとき、現地払いはオンライン決済と同じ金額から、この額まで高くできる */
export const ONSITE_MAX_EXTRA = 500;
/** 支払い方法：online（オンライン決済のみ。0円なら無料）／both（オンライン決済と現地払い）／onsite（現地払いのみ） */
export const payMode = (e) => (!e?.onsite_enabled ? 'online' : Number(e.fee_yen) > 0 ? 'both' : 'onsite');

export const isoIn = (ms) => new Date(Date.now() + ms).toISOString();

/** { a: { b: 1 } } → a[b]=1 の形にする（Stripe の API はフォーム形式で受け取る） */
function encode(obj, prefix = '', out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === 'object') encode(v, key, out);
    else out.append(key, String(v));
  }
  return out;
}

async function api(env, method, path, params, idempotencyKey) {
  const headers = { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}` };
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  let body;
  if (params) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    body = encode(params).toString();
  }
  const r = await fetch(`${API}${path}`, { method, headers, body });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    // 理由をログに残す（メールアドレスは伏せる）
    const e = data?.error || {};
    const why = String(e.message || '').replace(/[^\s@]+@[^\s@]+/g, '<email>').slice(0, 300);
    const err = new Error(`stripe ${r.status}: ${e.code || e.type || 'error'}${e.param ? ` param=${e.param}` : ''}${why ? ` ${why}` : ''}`);
    err.status = r.status;
    err.code = data?.error?.code;
    throw err;
  }
  return data;
}

/** 支払い画面（Checkout Session）を作る。expiresAt は秒（UNIX 時刻） */
export function createCheckout(env, base, e, reg, expiresAt) {
  // 承認制のイベント（まだ承認していない人）は、カードを仮押さえするだけにして、承認したときに引き落とす
  const hold = needsApproval(e, reg);
  return api(env, 'POST', '/checkout/sessions', {
    mode: 'payment',
    locale: 'ja',
    customer_email: reg.email,
    client_reference_id: reg.id,
    allow_promotion_codes: 'true',
    // 支払い方法は Stripe のダッシュボード（設定 → 決済手段）で決める。今の API では payment_method_types を使えない。
    // コンビニ払いなどは支払いまで日数がかかり席を取っておく時間を過ぎるので、ダッシュボードでカード（Apple Pay・Google Pay）だけにしておく。
    // もし期限切れのあとに払われても、finishPaid で全額返金する。
    expires_at: expiresAt,
    line_items: { 0: { quantity: 1, price_data: { currency: 'jpy', unit_amount: reg.amount_yen, product_data: { name: `${e.title}（${fmtDateTime(e.starts_at)}）` } } } },
    metadata: { registration_id: reg.id, event_id: e.id },
    payment_intent_data: { metadata: { registration_id: reg.id, event_id: e.id }, description: e.title, ...(hold ? { capture_method: 'manual' } : {}) },
    success_url: `${base}/r/${reg.manage_token}?paid=1&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${base}/r/${reg.manage_token}`,
  });
}

/** 承認がまだの申込みか（承認制のイベントで、承認していない人） */
export const needsApproval = (e, reg) => !!e.approval_required && reg.approval !== 'approved';

export const getSession = (env, id) => api(env, 'GET', `/checkout/sessions/${encodeURIComponent(id)}`);

export const FEE_RATE_FALLBACK = 0.036; // 手数料が Stripe から取れないときの見込み（国内カード 3.6%）

/** 支払いにかかった Stripe の決済手数料（円）。取れなければ null */
export async function getFee(env, paymentIntent) {
  if (!paymentIntent) return null;
  try {
    const pi = await api(env, 'GET', `/payment_intents/${encodeURIComponent(paymentIntent)}?expand%5B%5D=latest_charge.balance_transaction`);
    const fee = pi?.latest_charge?.balance_transaction?.fee;
    return Number.isInteger(fee) ? fee : null;
  } catch {
    return null;
  }
}

/**
 * 支払い画面で払われたか・仮押さえされたかを PaymentIntent で確かめる。
 * 返り値: { status, captureBefore }（captureBefore は引き落とせる期限の UNIX 秒。分からなければ null）
 */
export async function getIntent(env, paymentIntent) {
  const pi = await api(env, 'GET', `/payment_intents/${encodeURIComponent(paymentIntent)}?expand%5B%5D=latest_charge`);
  const cb = pi?.latest_charge?.payment_method_details?.card?.capture_before;
  return { status: pi?.status, amount: pi?.amount_capturable || pi?.amount, captureBefore: Number.isInteger(cb) ? cb : null };
}

/** 仮押さえした額を引き落とす（承認したとき） */
export const capture = (env, paymentIntent) =>
  api(env, 'POST', `/payment_intents/${encodeURIComponent(paymentIntent)}/capture`, {});

/** 仮押さえを外す（見送ったとき・取り消したとき）。請求も手数料もかからない。すでに外れていれば何もしない */
export async function releaseHold(env, paymentIntent) {
  try {
    await api(env, 'POST', `/payment_intents/${encodeURIComponent(paymentIntent)}/cancel`, {});
  } catch (err) {
    // すでに取り消し済み（期限切れで Stripe が外した等）なら外れている
    if (err.code === 'payment_intent_unexpected_state') {
      const pi = await getIntent(env, paymentIntent).catch(() => null);
      if (pi?.status === 'canceled') return;
    }
    throw err;
  }
}

/** 仮押さえの期限（日本の円のカードは最長30日、ほかは7日ほど）。Stripe が教えてくれなければ6日とする */
export const AUTH_FALLBACK_DAYS = 6;
const AUTH_MARGIN_MS = 3 * 3600 * 1000; // 期限ぎりぎりを避ける

/** 承認を待てる期限（UTC ISO）：仮押さえの期限の少し前か、開始時刻の早いほう */
export function approvalDeadline(e, captureBefore, now = Date.now()) {
  const byCard = captureBefore ? captureBefore * 1000 - AUTH_MARGIN_MS : now + AUTH_FALLBACK_DAYS * 86400 * 1000;
  const start = Date.parse(`${e.starts_at}:00+09:00`);
  return new Date(Math.max(now, Math.min(byCard, Number.isFinite(start) ? start : byCard))).toISOString();
}

/** 開いている支払い画面を閉じる。閉じられなかったら（支払い済みなど）そのときの Session を返す */
export async function expireSession(env, id) {
  try {
    await api(env, 'POST', `/checkout/sessions/${encodeURIComponent(id)}/expire`, {});
    return null;
  } catch {
    try {
      return await getSession(env, id);
    } catch {
      return null;
    }
  }
}

/** 返金。同じ申込み・同じ額なら何度呼んでも1回だけ返金される */
export function refund(env, reg, amount, reason) {
  return api(
    env,
    'POST',
    '/refunds',
    { payment_intent: reg.stripe_payment_intent, amount, metadata: { registration_id: reg.id, reason } },
    `refund-${reg.id}-${amount}`,
  );
}

/** Webhook の署名を確かめる（Stripe-Signature: t=...,v1=...）。5分より古いものは受けない */
export async function verifyWebhook(env, raw, header, now = Date.now()) {
  if (!env.STRIPE_WEBHOOK_SECRET || !header) return false;
  const parts = {};
  const sigs = [];
  for (const p of String(header).split(',')) {
    const i = p.indexOf('=');
    if (i < 0) continue;
    const k = p.slice(0, i).trim(), v = p.slice(i + 1).trim();
    if (k === 'v1') sigs.push(v);
    else parts[k] = v;
  }
  const t = Number(parts.t);
  if (!Number.isFinite(t) || Math.abs(now / 1000 - t) > 300) return false;
  const expected = await hmac(env.STRIPE_WEBHOOK_SECRET, `${t}.${raw}`);
  for (const s of sigs) if (await safeEqual(s, expected)) return true;
  return false;
}

/* ---------- キャンセル規定 ---------- */

function addDays(date, n) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** 全額返金の締切（開催日の3日前 23:59、日本時間 'YYYY-MM-DDTHH:MM'） */
export const fullRefundUntil = (e) => `${addDays(e.starts_at.slice(0, 10), -3)}T23:59`;
/** 50%返金の締切（開催日の前日 23:59） */
export const halfRefundUntil = (e) => `${addDays(e.starts_at.slice(0, 10), -1)}T23:59`;

/** 参加者が今キャンセルしたときの返金の割合（%）。開催日の当日は 0 */
export function refundRate(e, now) {
  if (now <= fullRefundUntil(e)) return 100;
  if (now <= halfRefundUntil(e)) return 50;
  return 0;
}

/** 参加者が取り消したときの返金額：お支払い額から決済手数料を引いた額 × 割合（円未満は切り捨て） */
export const refundAmount = (paid, fee, rate) => Math.max(0, Math.floor(((Number(paid) - Number(fee || 0)) * rate) / 100));

/** 手数料の見込み（Stripe から取れないとき） */
export const estimateFee = (paid) => Math.ceil(Number(paid) * FEE_RATE_FALLBACK);

/** 画面とメールに出すキャンセル規定（このイベントの日付入り） */
export function policyLines(e) {
  const md = (v) => fmtDateTime(v).replace(/ \d\d:\d\d$/, '');
  return [
    `${fmtDateTime(fullRefundUntil(e))} まで（開催日の3日前）：全額返金`,
    `${fmtDateTime(halfRefundUntil(e))} まで（開催日の前日）：50%返金`,
    `開催日の当日（${md(e.starts_at)}）・連絡なしの欠席：返金なし`,
    `参加者の都合による返金は、決済手数料（3.6%）を差し引いた額で計算します`,
    `主催者の都合で中止した場合：全額返金`,
  ];
}
