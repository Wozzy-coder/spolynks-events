// Spolynks イベント予約（主催者と参加者をつなぐ申込み受付）。決済は扱わない。
import * as db from './db.js';
import * as v from './views.js';
import { sendMail } from './mail.js';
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
    "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' https://challenges.cloudflare.com https://maps.googleapis.com https://maps.gstatic.com; connect-src 'self' https://*.googleapis.com https://*.gstatic.com; frame-src https://challenges.cloudflare.com https://www.google.com; img-src 'self' data: blob: https://*.googleapis.com https://*.gstatic.com; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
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
    capacity: Number.parseInt(f.get('capacity'), 10),
    fee_yen: Number.parseInt(f.get('fee_yen') || '0', 10),
    description: clean(f.get('description'), 4000),
    status: s('status', 20) || 'draft',
    waitlist_enabled: f.get('waitlist_enabled') === '0' ? 0 : 1,
    // 公開範囲：public は一覧に載せる、private は URL を知っている人だけ
    visibility: f.get('visibility') === 'private' ? 'private' : 'public',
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
  let error = '';
  if (!data.title) error = 'タイトルを入れてください。';
  else if (!isLocalDateTime(data.starts_at)) error = '開始日時を入れてください。';
  else if (data.ends_at && (!isLocalDateTime(data.ends_at) || data.ends_at <= data.starts_at)) error = '終了は開始より後にしてください。';
  else if (data.apply_deadline && (!isLocalDateTime(data.apply_deadline) || data.apply_deadline > data.starts_at)) error = '申込み締切は開始より前にしてください。';
  else if (!data.venue_name) error = '場所を入れてください。';
  else if (!Number.isInteger(data.capacity) || data.capacity < 1 || data.capacity > 500) error = '定員は1〜500で入れてください。';
  else if (!Number.isInteger(data.fee_yen) || data.fee_yen < 0) error = '参加費は0以上の数で入れてください。';
  else if (!['draft', 'open', 'closed', 'cancelled'].includes(data.status)) error = '状態が正しくありません。';
  else if (data.venue_url && !/^https?:\/\//.test(data.venue_url)) error = '会場のURLは http:// か https:// で始めてください。';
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
  };
  let error = '';
  if (!values.name) error = 'お名前を入れてください。';
  else if (!EMAIL_RE.test(values.email)) error = 'メールアドレスを正しく入れてください。';
  else if (!values.phone) error = '電話番号を入れてください。';
  else if (!/^[0-9+\-() ]{6,20}$/.test(values.phone)) error = '電話番号は数字とハイフンで入れてください。';
  return { values, error };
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
  if (forceFree) data.fee_yen = 0;
  const img = await readImage(f);
  const err = error || img.error;
  if (err) return { error: err, data: { ...e, ...data, id: e.id, image_version: e.image_version } };
  const { promoted } = await db.updateEvent(env.DB, e.id, data);
  if (img.bytes) await db.saveImage(env.DB, e.id, img.type, img.bytes);
  else if (f.get('image_remove') === '1') await db.deleteImage(env.DB, e.id);
  const fresh = await db.getEvent(env.DB, e.id);
  notifyPromoted(env, ctx, base, fresh, promoted);
  if (e.status !== 'cancelled' && data.status === 'cancelled') {
    for (const r of await db.listRegistrations(env.DB, e.id))
      if (r.status !== 'cancelled') ctx.waitUntil(sendMail(env, r.email, 'event_cancelled', fresh, r, ''));
  }
  return {};
}

