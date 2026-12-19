// 共通の小さな道具

/** サービスの表示名（画面・メールに出す名前。ドメイン・URL・リソース名は spolynks のまま） */
export const SERVICE_NAME = 'Spolynk Spot';

export const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';
/** 推測されにくいランダムな文字列 */
export function randomId(len = 10) {
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  let s = '';
  for (const b of bytes) s += ALPHABET[b % ALPHABET.length];
  return s;
}

const pad = (n) => String(n).padStart(2, '0');
/** 今の日本時間を 'YYYY-MM-DDTHH:MM' で */
export function nowJst(now = Date.now()) {
  const d = new Date(now + 9 * 3600 * 1000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

const LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
export const isLocalDateTime = (v) => LOCAL_RE.test(String(v || ''));

const WEEK = '日月火水木金土';
/** '2027-01-17T13:00' → '1月17日(日) 13:00' */
export function fmtDateTime(v, { withYear = false } = {}) {
  const m = LOCAL_RE.exec(String(v || ''));
  if (!m) return '';
  const [, y, mo, d, h, mi] = m;
  const wd = WEEK[new Date(Date.UTC(+y, +mo - 1, +d)).getUTCDay()];
  return `${withYear ? `${y}年` : ''}${+mo}月${+d}日(${wd}) ${h}:${mi}`;
}
export function fmtTime(v) {
  const m = LOCAL_RE.exec(String(v || ''));
  return m ? `${m[4]}:${m[5]}` : '';
}
export function fmtRange(start, end) {
  if (!end) return fmtDateTime(start);
  return start.slice(0, 10) === end.slice(0, 10) ? `${fmtDateTime(start)}〜${fmtTime(end)}` : `${fmtDateTime(start)}〜${fmtDateTime(end)}`;
}
export const yen = (n) => `${Number(n || 0).toLocaleString('ja-JP')}円`;

export const EMAIL_RE = /^[^\s@<>()"',;:]+@[^\s@<>()"',;:]+\.[^\s@<>()"',;:]+$/;
export const normEmail = (v) => String(v || '').trim().toLowerCase();
export const clean = (v, max = 200) => String(v ?? '').replace(/\r\n?/g, '\n').trim().slice(0, max);
export const oneLine = (v, max = 200) => clean(v, max).replace(/\s*\n\s*/g, ' ');

/** 文字列の一致を、長さや内容で時間が変わらないように比べる */
export async function safeEqual(a, b) {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(String(a))),
    crypto.subtle.digest('SHA-256', enc.encode(String(b))),
  ]);
  const x = new Uint8Array(ha), y = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

export async function hmac(key, msg) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(msg));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function getCookie(request, name) {
  const raw = request.headers.get('Cookie') || '';
  for (const part of raw.split(/;\s*/)) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i) === name) return decodeURIComponent(part.slice(i + 1));
  }
  return null;
}

/** CSV の1セル（Excel の数式として解釈されないように先頭を守る） */
export function csvCell(v) {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
