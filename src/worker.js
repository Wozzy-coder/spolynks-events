// Spolynk Spot（イベント予約）（主催者と参加者をつなぐ申込み受付）。
// 参加費は、Spolynk Spot 主催の有料イベントだけ Stripe Checkout でカード払い（stripe.js）。
import * as db from './db.js';
import * as pay from './stripe.js';
import * as v from './views.js';
import * as rv from './reserve-views.js';
import { parsePrice, matchFacility } from './court-price.js';
import { sendMail, mailReady } from './mail.js';
import { serveStatic } from './static.js';
import { EMAIL_RE, normEmail, clean, oneLine, nowJst, isLocalDateTime, safeEqual, hmac, getCookie, csvCell } from './util.js';

const SESSION_COOKIE = 'se_admin';
// イベントを作った人のブラウザに、管理用リンクのトークンを覚えておく（自分のイベントを開いたとき「管理画面を開く」を出すため）
const HOST_COOKIE = 'se_hosts';
const HOST_COOKIE_MAX = 20;
const PAST_START = '開始日時が過ぎています。これからの日時を選んでください。';
const SESSION_HOURS = 12;

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy':
    "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' https://challenges.cloudflare.com https://maps.googleapis.com https://maps.gstatic.com; connect-src 'self' https://*.googleapis.com https://*.gstatic.com; frame-src https://challenges.cloudflare.com https://www.google.com; img-src 'self' data: blob: https://*.googleapis.com https://*.gstatic.com; form-action 'self' https://checkout.stripe.com; base-uri 'none'; frame-ancestors 'none'",
};

const html = (body, status = 200, headers = {}) =>
  new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY_HEADERS, ...headers } });
const redirect = (to, headers = {}) => new Response(null, { status: 303, headers: { Location: to, ...SECURITY_HEADERS, ...headers } });
const page = ({ html: body, status }) => html(body, status);
const notFound = () => page(v.messagePage('ページが見つかりません', 'URLをご確認ください。', 404));

function origin(env, url) {
  return String(env.PUBLIC_ORIGIN || url.origin).replace(/\/+$/, '');
}

/* ---------- 主催者ログイン（ADMIN_PASSWORD を秘密として設定する） ---------- */