async function registrationsCsv(env, e) {
  const regs = await db.listRegistrations(env.DB, e.id);
  const label = { confirmed: '参加確定', waitlisted: 'キャンセル待ち', cancelled: '取り消し' };
  const lines = [['申込み順', '状態', '名前', 'メール', '電話', '経験', '連絡事項', '申込み日時(UTC)'], ...regs.map((r) => [r.seq, label[r.status], r.name, r.email, r.phone, r.level, r.note, r.created_at])];
  const csv = '\uFEFF' + lines.map((l) => l.map(csvCell).join(',')).join('\r\n') + '\r\n';
  return new Response(csv, {
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="registrations-${e.id}.csv"`, 'Cache-Control': 'no-store', ...SECURITY_HEADERS },
  });
}

/** 主催者（またはイベントを作った人）による申込みの取り消し */
async function cancelByOrganizer(env, ctx, base, reg) {
  const e = await db.getEvent(env.DB, reg.event_id);
  const { changed, promoted } = await db.cancelRegistration(env.DB, reg, 'organizer');
  if (changed) {
    ctx.waitUntil(sendMail(env, reg.email, 'cancelled', e, reg, ''));
    notifyPromoted(env, ctx, base, e, promoted);
  }
}

/**
 * イベントの削除。GET は確認ページだけ出す。確認ページの「削除する」（confirm=yes 付きの POST）のときだけ消す。
 * 参加者（キャンセル待ちを含む）がいるあいだは消さない。申込みの記録が消え、連絡もできなくなるため。
 * 消したら null、そうでなければ出すページ { html, status } を返す。
 */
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
  for (const r of promoted) ctx.waitUntil(sendMail(env, r.email, 'promoted', event, r, `${base}/r/${r.manage_token}`));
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
};

async function route(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = request.method;
  const base = origin(env, url);
  const secure = url.protocol === 'https:';
  let m;

  const file = serveStatic(path, method);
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
    ((method === 'GET' || method === 'POST') && /^\/r\/[a-z0-9]{20,40}\/cancel$/.test(path)) ||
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

  /* 公開ページ */
  if (path === '/' && method === 'GET') {
    const mine = new Set(hostTokens(request));
    return html(v.publicListPage(await db.listPublicEvents(env.DB), { today: nowJst().slice(0, 10), isMine: (e) => !!e.host_token && mine.has(e.host_token) }));
  }

  if ((m = path.match(/^\/e\/([a-z0-9]{4,20})$/)) && method === 'GET') {
    const e = await db.getEvent(env.DB, m[1]);
    if (!e || e.status === 'draft') return notFound();
    // 主催者（ログイン中）には主催者画面、イベントを作った人には管理画面への入口を出す
    let manage = null;
    if (await isAdmin(request, env)) manage = { href: `/admin/events/${e.id}`, label: '主催者画面で開く', text: '主催者としてログインしています。' };
    else if (e.host_token && hostTokens(request).includes(e.host_token)) manage = { href: `/m/${e.host_token}`, label: '管理画面を開く', text: 'あなたが作ったイベントです。' };
    // プライベートは一覧に出さず、検索にも載せない（URL を知っている人だけが開ける）
    return html(v.eventPage(e, { now: nowJst(), origin: base, manage }), 200, e.visibility === 'private' ? { 'X-Robots-Tag': 'noindex, nofollow' } : {});
  }

  if ((m = path.match(/^\/e\/([a-z0-9]{4,20})\/apply$/)) && method === 'GET') {
    const e = await db.getEvent(env.DB, m[1]);
    if (!e || e.status === 'draft') return notFound();
    return html(v.applyPage(e, { now: nowJst(), turnstileSiteKey: env.TURNSTILE_SITE_KEY || '' }), 200, { 'X-Robots-Tag': 'noindex' });
  }
  if ((m = path.match(/^\/e\/([a-z0-9]{4,20})\/apply$/)) && method === 'POST') {
    const e = await db.getEvent(env.DB, m[1]);
    if (!e || e.status === 'draft') return notFound();
    const f = await request.formData();
    const { values, error } = parseApplyForm(f);
    const again = (msg, status = 400) => html(v.applyPage(e, { now: nowJst(), error: msg, values, turnstileSiteKey: env.TURNSTILE_SITE_KEY || '' }), status);
    if (f.get('website')) return again('送信できませんでした。'); // ボット対策
    const blocker = v.applyBlocker(e, nowJst());
    if (blocker) return again(blocker, 409);
    if (error) return again(error);
    if (!(await verifyTurnstile(env, f, request))) return again('確認に失敗しました。もう一度お試しください。');
    const r = await db.register(env.DB, e, values);
    if (!r.ok) {
      if (r.reason === 'duplicate') return again('このメールアドレスでは、すでに申し込まれています。申込み時のURLから内容を確認できます。', 409);
      return again(r.reason === 'full' ? '満員のため受付を終了しました。' : '受付は終了しました。', 409);
    }
    const reg = r.registration;
    const mail = await sendMail(env, reg.email, reg.status, e, reg, `${base}/r/${reg.manage_token}`);
    return redirect(`/r/${reg.manage_token}?done=apply&mail=${mail === 'sent' ? 1 : 0}`);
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
    if (why) return html(v.cancelConfirmPage(reg, e, { error: why }), method === 'POST' ? 409 : 200, H);
    if (method === 'GET') return html(v.cancelConfirmPage(reg, e), 200, H);
    const { changed, promoted } = await db.cancelRegistration(env.DB, reg, 'participant');
    if (changed) {
      ctx.waitUntil(sendMail(env, reg.email, 'cancelled', e, reg, ''));
      notifyPromoted(env, ctx, base, e, promoted);
    }
    return redirect(`/r/${reg.manage_token}?done=cancel`);
  }

  if ((m = path.match(/^\/r\/([a-z0-9]{20,40})$/)) && method === 'GET') {
    const reg = await db.getRegistrationByToken(env.DB, m[1]);
    if (!reg) return notFound();
    const e = await db.getEvent(env.DB, reg.event_id);
    const done = url.searchParams.get('done');
    return html(
      v.registrationPage(reg, e, {
        justApplied: done === 'apply',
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

  if ((m = path.match(/^\/m\/([a-z0-9]{20,40})(\/edit|\/delete|\/registrations\.csv|\/registrations\/([a-z0-9]{8,20})\/cancel)?$/))) {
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
          : { saved: '保存しました。', cancelled: '申込みを取り消しました。' }[key] || '';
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
      await cancelByOrganizer(env, ctx, base, reg);
      return redirect(`/m/${token}?flash=cancelled`);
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
    if (path === '/admin/events/new' && method === 'GET') return html(v.adminEventForm(null, { mapsKey: env.GOOGLE_MAPS_API_KEY || '' }), 200, H);
    if (path === '/admin/events' && method === 'POST') {
      const f = await request.formData();
      const { data, error } = parseEventForm(f);
      const img = await readImage(f);
      const err = error || img.error || (data.starts_at <= nowJst() ? PAST_START : '');
      if (err) return html(v.adminEventForm(data, { error: err, mapsKey: env.GOOGLE_MAPS_API_KEY || '' }), 400, H);
      const id = await db.createEvent(env.DB, data);
      if (img.bytes) await db.saveImage(env.DB, id, img.type, img.bytes);
      return redirect(`/admin/events/${id}?flash=created`);
    }
    if ((m = path.match(/^\/admin\/events\/([a-z0-9]{4,20})$/))) {
      const e = await db.getEvent(env.DB, m[1]);
      if (!e) return notFound();
      if (method === 'GET') {
        const flash = { created: 'イベントを作りました。', saved: '保存しました。', cancelled: '申込みを取り消しました。' }[url.searchParams.get('flash')] || '';
        return html(v.adminEventPage(e, await db.listRegistrations(env.DB, e.id), { origin: base, flash, now: nowJst() }), 200, H);
      }
      if (method === 'POST') {
        const r = await saveEventForm(env, ctx, base, e, await request.formData());
        if (r.error) return html(v.adminEventForm(r.data, { error: r.error, mapsKey: env.GOOGLE_MAPS_API_KEY || '' }), 400, H);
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
      return e ? html(v.adminEventForm(e, { mapsKey: env.GOOGLE_MAPS_API_KEY || '' }), 200, H) : notFound();
    }
    if ((m = path.match(/^\/admin\/events\/([a-z0-9]{4,20})\/registrations\.csv$/)) && method === 'GET') {
      const e = await db.getEvent(env.DB, m[1]);
      return e ? registrationsCsv(env, e) : notFound();
    }
    if ((m = path.match(/^\/admin\/registrations\/([a-z0-9]{8,20})\/cancel$/)) && method === 'POST') {
      const reg = await env.DB.prepare('SELECT * FROM registrations WHERE id = ?').bind(m[1]).first();
      if (!reg) return notFound();
      await cancelByOrganizer(env, ctx, base, reg);
      return redirect(`/admin/events/${reg.event_id}?flash=cancelled`);
    }
    return notFound();
  }

  return notFound();
}