async function sessionValue(env, exp) {
  return `${exp}.${await hmac(`session:${env.ADMIN_PASSWORD}`, String(exp))}`;
}
async function isAdmin(request, env) {
  if (!env.ADMIN_PASSWORD) return false;
  const raw = getCookie(request, SESSION_COOKIE);
  if (!raw) return false;
  const exp = Number(raw.split('.')[0]);
  if (!Number.isFinite(exp) || exp < Date.now()) return false;
  return safeEqual(raw, await sessionValue(env, exp));
}
function cookie(value, maxAge, secure) {
  return `${SESSION_COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

function hostTokens(request) {
  return (getCookie(request, HOST_COOKIE) || '').split('.').filter((t) => /^[a-z0-9]{20,40}$/.test(t));
}
function rememberHost(request, token, secure) {
  const list = [token, ...hostTokens(request).filter((t) => t !== token)].slice(0, HOST_COOKIE_MAX);
  return `${HOST_COOKIE}=${list.join('.')}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${365 * 24 * 3600}${secure ? '; Secure' : ''}`;
}

/* ---------- 入力の検証 ---------- */

/** 数字の欄（定員・参加費）：半角の数字だけ受け取る（前後の空白は取る）。ほかは NaN */
export function toInt(v) {
  const d = String(v ?? '').trim();
  return /^[0-9]{1,9}$/.test(d) ? Number.parseInt(d, 10) : Number.NaN;
}

/** コートの予約の記録のフォーム。施設は登録した施設か「登録にない施設」（名前を入れる）。金額は半角の数字 */
export function parseBookingForm(f, { facilities = [], events = [] } = {}) {
  const fac = facilities.find((x) => x.id === f.get('facility'));
  const other = f.get('facility') === 'other';
  const time = (k) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(f.get(k) || '')) ? String(f.get(k)) : '');
  const amount = toInt(f.get('amount_yen'));
  const data = {
    facility_id: fac ? fac.id : null,
    facility_name: fac ? fac.name : other ? oneLine(f.get('facility_name') || '', 120) : '',
    date: /^\d{4}-\d{2}-\d{2}$/.test(String(f.get('date') || '')) ? String(f.get('date')) : '',
    start_time: time('start_time'),
    end_time: time('end_time') || null,
    amount_yen: Number.isInteger(amount) ? amount : String(f.get('amount_yen') || '').slice(0, 12),
    event_id: events.some((e) => e.id === f.get('event_id')) ? String(f.get('event_id')) : null,
    note: oneLine(f.get('note') || '', 200),
    // コートの種類は、その施設の料金の見出しのどれか。面数は1〜20
    court_type: fac && parsePrice(fac.price).some((g) => g.type && g.type === f.get('court_type')) ? String(f.get('court_type')) : '',
    courts: Math.min(20, Math.max(1, toInt(f.get('courts')) || 1)),
  };
  const missing = [!data.facility_name && (other ? '施設名' : '施設'), !data.date && '日付', !data.start_time && '時間', String(f.get('amount_yen') ?? '').trim() === '' && '金額'].filter(Boolean);
  let error = '';
  if (missing.length) error = `次の欄を入れてください：${missing.join('・')}`;
  else if (!Number.isInteger(amount) || amount > 9999999) error = '金額は半角の数字で入れてください。';
  else if (data.end_time && data.end_time <= data.start_time) error = '終わりの時間は、始まりより後にしてください。';
  return { data, error };
}

function parseEventForm(f) {
  const s = (k, max) => oneLine(f.get(k), max);
  const data = {
    title: s('title', 100),
    starts_at: s('starts_at', 16),
    ends_at: s('ends_at', 16) || null,
    apply_deadline: s('apply_deadline', 16) || null,
    venue_name: s('venue_name', 160),
    venue_address: s('venue_address', 200),
    venue_url: s('venue_url', 300),
    level: s('level', 40),
    capacity: toInt(f.get('capacity')),
    fee_yen: toInt(f.get('fee_yen') || '0'),
    description: clean(f.get('description'), 4000),
    status: s('status', 20) || 'draft',
    waitlist_enabled: f.get('waitlist_enabled') === '0' ? 0 : 1,
    // 公開範囲：public は一覧に載せる、private は URL を知っている人だけ
    visibility: f.get('visibility') === 'private' ? 'private' : 'public',
    // 承認制：申込みを主催者が確認し、承認した人だけ参加確定にする
    approval_required: f.get('approval') === '1' ? 1 : 0,
    // 現地払い。金額はオンライン決済と別に決められる（空欄ならオンライン決済と同じ額）。下の支払い方法で決め直す
    onsite_enabled: f.get('onsite') === '1' ? 1 : 0,
    onsite_fee_yen: toInt(f.get('onsite_fee_yen') || f.get('fee_yen') || '0'),
  };
  // 新しい作成画面：日付＋開始・終了の時刻、場所は1つの欄、キャンセル待ちはスイッチ
  if (f.has('date')) {
    const date = s('date', 10), st = s('start_time', 5), en = s('end_time', 5);
    data.starts_at = `${date}T${st}`;
    data.ends_at = en ? `${date}T${en}` : null;
  }
  if (f.has('location')) {
    data.venue_name = s('location', 160);
    data.venue_address = s('location_address', 200); // Google の候補から選んだときの住所
    data.venue_url = '';
  }
  if (f.has('waitlist_present')) data.waitlist_enabled = f.get('waitlist') === '1' ? 1 : 0;
  // 支払い方法：online（オンライン決済のみ）／both（オンライン決済と現地払い）。参加費0円なら無料で、現地払いもなし
  const payMode = ['online', 'both'].includes(f.get('pay_mode')) ? f.get('pay_mode') : data.onsite_enabled ? 'both' : 'online';
  data.onsite_enabled = payMode === 'both' && data.fee_yen > 0 ? 1 : 0;
  // 作成画面の下のボタン：「下書きに保存」は下書き、「イベントを作成」は受付中
  const saveAs = f.get('save_as');
  if (saveAs === 'draft' || saveAs === 'open') data.status = saveAs;
  let error = '';
  // 足りない必須の欄は、まとめて知らせる
  const missing = [
    !data.title && 'イベント名',
    !(f.has('date') ? s('date', 10) : data.starts_at) && '日付',
    !data.venue_name && '場所',
    !String(f.get('capacity') ?? '').trim() && '定員',
  ].filter(Boolean);
  if (missing.length) error = `次の欄を入れてください：${missing.join('・')}`;
  else if (!isLocalDateTime(data.starts_at)) error = '開始日時を入れてください。';
  else if (data.ends_at && (!isLocalDateTime(data.ends_at) || data.ends_at <= data.starts_at)) error = '終了は開始より後にしてください。';
  else if (data.apply_deadline && (!isLocalDateTime(data.apply_deadline) || data.apply_deadline > data.starts_at)) error = '申込み締切は開始より前にしてください。';
  else if (!data.venue_name) error = '場所を入れてください。';
  else if (!Number.isInteger(data.capacity) || data.capacity < 1 || data.capacity > 500) error = '定員は1〜500の半角の数字で入れてください。';
  else if (!Number.isInteger(data.fee_yen) || data.fee_yen < 0) error = '参加費は半角の数字で入れてください。';
  else if (data.onsite_enabled && (!Number.isInteger(data.onsite_fee_yen) || data.onsite_fee_yen < data.fee_yen || data.onsite_fee_yen > data.fee_yen + pay.ONSITE_MAX_EXTRA))
    error = `現地払いの参加費は、オンライン決済と同じ金額から${pay.ONSITE_MAX_EXTRA}円高いまでの範囲で入れてください（${data.fee_yen.toLocaleString('ja-JP')}〜${(data.fee_yen + pay.ONSITE_MAX_EXTRA).toLocaleString('ja-JP')}円）。`;
  else if (!['draft', 'open', 'closed', 'cancelled'].includes(data.status)) error = '状態が正しくありません。';
  else if (data.venue_url && !/^https?:\/\//.test(data.venue_url)) error = '会場のURLは http:// か https:// で始めてください。';
  if (!Number.isInteger(data.onsite_fee_yen) || data.onsite_fee_yen < 0) data.onsite_fee_yen = 0;
  return { data, error };
}

/** フォームの写真。返り値 { bytes, type } / { error } / {}（送られていない） */
async function readImage(f) {
  const file = f.get('image');
  if (!file || typeof file === 'string' || !file.size) return {};
  if (file.size > db.IMAGE_MAX_BYTES) return { error: '写真が大きすぎます（2MBまで）。小さくしてから選んでください。' };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = db.sniffImage(bytes);
  if (!type) return { error: '写真は JPEG・PNG・WebP で選んでください。' };
  return { bytes, type };
}

function parseApplyForm(f) {
  const values = {
    name: oneLine(f.get('name'), 60),
    email: normEmail(oneLine(f.get('email'), 120)),
    phone: oneLine(f.get('phone'), 20).replace(/[０-９－ー−]/g, (c) => (/[０-９]/.test(c) ? String.fromCharCode(c.charCodeAt(0) - 0xfee0) : '-')),
    level: oneLine(f.get('level'), 40),
    note: clean(f.get('note'), 500),
    pay_method: f.get('pay_method') === 'onsite' ? 'onsite' : 'card',
  };
  let error = '';
  if (!values.name) error = 'お名前を入れてください。';
  else if (!EMAIL_RE.test(values.email)) error = 'メールアドレスを正しく入れてください。';
  else if (!values.phone) error = '電話番号を入れてください。';
  else if (!/^[0-9+\-() ]{6,20}$/.test(values.phone)) error = '電話番号は数字とハイフンで入れてください。';
  return { values, error };
}

/**
 * 主催者が参加者を足す・直すフォーム。manual（手動で追加した人）はメールアドレスが任意。
 * 払い方は有料のときだけ：現地払い・支払い済み（振込・手渡しなど。カードではないので、取り消しても返金の手続きはしない）・支払いなし
 */
function parseRegForm(f, e, manual) {
  const fee = e.onsite_fee_yen || e.fee_yen || 0;
  const values = {
    name: oneLine(f.get('name'), 60),
    email: normEmail(oneLine(f.get('email'), 120)),
    phone: oneLine(f.get('phone'), 20).replace(/[０-９－ー−]/g, (c) => (/[０-９]/.test(c) ? String.fromCharCode(c.charCodeAt(0) - 0xfee0) : '-')),
    note: clean(f.get('note'), 500),
    status: f.get('status') === 'waitlisted' ? 'waitlisted' : 'confirmed',
    pay: fee && ['onsite', 'paid'].includes(f.get('pay')) ? f.get('pay') : 'none',
  };
  const pay = {
    pay_method: values.pay === 'onsite' ? 'onsite' : null,
    pay_state: values.pay === 'paid' ? 'paid' : null,
    amount: values.pay === 'onsite' ? fee : values.pay === 'paid' ? e.fee_yen || fee : 0,
  };
  let error = '';
  if (!values.name) error = '名前を入れてください。';
  else if (manual && values.email && !EMAIL_RE.test(values.email)) error = 'メールアドレスを正しく入れてください（なければ空のままで大丈夫です）。';
  else if (!manual && !EMAIL_RE.test(values.email)) error = 'メールアドレスを正しく入れてください。';
  return { values, error, pay };
}

async function verifyTurnstile(env, f, request) {
  if (!env.TURNSTILE_SECRET_KEY) return true;
  const body = new FormData();
  body.append('secret', env.TURNSTILE_SECRET_KEY);
  body.append('response', String(f.get('cf-turnstile-response') || ''));
  const ip = request.headers.get('CF-Connecting-IP');
  if (ip) body.append('remoteip', ip);
  try {
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body });
    return !!(await r.json()).success;
  } catch {
    return false;
  }
}

/**
 * 編集画面の保存（主催者画面と、参加者が作ったイベントの管理画面で共通）。
 * forceFree: 参加者が作ったイベントは Stripe とつなぐまで無料だけにする
 * 返り値: {}（保存した）/ { error, data }（入力の誤り）
 */
async function saveEventForm(env, ctx, base, e, f, { forceFree = false } = {}) {
  const { data, error } = parseEventForm(f);
  if (forceFree) Object.assign(data, { fee_yen: 0, onsite_enabled: 0, onsite_fee_yen: 0 });
  const img = await readImage(f);
  const err = error || img.error;
  if (err) return { error: err, data: { ...e, ...data, id: e.id, image_version: e.image_version } };
  const { promoted } = await db.updateEvent(env.DB, e.id, data);
  if (img.bytes) await db.saveImage(env.DB, e.id, img.type, img.bytes);
  else if (f.get('image_remove') === '1') await db.deleteImage(env.DB, e.id);
  const fresh = await db.getEvent(env.DB, e.id);
  notifyPromoted(env, ctx, base, fresh, promoted);
  if (e.status !== 'cancelled' && data.status === 'cancelled') {
    // 中止：支払い済みの人には全額を返す（主催者の都合なので）
    for (let r of await db.listRegistrations(env.DB, e.id))
      if (r.status !== 'cancelled')
        ctx.waitUntil(
          (async () => {
            if (await closeCheckout(env, ctx, base, r)) r = await db.getRegistration(env.DB, r.id);
            const after = await releaseOrRefund(env, r, 'event_cancelled');
            await sendMail(env, r.email, 'event_cancelled', fresh, after, '');
          })(),
        );
  }
  return {};
}

async function registrationsCsv(env, e) {
  const regs = await db.listRegistrations(env.DB, e.id);
  const label = { confirmed: '参加確定', waitlisted: 'キャンセル待ち', cancelled: '取り消し' };
  const payLabel = { unpaid: '支払い待ち', paid: '支払い済み', refunded: '返金あり' };
  const approvalLabel = { pending: '承認待ち', approved: '承認済み', declined: '見送り' };
  const state = (r) => (r.status === 'confirmed' && r.approval === 'pending' ? '承認待ち' : label[r.status]);
  const payState = (r) =>
    r.pay_method === 'onsite' ? '現地払い' : !r.pay_state ? '' : r.pay_state === 'unpaid' && r.authorized_until ? '仮押さえ中' : payLabel[r.pay_state];
  const lines = [
    ['申込み順', '状態', '名前', 'メール', '電話', '経験', '連絡事項・備考', '申込み日時(UTC)', '承認', '支払い', '支払額', '返金額', '追加'],
    ...regs.map((r) => [
      r.seq, state(r), r.name, r.email, r.phone, r.level, r.note, r.created_at, approvalLabel[r.approval] || '',
      payState(r), r.pay_method === 'onsite' || (r.pay_state && r.pay_state !== 'unpaid') ? r.amount_yen : '', r.refund_yen || '',
      r.source === 'manual' ? '手動' : '',
    ]),
  ];
  const csv = '\uFEFF' + lines.map((l) => l.map(csvCell).join(',')).join('\r\n') + '\r\n';
  return new Response(csv, {
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="registrations-${e.id}.csv"`, 'Cache-Control': 'no-store', ...SECURITY_HEADERS },
  });
}

/** 主催者（またはイベントを作った人）による申込みの取り消し。支払い済みなら全額を返す。返金に失敗したら取り消さない */
async function cancelByOrganizer(env, ctx, base, reg) {
  const e = await db.getEvent(env.DB, reg.event_id);
  // 支払い画面が開いていたら閉じる（その間に払われていたら、払ったことにしてから全額返す）
  if (await closeCheckout(env, ctx, base, reg)) reg = await db.getRegistration(env.DB, reg.id);
  let after = reg;
  try {
    after = await releaseOrRefund(env, reg, 'organizer');
  } catch {
    return { error: '返金の手続きに失敗したため、取り消していません。時間をおいてもう一度お試しください。' };
  }
  const { changed, promoted } = await db.cancelRegistration(env.DB, reg, 'organizer');
  if (changed) {
    ctx.waitUntil(sendMail(env, reg.email, 'cancelled', e, after, ''));
    notifyPromoted(env, ctx, base, e, promoted);
  }
  return {};
}

/* ---------- 承認制 ---------- */

/** 承認する。カードを仮押さえしている人は、ここで引き落とす。引き落としに失敗したら承認しない */
async function approveByOrganizer(env, ctx, base, reg) {
  if (reg.status === 'cancelled' || reg.approval !== 'pending') return {};
  const e = await db.getEvent(env.DB, reg.event_id);
  if (reg.status === 'confirmed' && reg.pay_state === 'unpaid') {
    if (!reg.authorized_until || !reg.stripe_payment_intent) return { error: 'カード情報の入力を待っています。入力が済むと承認できます。' };
    try {
      await pay.capture(env, reg.stripe_payment_intent);
    } catch (err) {
      console.error('capture failed', { registration: reg.id, error: String(err?.message || err).slice(0, 200) });
      return { error: 'カードの引き落としに失敗したため、承認していません。時間をおいてもう一度お試しください。続けて失敗する場合は「見送る」を選んでください。' };
    }
    await db.approveRegistration(env.DB, reg.id, { captured: true });
    ctx.waitUntil(pay.getFee(env, reg.stripe_payment_intent).then((fee) => fee && db.setFee(env.DB, reg.id, fee)));
  } else if (!(await db.approveRegistration(env.DB, reg.id))) return {};
  const after = await db.getRegistration(env.DB, reg.id);
  ctx.waitUntil(sendMail(env, after.email, 'approved', e, after, `${base}/r/${after.manage_token}`));
  return {};
}

/**
 * 見送る（承認しない）。カードの仮押さえは外す（請求なし）。by = 'system' は承認の期限切れ。
 * 仮押さえを外せなかったら見送らない。
 */
async function declineByOrganizer(env, ctx, base, reg, by = 'organizer') {
  if (reg.status === 'cancelled' || reg.approval !== 'pending') return {};
  const e = await db.getEvent(env.DB, reg.event_id);
  if (await closeCheckout(env, ctx, base, reg)) reg = await db.getRegistration(env.DB, reg.id);
  let after = reg;
  try {
    after = await releaseOrRefund(env, reg, 'declined');
  } catch {
    return { error: 'カードの仮押さえを取り消せなかったため、見送っていません。時間をおいてもう一度お試しください。' };
  }
  const { changed, promoted } = await db.cancelRegistration(env.DB, reg, by, { decline: true });
  if (changed) {
    if (e.status !== 'cancelled') ctx.waitUntil(sendMail(env, reg.email, 'declined', e, { ...after, cancelled_by: by }, ''));
    notifyPromoted(env, ctx, base, e, promoted);
  }
  return {};
}

/** 承認をお願いする相手（Spolynk Spot 主催は CONTACT_EMAIL、参加者が作ったイベントは作った人）と、管理画面のリンク */
function organizerContact(env, base, e) {
  if (e.created_by === 'host') return { email: e.host_email, name: e.host_name, link: `${base}/m/${e.host_token}` };
  const email = String(env.CONTACT_EMAIL || '').trim();
  return { email: EMAIL_RE.test(email) ? email : '', name: '主催者', link: `${base}/admin/events/${e.id}` };
}

/** 承認待ちの申込みが来たことを主催者に知らせる */
function notifyApprovalRequest(env, ctx, base, e, reg) {
  const to = organizerContact(env, base, e);
  if (!to.email) return;
  ctx.waitUntil(sendMail(env, to.email, 'approval_request', e, { id: reg.id, name: to.name, applicant: reg }, to.link));
}

/**
 * 申込み・キャンセルを主催者に知らせる（host_new / host_cancel）。人数は送るときに数える。
 * 承認待ちの申込みは approval_request で知らせるので、ここでは送らない
 */
function notifyHost(env, ctx, base, e, kind, reg, extra = {}) {
  if (kind === 'host_new' && reg.approval === 'pending') return;
  const to = organizerContact(env, base, e);
  if (!to.email || !mailReady(env)) return;
  ctx.waitUntil(
    (async () => {
      const c = await env.DB.prepare(
        `SELECT SUM(status = 'confirmed') AS confirmed, SUM(status = 'waitlisted') AS waitlisted,
                SUM(status = 'waitlisted' AND seq <= ?2) AS wait_no FROM registrations WHERE event_id = ?1`,
      )
        .bind(e.id, reg.seq || 0)
        .first();
      const counts = { confirmed: c?.confirmed || 0, waitlisted: c?.waitlisted || 0, waitNo: reg.status === 'waitlisted' ? c?.wait_no || 0 : 0 };
      await sendMail(env, to.email, kind, e, { id: reg.id, name: to.name, applicant: reg, ...counts, ...extra }, to.link);
    })().catch((err) => console.error('host notice failed', { kind, registration: reg.id, error: String(err?.message || err).slice(0, 200) })),
  );
}

/* ---------- 支払い ---------- */

/**
 * 主催者の都合で取り消す・見送るとき：カードの仮押さえは外し（請求なし）、支払い済みなら全額を返す。
 * 後の申込みを返す（仮押さえを外したら released: true）。失敗したら例外
 */
async function releaseOrRefund(env, reg, reason) {
  if (reg.pay_state === 'unpaid' && reg.authorized_until && reg.stripe_payment_intent) {
    try {
      await pay.releaseHold(env, reg.stripe_payment_intent);
    } catch (err) {
      console.error('release failed', { registration: reg.id, error: String(err?.message || err).slice(0, 200) });
      throw err;
    }
    return { ...reg, released: true };
  }
  return refundAll(env, reg, reason);
}

/** 支払い済みの残りを全額返す（主催者の都合のとき）。返金後の申込みを返す。失敗したら例外 */
async function refundAll(env, reg, reason) {
  if (!['paid', 'refunded'].includes(reg.pay_state)) return reg;
  const rest = reg.amount_yen - (reg.refund_yen || 0);
  if (rest <= 0 || !reg.stripe_payment_intent) return reg;
  try {
    await pay.refund(env, reg, rest, reason);
  } catch (err) {
    console.error('refund failed', { registration: reg.id, error: String(err?.message || err).slice(0, 200) });
    throw err;
  }
  await db.markRefunded(env.DB, reg.id, reg.amount_yen);
  return { ...reg, pay_state: 'refunded', refund_yen: reg.amount_yen };
}

/**
 * 支払い画面を作って URL を返す。前の画面が開いていたら閉じる（二重に払われないように）。
 * 前の画面で支払いが済んでいたら、それを記録して null を返す。
 */
async function startCheckout(env, ctx, base, e, reg) {
  if (reg.stripe_session_id) {
    const old = await pay.expireSession(env, reg.stripe_session_id);
    if (sessionDone(old)) {
      await finishPaid(env, ctx, base, old);
      return null;
    }
  }
  const expiresAt = Math.floor(Date.now() / 1000) + 31 * 60;
  const session = await pay.createCheckout(env, base, e, reg, expiresAt);
  await db.setCheckoutSession(env.DB, reg.id, session.id, new Date((expiresAt + 120) * 1000).toISOString());
  return session.url;
}

/** 支払い画面で払い終えたか（承認制の仮押さえは payment_status が unpaid のまま status が complete になる） */
const sessionDone = (s) => !!s && (['paid', 'no_payment_required'].includes(s.payment_status) || s.status === 'complete');

/**
 * 支払いが済んだ Checkout Session を記録する（Webhook と、支払い後に戻ってきたページの両方から呼ぶ。何度呼んでもよい）。
 * 承認制で仮押さえしただけなら、承認待ちにして主催者に知らせる。
 * 期限切れなどで取り消した後に払われていたら、全額を返す（仮押さえなら外す）。
 */
async function finishPaid(env, ctx, base, session) {
  if (!sessionDone(session)) return;
  const regId = session.metadata?.registration_id || session.client_reference_id;
  if (!regId) return;
  const amount = Number(session.amount_total) || 0;
  const pi = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id || null;
  if (!['paid', 'no_payment_required'].includes(session.payment_status)) {
    // 仮押さえ（manual capture）。Session からは分からないので PaymentIntent で確かめる
    if (!pi) return;
    const intent = await pay.getIntent(env, pi);
    if (intent.status !== 'requires_capture') return;
    const reg = await db.getRegistration(env.DB, regId);
    if (!reg || reg.pay_state !== 'unpaid' || reg.authorized_until) return;
    const e = await db.getEvent(env.DB, reg.event_id);
    if (reg.status === 'cancelled') {
      // 取り消した後に仮押さえされた：外す（請求なし）
      await pay.releaseHold(env, pi).catch(() => {});
      return;
    }
    if (reg.approval === 'pending') {
      const until = pay.approvalDeadline(e, intent.captureBefore);
      if (await db.markAuthorized(env.DB, regId, { sessionId: session.id, paymentIntent: pi, amount, until })) {
        const fresh = await db.getRegistration(env.DB, regId);
        ctx.waitUntil(sendMail(env, fresh.email, 'pending', e, fresh, `${base}/r/${fresh.manage_token}`));
        notifyApprovalRequest(env, ctx, base, e, fresh);
      }
      return;
    }
    // その間に承認済み（または承認制をやめた）：すぐ引き落として、支払い済みにする
    await pay.capture(env, pi);
  }
  if (await db.markPaid(env.DB, regId, { sessionId: session.id, paymentIntent: pi, amount })) {
    const reg = await db.getRegistration(env.DB, regId);
    const e = await db.getEvent(env.DB, reg.event_id);
    ctx.waitUntil(sendMail(env, reg.email, 'confirmed', e, reg, `${base}/r/${reg.manage_token}`));
    notifyHost(env, ctx, base, e, 'host_new', reg);
    // 決済手数料を覚えておく（取り消したときの返金額に使う。取れなければ取り消しのときにもう一度取りに行く）
    ctx.waitUntil(pay.getFee(env, pi).then((fee) => fee && db.setFee(env.DB, regId, fee)));
    return;
  }
  const reg = await db.getRegistration(env.DB, regId);
  if (reg && reg.status === 'cancelled' && reg.pay_state === 'unpaid' && amount > 0 && pi) {
    // 取り消した後に払われた：記録して全額を返す
    await env.DB.prepare(`UPDATE registrations SET pay_state = 'paid', amount_yen = ?2, stripe_payment_intent = ?3, stripe_session_id = ?4 WHERE id = ?1`)
      .bind(reg.id, amount, pi, session.id)
      .run();
    await refundAll(env, { ...reg, pay_state: 'paid', amount_yen: amount, stripe_payment_intent: pi, refund_yen: 0 }, 'late_payment').catch(() => {});
  }
}

/** 開いている支払い画面を閉じる。その間に払われていたら記録して true を返す */
async function closeCheckout(env, ctx, base, reg) {
  if (reg.pay_state !== 'unpaid' || reg.authorized_until || !reg.stripe_session_id) return false;
  const old = await pay.expireSession(env, reg.stripe_session_id);
  if (!sessionDone(old)) return false;
  await finishPaid(env, ctx, base, old);
  return true;
}

/** 支払い期限を過ぎた申込みを取り消して、次の人に回す */
async function sweepHolds(env, ctx, base, eventId = null) {
  if (!pay.stripeOn(env)) return;
  // 承認の期限（カードの仮押さえの期限か開始時刻）までに承認されなかった申込みは見送る
  for (const reg of await db.listExpiredApprovals(env.DB, eventId)) await declineByOrganizer(env, ctx, base, reg, 'system');
  for (const reg of await db.listExpiredHolds(env.DB, eventId)) {
    const { changed, promoted } = await db.cancelRegistration(env.DB, reg, 'system');
    if (!changed) continue;
    const e = await db.getEvent(env.DB, reg.event_id);
    if (e.status === 'cancelled') continue; // 中止のお知らせは送ってある
    ctx.waitUntil(sendMail(env, reg.email, 'expired', e, reg, ''));
    notifyPromoted(env, ctx, base, e, promoted);
  }
}

/** 画面に渡すイベントに「カード払いか」をつける */
const withPay = (env, e) => (e ? { ...e, pay_online: pay.needsPayment(env, e), pay_onsite: pay.onsiteAllowed(e) } : e);

/**
 * イベントの削除。GET は確認ページだけ出す。確認ページの「削除する」（confirm=yes 付きの POST）のときだけ消す。
 * 参加者（キャンセル待ちを含む）がいるあいだは消さない。申込みの記録が消え、連絡もできなくなるため。
 * 消したら null、そうでなければ出すページ { html, status } を返す。
 */
const validLatLng = (lat, lng) => Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;

/** 施設の追加・編集フォーム。足りない必須の欄はまとめて知らせる */
export function parseFacilityForm(f) {
  const s = (k, max) => oneLine(f.get(k) ?? '', max);
  const preset = f.getAll('sports').map(String).filter((x) => rv.SPORTS.includes(x));
  const other = s('sport_other', 60).split(/[、,，・/／\s]+/).map((x) => x.trim()).filter(Boolean);
  const rental = ['none', 'free', 'paid'].includes(f.get('rental')) ? f.get('rental') : null;
  const data = {
    name: s('name', 120),
    url: s('url', 500),
    sports: [...new Set([...preset, ...other])].slice(0, 10),
    place: ['indoor', 'outdoor', 'both'].includes(f.get('place')) ? f.get('place') : null,
    address: s('address', 200),
    station: s('station', 100),
    price: clean(f.get('price') ?? '', 400).split('\n').map((x) => x.trim()).filter(Boolean).join('\n'),
    rental,
    rental_fee: rental === 'paid' ? s('rental_fee', 50) : '',
    lat: null,
    lng: null,
  };
  const lat = Number(f.get('lat')), lng = Number(f.get('lng'));
  if (String(f.get('lat') ?? '').trim() && String(f.get('lng') ?? '').trim() && validLatLng(lat, lng)) Object.assign(data, { lat, lng });
  const missing = [!data.name && '施設名', !data.url && '予約ページの URL', !data.sports.length && '対象スポーツ'].filter(Boolean);
  if (missing.length) return { data, error: `次の欄を入れてください：${missing.join('・')}` };
  let ok = false;
  try { ok = /^https?:$/.test(new URL(data.url).protocol) && /^https?:\/\/\S+$/.test(data.url); } catch {}
  if (!ok) return { data, error: '予約ページの URL は https:// から始まる形で入れてください。' };
  return { data, error: '' };
}

async function deleteWithConfirm(request, env, e, opts) {
  const active = (e.confirmed_count || 0) + (e.waitlisted_count || 0) > 0;
  if (request.method === 'GET') return { html: v.deleteConfirmPage(e, { ...opts, error: active ? DELETE_BLOCKED : '' }), status: 200 };
  if (request.method !== 'POST') return { html: v.deleteConfirmPage(e, opts), status: 405 };
  const f = await request.formData();
  if (f.get('confirm') !== 'yes') return { html: v.deleteConfirmPage(e, { ...opts, error: active ? DELETE_BLOCKED : '' }), status: 200 };
  if (!(await db.deleteEvent(env.DB, e.id))) return { html: v.deleteConfirmPage(e, { ...opts, error: DELETE_BLOCKED }), status: 409 };
  return null;
}

const DELETE_BLOCKED = '参加者（キャンセル待ちを含む）がいるイベントは削除できません。先に状態を「中止」にするか、参加者を取り消してください。';

async function waitlistPosition(env, reg) {
  if (reg.status !== 'waitlisted') return 0;
  const r = await env.DB.prepare(`SELECT COUNT(*) AS n FROM registrations WHERE event_id = ? AND status = 'waitlisted' AND seq <= ?`).bind(reg.event_id, reg.seq).first();
  return r.n;
}

function notifyPromoted(env, ctx, base, event, promoted) {
  for (const r of promoted) {
    const kind = r.pay_state === 'unpaid' ? 'promoted_pay' : r.approval === 'pending' ? 'promoted_pending' : 'promoted';
    ctx.waitUntil(sendMail(env, r.email, kind, event, r, `${base}/r/${r.manage_token}`));
  }
}

/** 参加者一覧のボタン（取消・承認・見送る） */
const regAction = (env, ctx, base, reg, action) =>
  action === 'approve' ? approveByOrganizer(env, ctx, base, reg) : action === 'decline' ? declineByOrganizer(env, ctx, base, reg) : cancelByOrganizer(env, ctx, base, reg);
const ACTION_FLASH = { cancel: 'cancelled', approve: 'approved', decline: 'declined' };
const ACTION_FAILED = { cancel: '取り消せませんでした', approve: '承認できませんでした', decline: '見送れませんでした' };
const FLASH = { added: '参加者を追加しました。', edited: '参加者を直しました。', saved: '保存しました。', cancelled: '申込みを取り消しました。', approved: '承認しました。', declined: '見送りました。' };

/** 前のアドレスからの GET/HEAD なら、転送先の URL。そうでなければ null */
function redirectTarget(env, url, method) {
  if (method !== 'GET' && method !== 'HEAD') return null;
  const hosts = String(env.REDIRECT_HOSTS || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
  if (!hosts.includes(url.hostname.toLowerCase()) || !env.PUBLIC_ORIGIN) return null;
  const to = new URL(String(env.PUBLIC_ORIGIN));
  if (to.hostname === url.hostname) return null;
  return `${to.origin}${url.pathname}${url.search}`;
}

/* ---------- ルーティング ---------- */

export default {
  async fetch(request, env, ctx) {
    try {
      return await route(request, env, ctx);
    } catch (e) {
      console.error('unhandled', String(e?.stack || e).slice(0, 500));
      return page(v.messagePage('エラーが起きました', '時間をおいてもう一度お試しください。', 500));
    }
  },
  // 5分ごと：支払い期限を過ぎた席を空けて、キャンセル待ちに回す
  async scheduled(controller, env, ctx) {
    await sweepHolds(env, ctx, String(env.PUBLIC_ORIGIN || '').replace(/\/+$/, ''));
  },
};

async function route(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = request.method;
  const base = origin(env, url);
  const secure = url.protocol === 'https:';
  let m;

  // 前のアドレス（REDIRECT_HOSTS）で開かれたら、今のアドレスの同じページへ転送する。POST などはそのまま受ける
  const movedTo = redirectTarget(env, url, method);
  if (movedTo) return new Response(null, { status: 301, headers: { Location: movedTo, 'Cache-Control': 'public, max-age=3600' } });

  const file = serveStatic(path, method, url.search);
  if (file) return file;

  if (method === 'POST') {
    // 別サイトからのフォーム送信を受けない
    const o = request.headers.get('Origin');
    if (o && o !== url.origin) return new Response('Forbidden', { status: 403 });
  }

  /* 非公開中（変数 SITE_HIDDEN が "true"）：参加者向けのページは、ログインした主催者にだけ見せる。
     ただし申込み後のページ（/r/<token>）とキャンセル（/r/<token>/cancel）は、メールのリンクから本人が開くので見せる
     （URL を知る本人だけが開け、検索にも載らない） */
  const ownRegistrationPage =
    (method === 'GET' && /^\/r\/[a-z0-9]{20,40}$/.test(path)) ||
    ((method === 'GET' || method === 'POST') && /^\/r\/[a-z0-9]{20,40}\/(cancel|pay)$/.test(path)) ||
    path === '/stripe/webhook' || // Stripe からの知らせ（署名で確かめる）
    /^\/m\/[a-z0-9]{20,40}(\/|$)/.test(path); // 参加者が作ったイベントの管理（作った人にメールで送るリンク）
  if (env.SITE_HIDDEN === 'true' && path !== '/admin' && !path.startsWith('/admin/') && !ownRegistrationPage) {
    if (path === '/robots.txt') {
      return new Response('User-agent: *\nDisallow: /\n', { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }
    if (!(await isAdmin(request, env))) {
      return html(v.hiddenPage(), 503, { 'X-Robots-Tag': 'noindex, nofollow', 'Retry-After': '86400' });
    }
  }

  /* イベントの写真（下書きのイベントは主催者だけ） */
  if ((m = path.match(/^\/img\/([a-z0-9]{4,20})$/)) && (method === 'GET' || method === 'HEAD')) {
    const e = await db.getEvent(env.DB, m[1]);
    if (!e || (e.status === 'draft' && !(await isAdmin(request, env)))) return notFound();
    const img = await db.getImage(env.DB, e.id);
    if (!img) return notFound();
    const fresh = url.searchParams.get('v') === img.version;
    return new Response(method === 'HEAD' ? null : new Uint8Array(img.data), {
      headers: {
        'Content-Type': img.content_type,
        'Cache-Control': e.status === 'draft' ? 'private, no-store' : fresh ? 'public, max-age=31536000, immutable' : 'public, max-age=300',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'",
      },
    });
  }

  if (path === '/tokushoho' && method === 'GET') {
    const contact = String(env.CONTACT_EMAIL || '').trim();
    return html(v.tokushohoPage({ contact: EMAIL_RE.test(contact) ? contact : '' }));
  }

  /* 公開ページ */
  if (path === '/' && method === 'GET') {
    const mine = new Set(hostTokens(request));
    return html(v.publicListPage(await db.listPublicEvents(env.DB), { today: nowJst().slice(0, 10), isMine: (e) => !!e.host_token && mine.has(e.host_token) }));
  }

  if ((m = path.match(/^\/e\/([a-z0-9]{4,20})$/)) && method === 'GET') {
    await sweepHolds(env, ctx, base, m[1]);
    const e = withPay(env, await db.getEvent(env.DB, m[1]));
    if (!e || e.status === 'draft') return notFound();
    // 主催者（ログイン中）には主催者画面、イベントを作った人には管理画面への入口を出す
    let manage = null;
    if (await isAdmin(request, env)) manage = { href: `/admin/events/${e.id}`, label: '主催者画面で開く', text: '主催者としてログインしています。' };
    else if (e.host_token && hostTokens(request).includes(e.host_token)) manage = { href: `/m/${e.host_token}`, label: '管理画面を開く', text: 'あなたが作ったイベントです。' };
    // 限定公開は一覧に出さず、検索にも載せない（URL を知っている人だけが開ける）
    return html(v.eventPage(e, { now: nowJst(), origin: base, manage }), 200, e.visibility === 'private' ? { 'X-Robots-Tag': 'noindex, nofollow' } : {});
  }

  if ((m = path.match(/^\/e\/([a-z0-9]{4,20})\/apply$/)) && method === 'GET') {
    await sweepHolds(env, ctx, base, m[1]);
    const e = withPay(env, await db.getEvent(env.DB, m[1]));
    if (!e || e.status === 'draft') return notFound();
    return html(v.applyPage(e, { now: nowJst(), turnstileSiteKey: env.TURNSTILE_SITE_KEY || '' }), 200, { 'X-Robots-Tag': 'noindex' });
  }
  if ((m = path.match(/^\/e\/([a-z0-9]{4,20})\/apply$/)) && method === 'POST') {
    await sweepHolds(env, ctx, base, m[1]);
    const e = withPay(env, await db.getEvent(env.DB, m[1]));
    if (!e || e.status === 'draft') return notFound();
    const f = await request.formData();
    const { values, error } = parseApplyForm(f);
    const again = (msg, status = 400) => html(v.applyPage(e, { now: nowJst(), error: msg, values, turnstileSiteKey: env.TURNSTILE_SITE_KEY || '' }), status);
    if (f.get('website')) return again('送信できませんでした。'); // ボット対策
    const blocker = v.applyBlocker(e, nowJst());
    if (blocker) return again(blocker, 409);
    if (error) return again(error);
    if (!(await verifyTurnstile(env, f, request))) return again('確認に失敗しました。もう一度お試しください。');
    const holdMs = pay.HOLD_NEW_MIN * 60 * 1000;
    // 払い方：現地払いを選んだ（または現地払いしかない）ら当日払い。そうでなければ事前のカード払い
    const onsite = e.pay_onsite && (values.pay_method === 'onsite' || !e.pay_online);
    const payArg = onsite
      ? { method: 'onsite', amount: e.onsite_fee_yen }
      : e.pay_online
        ? { method: 'card', amount: e.fee_yen, holdUntil: pay.isoIn(holdMs) }
        : null;
    const r = await db.register(env.DB, e, values, payArg);
    if (!r.ok) {
      if (r.reason === 'duplicate') return again('このメールアドレスでは、すでに申し込まれています。申込み時のURLから内容を確認できます。', 409);
      return again(r.reason === 'full' ? '満員のため受付を終了しました。' : '受付は終了しました。', 409);
    }
    const reg = r.registration;
    const link = `${base}/r/${reg.manage_token}`;
    if (reg.status === 'confirmed' && reg.pay_state === 'unpaid') {
      // 席を取っておき、そのまま Stripe の支払い画面へ。閉じてしまっても、メールのリンクから支払える
      const mail = await sendMail(env, reg.email, 'awaiting', e, reg, link);
      try {
        const to = await startCheckout(env, ctx, base, e, reg);
        if (to) return redirect(to);
      } catch (err) {
        console.error('checkout failed', { registration: reg.id, error: String(err?.message || err).slice(0, 200) });
        return redirect(`/r/${reg.manage_token}?done=apply&payerr=1&mail=${mail === 'sent' ? 1 : 0}`);
      }
      return redirect(`/r/${reg.manage_token}?done=apply&mail=${mail === 'sent' ? 1 : 0}`);
    }
    const mail = await sendMail(env, reg.email, reg.status === 'confirmed' && reg.approval === 'pending' ? 'pending' : reg.status, e, reg, link);
    if (reg.approval === 'pending') notifyApprovalRequest(env, ctx, base, e, reg);
    else notifyHost(env, ctx, base, e, 'host_new', reg);
    return redirect(`/r/${reg.manage_token}?done=apply&mail=${mail === 'sent' ? 1 : 0}`);
  }

  /* 支払い（申込み内容のページの「お支払いへ進む」から） */
  if ((m = path.match(/^\/r\/([a-z0-9]{20,40})\/pay$/)) && method === 'POST') {
    const reg = await db.getRegistrationByToken(env.DB, m[1]);
    if (!reg) return notFound();
    await sweepHolds(env, ctx, base, reg.event_id);
    const fresh = await db.getRegistration(env.DB, reg.id);
    const e = await db.getEvent(env.DB, reg.event_id);
    if (fresh.status !== 'confirmed' || fresh.pay_state !== 'unpaid' || fresh.authorized_until || e.status === 'cancelled' || e.starts_at <= nowJst() || !pay.stripeOn(env))
      return redirect(`/r/${reg.manage_token}`);
    try {
      const to = await startCheckout(env, ctx, base, e, fresh);
      return redirect(to || `/r/${reg.manage_token}`);
    } catch (err) {
      console.error('checkout failed', { registration: reg.id, error: String(err?.message || err).slice(0, 200) });
      return redirect(`/r/${reg.manage_token}?payerr=1`);
    }
  }

  /* Stripe からの知らせ（支払いが済んだ） */
  if (path === '/stripe/webhook' && method === 'POST') {
    const raw = await request.text();
    if (!(await pay.verifyWebhook(env, raw, request.headers.get('Stripe-Signature')))) return new Response('bad signature', { status: 400 });
    let ev;
    try {
      ev = JSON.parse(raw);
    } catch {
      return new Response('bad json', { status: 400 });
    }
    if (ev.type === 'checkout.session.completed' || ev.type === 'checkout.session.async_payment_succeeded') {
      await finishPaid(env, ctx, base, ev.data?.object);
    }
    return new Response('ok');
  }

  /* キャンセル（確認メールの「キャンセルする」から）。GET は確認ページだけ出し、取り消すのは POST のとき。
     メールソフトがリンクを先読みしても取り消されないようにするため */
  if ((m = path.match(/^\/r\/([a-z0-9]{20,40})\/cancel$/)) && (method === 'GET' || method === 'POST')) {
    const reg = await db.getRegistrationByToken(env.DB, m[1]);
    if (!reg) return notFound();
    const e = await db.getEvent(env.DB, reg.event_id);
    const H = { 'X-Robots-Tag': 'noindex' };
    let why = '';
    if (reg.status === 'cancelled') why = 'この申込みは取り消し済みです。';
    else if (e.status === 'cancelled') why = 'このイベントは中止になりました。';
    else if (e.starts_at <= nowJst()) why = '開始時刻を過ぎたため、ここからは取り消せません。主催者にご連絡ください。';
    // 支払い済みなら、キャンセル規定にそって返す額（決済手数料は参加者の負担）
    const paid = reg.pay_state === 'paid' ? reg.amount_yen : 0;
    const rate = paid ? pay.refundRate(e, nowJst()) : 0;
    let fee = 0;
    if (paid) {
      fee = reg.fee_yen || (await pay.getFee(env, reg.stripe_payment_intent));
      if (fee && !reg.fee_yen) await db.setFee(env.DB, reg.id, fee);
      if (!fee) fee = pay.estimateFee(paid);
    }
    const refundYen = pay.refundAmount(paid, fee, rate);
    const refundInfo = paid ? { paid, fee, rate, amount: refundYen } : null;
    const held = reg.pay_state === 'unpaid' && !!reg.authorized_until; // 承認待ちでカードを仮押さえ中（外せば請求なし）
    if (why) return html(v.cancelConfirmPage(reg, withPay(env, e), { error: why }), method === 'POST' ? 409 : 200, H);
    if (method === 'GET') return html(v.cancelConfirmPage(reg, withPay(env, e), { refund: refundInfo }), 200, H);
    let after = reg;
    if (held) {
      try {
        after = await releaseOrRefund(env, reg, 'participant');
      } catch {
        return html(v.cancelConfirmPage(reg, withPay(env, e), { error: 'カードの仮押さえを取り消せなかったため、取り消していません。時間をおいてもう一度お試しください。' }), 502, H);
      }
    } else if (refundYen > 0 && reg.stripe_payment_intent) {
      try {
        await pay.refund(env, reg, refundYen, 'participant');
      } catch (err) {
        console.error('refund failed', { registration: reg.id, error: String(err?.message || err).slice(0, 200) });
        return html(v.cancelConfirmPage(reg, withPay(env, e), { refund: refundInfo, error: '返金の手続きに失敗したため、取り消していません。時間をおいてもう一度お試しください。' }), 502, H);
      }
      await db.markRefunded(env.DB, reg.id, refundYen);
      after = { ...reg, pay_state: 'refunded', refund_yen: refundYen };
    }
    // 支払い画面が開いていたら閉じる。その間に払われていたら、返金額を見せ直す
    if (await closeCheckout(env, ctx, base, reg)) return redirect(`/r/${reg.manage_token}/cancel`);
    const { changed, promoted } = await db.cancelRegistration(env.DB, reg, 'participant');
    if (changed) {
      ctx.waitUntil(sendMail(env, reg.email, 'cancelled', e, after, ''));
      notifyPromoted(env, ctx, base, e, promoted);
      notifyHost(env, ctx, base, e, 'host_cancel', { ...after, status: 'cancelled' }, { promoted: promoted.map((p) => p.name) });
    }
    return redirect(`/r/${reg.manage_token}?done=cancel`);
  }

  if ((m = path.match(/^\/r\/([a-z0-9]{20,40})$/)) && method === 'GET') {
    let reg = await db.getRegistrationByToken(env.DB, m[1]);
    if (!reg) return notFound();
    // Stripe の支払い画面から戻ってきた：Webhook より先に着くことがあるので、ここでも確かめて記録する
    const sid = url.searchParams.get('session_id');
    let justPaid = false;
    if (sid && pay.stripeOn(env) && reg.pay_state === 'unpaid' && !reg.authorized_until && sid === reg.stripe_session_id) {
      try {
        await finishPaid(env, ctx, base, await pay.getSession(env, sid));
      } catch (err) {
        console.error('session check failed', { registration: reg.id, error: String(err?.message || err).slice(0, 200) });
      }
      reg = await db.getRegistration(env.DB, reg.id);
    }
    if (url.searchParams.get('paid') === '1' && (reg.pay_state === 'paid' || reg.authorized_until)) justPaid = true;
    const e = withPay(env, await db.getEvent(env.DB, reg.event_id));
    const done = url.searchParams.get('done');
    return html(
      v.registrationPage(reg, e, {
        justApplied: done === 'apply',
        justPaid,
        payError: url.searchParams.get('payerr') === '1',
        holdUntil: reg.hold_until ? nowJst(Date.parse(reg.hold_until)) : '',
        now: nowJst(),
        justCancelled: done === 'cancel',
        position: await waitlistPosition(env, reg),
        mailState: url.searchParams.get('mail') === '1' ? 'sent' : '',
      }),
      200,
      { 'X-Robots-Tag': 'noindex' },
    );
  }


  /* 参加者が作るイベント。作成は /new、管理は作った人にメールで送るリンク /m/<token> から。
     参加費は Stripe とつなぐまで無料だけ（画面で変えようとすると Stripe の案内を出す） */
  if (path === '/new' && env.HOST_EVENTS_ENABLED !== 'true') {
    // 準備中（登記が済み、Stripe Connect をつないだら変数 HOST_EVENTS_ENABLED を "true" にして開ける）。作ったイベントの管理（/m/<token>）はそのまま使える
    if (method === 'GET' || method === 'POST') return html(v.hostEventsComingSoonPage(), method === 'POST' ? 503 : 200);
  }
  if (path === '/new') {
    const opts = { mapsKey: env.GOOGLE_MAPS_API_KEY || '', host: { turnstileSiteKey: env.TURNSTILE_SITE_KEY || '' } };
    if (method === 'GET') return html(v.adminEventForm(null, opts));
    if (method === 'POST') {
      const f = await request.formData();
      const { data, error } = parseEventForm(f);
      data.fee_yen = 0;
      const hostInfo = { host_name: oneLine(f.get('host_name'), 60), host_email: normEmail(oneLine(f.get('host_email'), 120)) };
      const img = await readImage(f);
      let err = error || img.error || '';
      if (!err && data.starts_at <= nowJst()) err = PAST_START;
      if (!err && !hostInfo.host_name) err = 'お名前を入れてください。';
      if (!err && !EMAIL_RE.test(hostInfo.host_email)) err = 'メールアドレスを正しく入れてください。';
      if (!err && f.get('website')) err = '送信できませんでした。'; // ボット対策
      if (!err && !(await verifyTurnstile(env, f, request))) err = '確認に失敗しました。もう一度お試しください。';
      if (err) return html(v.adminEventForm({ ...data, ...hostInfo }, { ...opts, error: err }), 400);
      const { id, token } = await db.createHostEvent(env.DB, data, hostInfo);
      if (img.bytes) await db.saveImage(env.DB, id, img.type, img.bytes);
      const e = await db.getEvent(env.DB, id);
      const mail = await sendMail(env, hostInfo.host_email, 'event_created', e, { id, name: hostInfo.host_name }, `${base}/m/${token}`);
      return redirect(`/m/${token}?flash=created&mail=${mail === 'sent' ? 1 : 0}`);
    }
  }

  if ((m = path.match(/^\/m\/([a-z0-9]{20,40})(\/edit|\/delete|\/registrations\.csv|\/registrations\/([a-z0-9]{8,20})\/(cancel|approve|decline))?$/))) {
    const token = m[1];
    const sub = m[2] || '';
    const e = await db.getEventByHostToken(env.DB, token);
    if (!e) return notFound();
    const H = { 'X-Robots-Tag': 'noindex' };
    const opts = { mapsKey: env.GOOGLE_MAPS_API_KEY || '', host: { token } };
    if (!sub && method === 'GET') {
      const key = url.searchParams.get('flash');
      const flash =
        key === 'created'
          ? url.searchParams.get('mail') === '1'
            ? 'イベントを作りました。管理用のリンクをメールで送りました。'
            : 'イベントを作りました。このページの URL が管理用のリンクです。ブックマークしておいてください。'
          : FLASH[key] || '';
      return html(v.adminEventPage(e, await db.listRegistrations(env.DB, e.id), { origin: base, flash, host: { token }, now: nowJst() }), 200, {
        ...H,
        'Set-Cookie': rememberHost(request, token, secure),
      });
    }
    if (!sub && method === 'POST') {
      const r = await saveEventForm(env, ctx, base, e, await request.formData(), { forceFree: true });
      if (r.error) return html(v.adminEventForm(r.data, { ...opts, error: r.error }), 400, H);
      return redirect(`/m/${token}?flash=saved`);
    }
    if (sub === '/edit' && method === 'GET') return html(v.adminEventForm(e, opts), 200, H);
    if (sub === '/delete') {
      const r = await deleteWithConfirm(request, env, e, { action: `/m/${token}/delete`, back: `/m/${token}/edit` });
      if (r) return html(r.html, r.status, H);
      return page(v.messagePage('イベントを削除しました', 'イベントと写真を削除しました。', 200));
    }
    if (sub === '/registrations.csv' && method === 'GET') return registrationsCsv(env, e);
    if (m[3] && method === 'POST') {
      const reg = await env.DB.prepare('SELECT * FROM registrations WHERE id = ? AND event_id = ?').bind(m[3], e.id).first();
      if (!reg) return notFound();
      const c = await regAction(env, ctx, base, reg, m[4]);
      if (c.error) return page(v.messagePage(ACTION_FAILED[m[4]], c.error, 502));
      return redirect(`/m/${token}?flash=${ACTION_FLASH[m[4]]}`);
    }
    return notFound();
  }

  /* 主催者 */
  if (path === '/admin/login') {
    if (!env.ADMIN_PASSWORD) return page(v.messagePage('準備中', '主催者のパスワードが設定されていません。', 503));
    if (method === 'GET') return html(v.adminLoginPage());
    if (method === 'POST') {
      const f = await request.formData();
      if (!(await safeEqual(String(f.get('password') || ''), env.ADMIN_PASSWORD))) {
        await new Promise((r) => setTimeout(r, 800));
        return html(v.adminLoginPage('パスワードが違います。'), 401);
      }
      const exp = Date.now() + SESSION_HOURS * 3600 * 1000;
      return redirect('/admin', { 'Set-Cookie': cookie(await sessionValue(env, exp), SESSION_HOURS * 3600, secure) });
    }
  }
  if (path === '/admin/logout' && method === 'POST') return redirect('/admin/login', { 'Set-Cookie': cookie('', 0, secure) });

  if (path === '/admin' || path.startsWith('/admin/')) {
    if (!(await isAdmin(request, env))) return redirect('/admin/login');
    const H = { 'X-Robots-Tag': 'noindex' };

    if (path === '/admin' && method === 'GET') {
      const flash = { deleted: 'イベントを削除しました。' }[url.searchParams.get('flash')] || '';
      return html(v.adminListPage(await db.listAllEvents(env.DB), { flash }), 200, H);
    }
    if (path === '/admin/events/new' && method === 'GET') return html(v.adminEventForm(null, { mapsKey: env.GOOGLE_MAPS_API_KEY || '', facilities: await db.listFacilities(env.DB) }), 200, H);
    if (path === '/admin/events' && method === 'POST') {
      const f = await request.formData();
      const { data, error } = parseEventForm(f);
      const img = await readImage(f);
      const err = error || img.error || (data.starts_at <= nowJst() ? PAST_START : '');
      if (err) return html(v.adminEventForm(data, { error: err, mapsKey: env.GOOGLE_MAPS_API_KEY || '', facilities: await db.listFacilities(env.DB) }), 400, H);
      const id = await db.createEvent(env.DB, data);
      if (img.bytes) await db.saveImage(env.DB, id, img.type, img.bytes);
      return redirect(`/admin/events/${id}?flash=created`);
    }
    if ((m = path.match(/^\/admin\/events\/([a-z0-9]{4,20})$/))) {
      if (method === 'GET') await sweepHolds(env, ctx, base, m[1]);
      const e = await db.getEvent(env.DB, m[1]);
      if (!e) return notFound();
      if (method === 'GET') {
        const flash = { created: 'イベントを作りました。', ...FLASH }[url.searchParams.get('flash')] || '';
        return html(v.adminEventPage(e, await db.listRegistrations(env.DB, e.id), { origin: base, flash, now: nowJst(), bookings: await db.listEventBookings(env.DB, e.id) }), 200, H);
      }
      if (method === 'POST') {
        const r = await saveEventForm(env, ctx, base, e, await request.formData());
        if (r.error) return html(v.adminEventForm(r.data, { error: r.error, mapsKey: env.GOOGLE_MAPS_API_KEY || '', facilities: await db.listFacilities(env.DB) }), 400, H);
        return redirect(`/admin/events/${e.id}?flash=saved`);
      }
    }
    if ((m = path.match(/^\/admin\/events\/([a-z0-9]{4,20})\/delete$/))) {
      const e = await db.getEvent(env.DB, m[1]);
      if (!e) return notFound();
      const r = await deleteWithConfirm(request, env, e, { action: `/admin/events/${e.id}/delete`, back: `/admin/events/${e.id}/edit`, admin: true });
      if (r) return html(r.html, r.status, H);
      return redirect('/admin?flash=deleted');
    }
    if ((m = path.match(/^\/admin\/events\/([a-z0-9]{4,20})\/edit$/)) && method === 'GET') {
      const e = await db.getEvent(env.DB, m[1]);
      return e ? html(v.adminEventForm(e, { mapsKey: env.GOOGLE_MAPS_API_KEY || '', facilities: await db.listFacilities(env.DB) }), 200, H) : notFound();
    }
    // 参加者を手動で追加する（DM などで受けた申込み）。連絡先は任意。本人・主催者へのメールは送らない
    if ((m = path.match(/^\/admin\/events\/([a-z0-9]{4,20})\/registrations\/new$/))) {
      const e = await db.getEvent(env.DB, m[1]);
      if (!e) return notFound();
      if (method === 'GET') return html(v.manualAddPage(e), 200, H);
      if (method === 'POST') {
        const { values, error, pay } = parseRegForm(await request.formData(), e, true);
        const again = (msg, status = 400) => html(v.manualAddPage(e, { values, error: msg }), status, H);
        if (error) return again(error);
        const r = await db.addManualRegistration(env.DB, e.id, { ...values, ...pay });
        if (!r.ok) return again('このメールアドレスの申込みが、すでにあります。', 409);
        return redirect(`/admin/events/${e.id}?flash=added`);
      }
    }
    // 参加者を直す（名前・連絡先・連絡事項／備考。手動で追加した人は払い方も）
    if ((m = path.match(/^\/admin\/registrations\/([a-z0-9]{8,20})\/edit$/))) {
      const reg = await env.DB.prepare('SELECT * FROM registrations WHERE id = ?').bind(m[1]).first();
      if (!reg || reg.status === 'cancelled') return notFound();
      const e = await db.getEvent(env.DB, reg.event_id);
      if (method === 'GET') return html(v.manualAddPage(e, { reg }), 200, H);
      if (method === 'POST') {
        const manual = reg.source === 'manual';
        const { values, error, pay } = parseRegForm(await request.formData(), e, manual);
        const again = (msg, status = 400) => html(v.manualAddPage(e, { reg, values, error: msg }), status, H);
        if (error) return again(error);
        const r = await db.updateRegistration(env.DB, reg.id, values, manual && (e.onsite_fee_yen || e.fee_yen) ? pay : null);
        if (!r.ok) return again('このメールアドレスの申込みが、すでにあります。', 409);
        return redirect(`/admin/events/${e.id}?flash=edited`);
      }
    }
    if ((m = path.match(/^\/admin\/events\/([a-z0-9]{4,20})\/registrations\.csv$/)) && method === 'GET') {
      const e = await db.getEvent(env.DB, m[1]);
      return e ? registrationsCsv(env, e) : notFound();
    }
    // 「予約する」：コートを予約できる施設の一覧（予約は各施設のページで行う）
    if (path === '/admin/reserve' && method === 'GET') {
      const sp = url.searchParams;
      const place = ['indoor', 'outdoor'].includes(sp.get('place')) ? sp.get('place') : '';
      const q = oneLine(sp.get('q') || '', 60);
      const lat = Number(sp.get('lat')), lng = Number(sp.get('lng'));
      const at = q && sp.get('lat') && sp.get('lng') && validLatLng(lat, lng) ? { lat, lng } : null;
      return html(
        rv.reserveListPage(await db.listFacilities(env.DB), { q, at, sport: oneLine(sp.get('sport') || '', 30), place, racket: sp.get('racket') === '1', mapsKey: env.GOOGLE_MAPS_API_KEY || '' }),
        200,
        H,
      );
    }
    if (path === '/admin/facilities' && method === 'GET') {
      const flash = { created: '施設を追加しました。', saved: '施設を保存しました。', deleted: '施設を削除しました。' }[url.searchParams.get('flash')] || '';
      return html(rv.facilityAdminListPage(await db.listFacilities(env.DB), { flash, mapsKey: env.GOOGLE_MAPS_API_KEY || '' }), 200, H);
    }
    // 位置をまとめて設定（画面で Google から探した緯度・経度を受け取る）
    if (path === '/admin/facilities/locations' && method === 'POST') {
      const f = await request.formData();
      const ids = f.getAll('id'), lats = f.getAll('lat'), lngs = f.getAll('lng');
      let n = 0;
      for (let i = 0; i < Math.min(ids.length, 200); i++) {
        const lat = Number(lats[i]), lng = Number(lngs[i]);
        if (!/^[a-z0-9]{4,20}$/.test(ids[i]) || !validLatLng(lat, lng)) continue;
        await db.setFacilityLocation(env.DB, ids[i], lat, lng);
        n++;
      }
      return new Response(JSON.stringify({ updated: n }), { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...H } });
    }
    if (path === '/admin/facilities/new' && method === 'GET') return html(rv.facilityForm(null, { mapsKey: env.GOOGLE_MAPS_API_KEY || '' }), 200, H);
    if (path === '/admin/facilities' && method === 'POST') {
      const { data, error } = parseFacilityForm(await request.formData());
      if (error) return html(rv.facilityForm(data, { error, mapsKey: env.GOOGLE_MAPS_API_KEY || '' }), 400, H);
      await db.createFacility(env.DB, data);
      return redirect('/admin/facilities?flash=created');
    }
    if ((m = path.match(/^\/admin\/facilities\/([a-z0-9]{4,20})$/))) {
      const fa = await db.getFacility(env.DB, m[1]);
      if (!fa) return notFound();
      if (method === 'GET') return html(rv.facilityForm(fa, { mapsKey: env.GOOGLE_MAPS_API_KEY || '' }), 200, H);
      if (method === 'POST') {
        const { data, error } = parseFacilityForm(await request.formData());
        if (error) return html(rv.facilityForm({ ...data, id: fa.id }, { error, mapsKey: env.GOOGLE_MAPS_API_KEY || '' }), 400, H);
        await db.updateFacility(env.DB, fa.id, data);
        return redirect('/admin/facilities?flash=saved');
      }
    }
    if ((m = path.match(/^\/admin\/facilities\/([a-z0-9]{4,20})\/delete$/))) {
      const fa = await db.getFacility(env.DB, m[1]);
      if (!fa) return notFound();
      if (method === 'POST' && (await request.formData()).get('confirm') === 'yes') {
        await db.deleteFacility(env.DB, fa.id);
        return redirect('/admin/facilities?flash=deleted');
      }
      return html(rv.facilityDeletePage(fa), 200, H);
    }
    // コートの予約の記録
    if (path.startsWith('/admin/bookings')) {
      const forForm = async () => {
        const today = nowJst().slice(0, 10);
        const all = await db.listAllEvents(env.DB);
        // 選べるイベント：開催日が30日前より後のもの（近い順）
        const since = new Date(Date.parse(`${today}T00:00:00Z`) - 30 * 864e5).toISOString().slice(0, 10);
        return { facilities: await db.listFacilities(env.DB), events: all.filter((e) => e.starts_at.slice(0, 10) >= since).reverse() };
      };
      if (path === '/admin/bookings' && method === 'GET') {
        const flash = { created: '予約を記録しました。', saved: '記録を保存しました。', deleted: '記録を削除しました。' }[url.searchParams.get('flash')] || '';
        return html(rv.bookingListPage(await db.listBookings(env.DB), { today: nowJst().slice(0, 10), flash }), 200, H);
      }
      if (path === '/admin/bookings/new' && method === 'GET') {
        const opts = await forForm();
        // 「予約する」の施設から来たら施設を、イベントの画面から来たらイベントと日付・時間を入れておく
        const fid = url.searchParams.get('facility') || '', eid = url.searchParams.get('event') || '';
        const ev = opts.events.find((x) => x.id === eid);
        const fac = opts.facilities.find((x) => x.id === fid) || (ev && matchFacility(ev.venue_name, opts.facilities));
        const pre = { ...(fac ? { facility_id: fac.id } : {}), ...(ev ? { event_id: ev.id, date: ev.starts_at.slice(0, 10), start_time: ev.starts_at.slice(11, 16), end_time: (ev.ends_at || '').slice(11, 16) } : {}) };
        return html(rv.bookingForm(Object.keys(pre).length ? pre : null, opts), 200, H);
      }
      if (path === '/admin/bookings' && method === 'POST') {
        const opts = await forForm();
        const { data, error } = parseBookingForm(await request.formData(), opts);
        if (error) return html(rv.bookingForm(data, { ...opts, error }), 400, H);
        await db.createBooking(env.DB, data);
        return redirect('/admin/bookings?flash=created');
      }
      if ((m = path.match(/^\/admin\/bookings\/([a-z0-9]{4,20})(\/delete)?$/))) {
        const b = await db.getBooking(env.DB, m[1]);
        if (!b) return notFound();
        if (m[2]) {
          if (method === 'POST' && (await request.formData()).get('confirm') === 'yes') {
            await db.deleteBooking(env.DB, b.id);
            return redirect('/admin/bookings?flash=deleted');
          }
          return html(rv.bookingDeletePage(b), 200, H);
        }
        const opts = await forForm();
        if (method === 'GET') return html(rv.bookingForm(b, opts), 200, H);
        if (method === 'POST') {
          const { data, error } = parseBookingForm(await request.formData(), opts);
          if (error) return html(rv.bookingForm({ ...data, id: b.id }, { ...opts, error }), 400, H);
          await db.updateBooking(env.DB, b.id, data);
          return redirect('/admin/bookings?flash=saved');
        }
      }
    }
    if ((m = path.match(/^\/admin\/registrations\/([a-z0-9]{8,20})\/(cancel|approve|decline)$/)) && method === 'POST') {
      const reg = await env.DB.prepare('SELECT * FROM registrations WHERE id = ?').bind(m[1]).first();
      if (!reg) return notFound();
      const c = await regAction(env, ctx, base, reg, m[2]);
      if (c.error) return page(v.messagePage(ACTION_FAILED[m[2]], c.error, 502));
      return redirect(`/admin/events/${reg.event_id}?flash=${ACTION_FLASH[m[2]]}`);
    }
    return notFound();
  }

  return notFound();
}
