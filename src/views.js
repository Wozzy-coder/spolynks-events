// 画面（サーバーで HTML を組み立てる。JS なしで動く）
import { policyLines, onsiteAllowed, payMode, ONSITE_MAX_EXTRA } from './stripe.js';
import { ADMIN_FORM_VERSION } from './admin-form-script.js';
import { esc, fmtRange, fmtDateTime, yen, nowJst, SERVICE_NAME } from './util.js';

/** UTC の ISO 時刻 → 日本時間 'YYYY-MM-DDTHH:MM' */
const nowJstOf = (iso) => nowJst(Date.parse(iso));

/** 決済は準備中（あとで Stripe Connect をつなぐ） */
export const PAY_NOTE = 'お支払い方法は準備中です。決まりしだいお知らせします。';
export const PAY_ONLINE_NOTE = 'お申込みのあと、カードでお支払いいただきます。お支払いが済むと参加確定です。';

/** 参加費の下に出す一文。reg を渡すと、その人の支払いの状況 */
export function payNote(e, reg = null) {
  if (reg?.pay_method === 'onsite') return ONSITE_NOTE;
  if (reg?.pay_state === 'paid') return 'お支払い済み';
  if (reg?.pay_state === 'refunded') return `お支払い ${yen(reg.amount_yen)}・返金 ${yen(reg.refund_yen)}`;
  if (reg?.pay_state === 'unpaid' && reg.authorized_until) return 'カードで仮押さえ中（承認されたときに引き落とし）';
  if (reg?.pay_state === 'unpaid') {
    if (reg.status === 'waitlisted') return '繰り上がったら、カードでお支払いいただきます';
    return reg.approval === 'pending' ? 'カード情報の入力待ち' : 'お支払い待ち';
  }
  if (reg && !reg.pay_state && e.pay_online) return 'お支払いは不要です。';
  if (e.pay_online && e.approval_required) return APPROVAL_PAY_NOTE;
  return e.pay_online ? PAY_ONLINE_NOTE : PAY_NOTE;
}

/** 現地払いを選んだ人へ */
export const ONSITE_NOTE = '現地払い（現金のみ）：当日、会場でお支払いください';

/** 参加費の欄（イベントのページ・申込み画面）。現地払いも選べるときは、両方の金額を出す */
function feeHtml(e) {
  if (!e.pay_onsite) return `${esc(yen(e.fee_yen))}<br><span class="muted">${esc(payNote(e))}</span>`;
  if (!e.pay_online) return `${esc(yen(e.onsite_fee_yen))}<br><span class="muted">${esc(ONSITE_NOTE)}</span>`;
  return `<span class="fees"><span>オンライン決済</span><b>${esc(yen(e.fee_yen))}</b><span>現地払い（現金のみ）</span><b>${esc(yen(e.onsite_fee_yen))}</b></span>${
    e.approval_required ? '<span class="muted">オンライン決済は、主催者が承認したときに引き落とします</span>' : ''
  }`;
}

/** 一覧の金額バッジ：オンライン決済の金額。現地払いのみならその金額、どちらもなければ無料 */
function listFee(e) {
  if (Number(e.fee_yen) > 0) return yen(e.fee_yen);
  if (onsiteAllowed(e)) return yen(e.onsite_fee_yen);
  return '無料';
}

/** 主催者のイベント画面の「コート」の行（このイベントにつないだコートの予約の記録） */
function courtHtml(e, list) {
  const rows = list.map((b) => `<a href="/admin/bookings/${esc(b.id)}">${esc(fmtDateTime(`${b.date}T${b.start_time}`))}〜${esc(b.end_time || '')}　${esc(b.facility_name)}　${esc(yen(b.amount_yen))}</a>`);
  const total = list.reduce((t, b) => t + Number(b.amount_yen || 0), 0);
  return `<dt>コート</dt><dd>${rows.length ? `${rows.join('<br>')}${rows.length > 1 ? `<br><span class="muted">合計 ${esc(yen(total))}</span>` : ''}` : '<span class="muted">記録なし</span>'}<br><a class="muted" href="/admin/bookings/new?event=${esc(e.id)}">コートの予約を記録する</a></dd>`;
}

/** 主催者のイベント画面の「参加費」の行 */
function adminFeeHtml(e) {
  const mode = onsiteAllowed(e) ? payMode(e) : 'online';
  if (mode === 'online') return Number(e.fee_yen) > 0 ? `<dt>参加費</dt><dd>${esc(yen(e.fee_yen))}（オンライン決済）</dd>` : '';
  if (mode === 'onsite') return `<dt>参加費</dt><dd>${esc(yen(e.onsite_fee_yen))}（現地払いのみ）</dd>`;
  return `<dt>参加費</dt><dd>${esc(yen(e.fee_yen))}（オンライン決済）<br>${esc(yen(e.onsite_fee_yen))}（現地払い）</dd>`;
}

/** 承認制の有料イベント：申込みのときはカードを仮押さえするだけで、承認したときに引き落とす */
export const APPROVAL_PAY_NOTE = 'お申込みのときにカードで仮押さえし、主催者が承認したときに引き落とします。承認されなかった場合は請求されません。';

/** イベントのページ・申込み画面に出す「承認制」の行 */
const approvalHtml = (e) => (e.approval_required ? '<dt>参加方法</dt><dd>承認制<br><span class="muted">主催者が申込みを確認し、承認すると参加確定です</span></dd>' : '');

/** キャンセル規定（カード払いのイベントだけ） */
const policyHtml = (e) =>
  e.pay_online ? `<dt>キャンセル規定</dt><dd>${e.pay_onsite ? '<span class="muted">オンライン決済で払った場合</span>' : ''}<ul class="policy">${policyLines(e).map((l) => `<li>${esc(l)}</li>`).join('')}</ul></dd>` : '';

const CSS = `
.policy{margin:0;padding-left:1.2em;font-size:14px}
.policy li{margin:2px 0}
.fees{display:grid;grid-template-columns:auto auto;justify-content:start;gap:0 14px;margin-bottom:2px}
.fees b{font-weight:700}
.paysel{border:0;margin:14px 0;padding:0}
.paysel legend{font-weight:700;font-size:14px;margin-bottom:4px;padding:0}
.paysel label{display:flex;align-items:center;gap:10px;font-weight:400;font-size:15px;border:1px solid #c5cfda;border-radius:10px;padding:10px 12px;margin:6px 0;background:#fff;cursor:pointer}
.paysel label:has(input:checked){border-color:var(--navy);box-shadow:inset 0 0 0 1px var(--navy)}
.paysel input{width:auto;margin:0;accent-color:var(--navy)}
.paysel .amt{margin-left:auto;font-weight:700}
.paysel small{display:block;color:var(--gray);font-size:12px}
.pay-box{border:1px solid var(--line);border-radius:12px;padding:16px;margin:16px 0;background:#fff}
.pay-box p{margin:0 0 12px;font-size:14px}
.pay-box form{margin:0}
:root{--navy:#092742;--white:#FEFFFA;--lime:#D2FA00;--gray:#6B7C93;--line:#dde3ea;--red:#b42318}
*{box-sizing:border-box}
body{margin:0;background:var(--white);color:var(--navy);font-family:-apple-system,BlinkMacSystemFont,"Hiragino Sans","Noto Sans JP",sans-serif;line-height:1.7;-webkit-text-size-adjust:100%}
a{color:var(--navy)}
header.top{background:var(--navy);padding:12px 20px}
header.top .in{max-width:760px;margin:0 auto;display:flex;align-items:center;justify-content:space-between;gap:12px}
header.top .brand{display:flex;align-items:center;gap:9px;color:var(--white);text-decoration:none;font-weight:800;font-size:19px;letter-spacing:-.01em;white-space:nowrap}
header.top .brand svg{width:30px;height:30px;flex:none;display:block}
header.top nav{display:flex;white-space:nowrap}
@media (max-width:480px){header.top{padding:12px 16px}header.top .brand{font-size:17px;gap:7px}header.top .brand svg{width:26px;height:26px}header.top nav a{font-size:13px;margin-left:12px}}
@media (max-width:400px){header.top nav a:first-child{display:none}}
header.top nav a{color:var(--white);font-size:14px;text-decoration:none;margin-left:16px}
main{max-width:760px;margin:0 auto;padding:24px 20px 64px}
h1{font-size:24px;line-height:1.4;margin:8px 0 16px}
h2{font-size:18px;margin:28px 0 12px}
.muted{color:var(--gray);font-size:14px}
.card{display:block;border:1px solid var(--line);border-radius:14px;padding:16px 18px;margin:12px 0;text-decoration:none;background:#fff}
a.card:hover{border-color:var(--navy)}
.card .t{font-weight:700;font-size:17px}
.badge{display:inline-block;font-size:12px;font-weight:700;padding:2px 10px;border-radius:999px;background:#eef2f6;color:var(--navy);margin-right:6px;vertical-align:middle}
.badge.ok{background:var(--lime)}
.badge.warn{background:#fff3cd}
.badge.ng{background:#fde2e1;color:var(--red)}
dl.info{display:grid;grid-template-columns:max-content 1fr;gap:6px 12px;margin:0}
.paysel+.muted,.paysel~dl.info{margin-top:12px}
form dl.info{margin-bottom:16px}
dl.info dt{color:var(--gray);font-size:14px;white-space:nowrap}
dl.info dd{margin:0}
.desc{white-space:pre-wrap}
form .f{margin:14px 0}
label{display:block;font-weight:700;font-size:14px;margin-bottom:4px}
label .req{color:var(--red);font-weight:400;margin-left:4px}
input,select,textarea{width:100%;font:inherit;font-size:16px;padding:10px 12px;border:1px solid #c5cfda;border-radius:10px;background:#fff;color:var(--navy)}
textarea{min-height:90px}
.row{display:grid;grid-template-columns:1fr 1fr;gap:12px}
button,.btn{display:inline-block;font:inherit;font-weight:700;font-size:16px;padding:12px 22px;border-radius:999px;border:0;background:var(--navy);color:var(--white);cursor:pointer;text-decoration:none}
button.primary{background:var(--lime);color:var(--navy)}
button.danger{background:#fff;color:var(--red);border:1px solid var(--red)}
button.small,.btn.small{font-size:13px;padding:6px 14px}
.notice{border-radius:12px;padding:12px 16px;margin:16px 0;background:#eef2f6}
.notice.ok{background:#f3fcc7}
.notice.err{background:#fde2e1;color:var(--red)}
.when-where{margin:10px 0 4px;display:grid;gap:6px}
.cta{margin:14px 0 6px}
.cta .muted{margin:8px 0 0;font-size:13px}
.btn.primary,button.primary{background:var(--lime);color:var(--navy)}
.big{display:block;width:100%;text-align:center;padding:14px 22px;font-size:17px}
.back{font-size:14px;color:var(--gray);text-decoration:none}
.apply-ev{display:flex;gap:12px;align-items:center;padding:12px;border:1px solid var(--line);border-radius:14px;background:#fff;text-decoration:none;margin:0 0 18px}
.apply-ev img,.apply-ev .apply-mark{width:56px;height:56px;border-radius:10px;object-fit:cover;flex:none;background:var(--navy);display:flex;align-items:center;justify-content:center}
.apply-ev .apply-mark svg{width:50%;height:50%}
.apply-ev b{display:block;font-size:15px;line-height:1.4}
.apply-ev small{color:var(--gray)}
@media (min-width:561px){.hero .big{display:inline-block;width:auto;min-width:240px}}
.mapbox{margin:18px 0 0}
.mapbox summary{list-style:none;position:relative;cursor:pointer;border-radius:16px;overflow:hidden;border:1px solid var(--line)}
.mapbox summary::-webkit-details-marker{display:none}
.mapbox iframe{display:block;width:100%;height:220px;border:0;pointer-events:none;background:#eef2f6}
.mapbox .place-menu{max-width:none}
.ww{display:flex;gap:8px;align-items:flex-start}
.ww>svg{width:18px;height:18px;flex:none;margin-top:4px;fill:none;stroke:var(--gray);stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.ww details{flex:1;min-width:0}
.place summary{list-style:none;cursor:pointer;text-decoration:underline;text-decoration-color:#c5cfda;text-underline-offset:4px}
.place summary::-webkit-details-marker{display:none}
.place summary:after{content:"";display:inline-block;width:14px;height:14px;margin-left:6px;vertical-align:-2px;background:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%236B7C93' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M3 11l18-8-8 18-2-8z'/%3E%3C/svg%3E") no-repeat center/contain}
.place-menu{margin-top:8px;border:1px solid var(--line);border-radius:12px;background:#fff;overflow:hidden;max-width:280px}
.place-menu a{display:block;padding:11px 14px;text-align:center;font-weight:700;text-decoration:none}
.place-menu a+a{border-top:1px solid var(--line)}
.place-menu a:hover{background:#f2f5f8}
.chip{display:inline-flex;align-items:center;font-size:13px;font-weight:700;padding:4px 12px;border-radius:999px;border:1px solid var(--line);text-decoration:none;background:#fff}
.cover{display:block;width:100%;aspect-ratio:1/1;object-fit:cover;border-radius:16px;background:#eef2f6}
.hero{display:grid;grid-template-columns:220px 1fr;gap:22px;align-items:center;margin-bottom:16px}
.hero h1{margin-bottom:0}
@media (max-width:560px){.hero{grid-template-columns:1fr;gap:12px}}
h2.day{font-size:20px;margin:26px 0 6px}
h2.day span{color:var(--gray);font-weight:400}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
.ev{--sq:112px;display:flex;gap:16px;padding:14px 0;text-decoration:none;color:var(--navy)}
.ev+.ev{border-top:1px solid var(--line)}
.ev-img{flex:none;width:var(--sq);height:var(--sq);border-radius:14px;overflow:hidden;background:var(--navy);display:flex;align-items:center;justify-content:center}
.ev-img img{width:100%;height:100%;object-fit:cover;display:block}
.ev-img svg{width:46%;height:46%}
.ev-body{flex:1;min-width:0;height:var(--sq);display:flex;flex-direction:column;justify-content:space-between;overflow:hidden}
.ev-top{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0;font-size:13px;color:var(--gray)}
.ev-lv{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ev-tags{display:flex;gap:4px;flex:none}
.ev-tags .badge{margin:0}
.badge.fee{background:#f3fcc7}
.badge.mine{background:var(--navy);color:#fff}
.owner-bar{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;background:#eef2f6;border-radius:12px;padding:10px 14px;margin:0 0 16px;font-size:14px}
.ev-t{font-weight:800;font-size:17px;line-height:1.35;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.ev-meta{display:flex;gap:14px;font-size:14px;color:var(--gray);min-width:0;white-space:nowrap}
.ev-meta span{display:inline-flex;align-items:center;gap:5px;min-width:0}
.ev-meta svg{width:16px;height:16px;flex:none;fill:none;stroke:var(--gray);stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.ev-meta span:first-child{flex:none}
.ev-place i{font-style:normal;overflow:hidden;text-overflow:ellipsis}
a.ev:hover .ev-t{text-decoration:underline}
@media (max-width:560px){.ev{--sq:96px;gap:12px}.ev-t{font-size:15px}.ev-meta{font-size:13px;gap:10px}}
.hp{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}
table{width:100%;border-collapse:collapse;font-size:14px}
th,td{text-align:left;padding:8px 6px;border-bottom:1px solid var(--line);vertical-align:top}
th{color:var(--gray);font-weight:400}
.tablewrap{overflow-x:auto}
.badge{white-space:nowrap}
@media (max-width:560px){
.regs thead{display:none}
.regs,.regs tbody{display:block}
.regs tr{display:grid;grid-template-columns:auto 1fr auto;gap:2px 10px;align-items:center;padding:12px 0;border-bottom:1px solid var(--line)}
.regs td{border:0;padding:0}
.regs td.c-no{display:none}
.regs td.c-name{font-weight:700;font-size:15px}
.regs td.c-contact,.regs td.c-level,.regs td.c-note{grid-column:1/-1;color:var(--navy)}
.regs td.c-contact:empty,.regs td.c-level:empty,.regs td.c-note:empty{display:none}
.regs td.c-level:before{content:"経験：";color:var(--gray)}
.regs td.c-note:before{content:"連絡：";color:var(--gray)}
.regs td.c-note.memo:before{content:"備考："}
.regs td.c-act{grid-row:1;grid-column:3}
}
.inline{display:inline}
.acts{display:inline-flex;gap:6px;flex-wrap:wrap;justify-content:flex-end}
.acts button.primary{border:1px solid var(--lime)}
footer{max-width:760px;margin:0 auto;padding:0 20px 40px;color:var(--gray);font-size:12px}
footer a{color:var(--gray);margin-left:16px}
dl.info.legal{grid-template-columns:1fr;gap:2px 0}
dl.info.legal dt{font-weight:700}
dl.info.legal dd{margin:0 0 14px}
dl.info.legal dd ul{margin:0 0 6px;padding-left:1.2em}
@media (min-width:640px){dl.info.legal{grid-template-columns:11em 1fr;gap:12px 16px}dl.info.legal dd{margin:0}}
@media (max-width:560px){.row{grid-template-columns:1fr}dl.info:not(.legal){grid-template-columns:max-content 1fr;gap:6px 10px}}
/* 動き：短く・やわらかく。端末で「動きを減らす」にしている人には出さない */
:root{--ease:cubic-bezier(.2,.8,.2,1);--spring:cubic-bezier(.34,1.4,.64,1)}
@keyframes page-in{from{opacity:0;transform:translateY(8px)}}
@keyframes rise{from{opacity:0;transform:translateY(10px)}}
@keyframes drop{from{opacity:0;transform:translateY(-6px)}}
@keyframes fade{from{opacity:0}}
main{animation:page-in .4s var(--ease) backwards}
.ev,.card{animation:rise .45s var(--ease) backwards}
.ev:nth-of-type(2),.card:nth-of-type(2){animation-delay:.04s}.ev:nth-of-type(3),.card:nth-of-type(3){animation-delay:.08s}.ev:nth-of-type(4),.card:nth-of-type(4){animation-delay:.12s}.ev:nth-of-type(5),.card:nth-of-type(5){animation-delay:.16s}.ev:nth-of-type(n+6),.card:nth-of-type(n+6){animation-delay:.2s}
.notice{animation:drop .4s var(--ease) backwards}
button,.btn,.chip{transition:transform .18s var(--spring),background-color .2s,border-color .2s,box-shadow .25s var(--ease),filter .2s}
button:hover,.btn:hover{box-shadow:0 4px 14px rgba(9,39,66,.14)}
button.primary:hover,.btn.primary:hover{filter:brightness(1.04)}
button:active,.btn:active,.chip:active{transform:scale(.96);box-shadow:none}
.chip:hover{border-color:var(--navy)}
a.card{transition:transform .25s var(--ease),border-color .2s,box-shadow .25s var(--ease)}
a.card:hover{transform:translateY(-2px);box-shadow:0 8px 22px rgba(9,39,66,.08)}
.ev-img img{transition:transform .5s var(--ease)}
a.ev:hover .ev-img img{transform:scale(1.05)}
.ev-t{transition:color .2s}
header.top nav a{transition:opacity .2s}
header.top nav a:hover{opacity:.75}
header.top .brand svg{transition:transform .4s var(--spring)}
header.top .brand:hover svg{transform:rotate(-8deg) scale(1.06)}
input,select,textarea{transition:border-color .2s,box-shadow .2s,background-color .2s}
.place[open] .place-menu,.mapbox[open] .place-menu{animation:drop .22s var(--ease)}
.badge{transition:background-color .25s}
@media (prefers-reduced-motion:reduce){*,*::before,*::after,::backdrop{animation-duration:.01ms!important;animation-delay:0s!important;transition-duration:.01ms!important}}
`;

/** ヘッダーのマーク（ロゴ画像の左の記号だけ。名前は文字で出す。新しいロゴが届いたら差し替える） */
const BRAND_MARK =
  '<svg viewBox="-1 -1 66 66" aria-hidden="true"><defs><mask id="brand-m" maskUnits="userSpaceOnUse" x="-1" y="-1" width="66" height="66"><rect x="-1" y="-1" width="66" height="66" fill="#fff"/><rect x="18" y="30" width="40" height="22" rx="11" fill="none" stroke="#000" stroke-width="10.5" transform="rotate(-20 38 41)"/></mask></defs><g mask="url(#brand-m)"><rect x="6" y="10" width="40" height="22" rx="11" fill="none" stroke="#D2FA00" stroke-width="7" transform="rotate(-20 26 21)"/></g><rect x="18" y="30" width="40" height="22" rx="11" fill="none" stroke="#FEFFFA" stroke-width="7" transform="rotate(-20 38 41)"/></svg>';

export function layout(title, body, { admin = false, extraHead = '' } = {}) {
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}｜${esc(SERVICE_NAME)}</title>
<meta property="og:site_name" content="${esc(SERVICE_NAME)}">
<meta name="robots" content="${admin ? 'noindex,nofollow' : 'index,follow'}">
<link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="apple-touch-icon" href="/apple-touch-icon.png">
<style>${CSS}</style>${extraHead}</head><body>
<header class="top"><div class="in"><a class="brand" href="${admin ? '/admin' : '/'}">${BRAND_MARK}<span>${esc(SERVICE_NAME)}</span></a>
<nav>${admin ? '<a href="/">公開ページ</a><a href="/admin/events/new">イベントを作る</a><a href="/admin/reserve">予約する</a>' : '<a href="/">イベント一覧</a><a href="/new">イベントを作る</a>'}</nav></div></header>
<main>${body}</main>
<footer>${esc(SERVICE_NAME)}<a href="/tokushoho">特定商取引法に基づく表記</a></footer></body></html>`;
}

function seatsBadge(e) {
  if (e.status === 'cancelled') return '<span class="badge ng">中止</span>';
  if (e.status === 'closed') return '<span class="badge">受付終了</span>';
  if (e.status === 'draft') return '<span class="badge">下書き</span>';
  const left = e.capacity - e.confirmed_count;
  if (left > 0) return `<span class="badge ok">残り${left}枠</span>`;
  return e.waitlist_enabled ? '<span class="badge warn">満員・キャンセル待ち受付中</span>' : '<span class="badge ng">満員</span>';
}

export const imageUrl = (e) => (e?.image_version ? `/img/${e.id}?v=${e.image_version}` : '');

const LIST_ICON = {
  clock: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>',
  pin: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg>',
  mark: '<svg viewBox="-1 -1 66 66" aria-hidden="true"><rect x="6" y="10" width="40" height="22" rx="11" fill="none" stroke="#D2FA00" stroke-width="7" transform="rotate(-20 26 21)"/><rect x="18" y="30" width="40" height="22" rx="11" fill="none" stroke="#FEFFFA" stroke-width="7" transform="rotate(-20 38 41)"/></svg>',
};

/** 一覧用の短い状態ラベル */
function listBadge(e) {
  if (e.status === 'cancelled') return '<span class="badge ng">中止</span>';
  if (e.status === 'closed') return '<span class="badge">受付終了</span>';
  const left = e.capacity - e.confirmed_count;
  if (left > 0) return left <= 3 ? `<span class="badge warn">残り${left}枠</span>` : '';
  return e.waitlist_enabled ? '<span class="badge warn">キャンセル待ち</span>' : '<span class="badge ng">満員</span>';
}

const WEEKDAY = ['日曜日', '月曜日', '火曜日', '水曜日', '木曜日', '金曜日', '土曜日'];
function dayHeading(date, today) {
  const [y, m, d] = date.split('-').map(Number);
  const wd = WEEKDAY[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  const t = new Date(`${today}T00:00:00Z`), x = new Date(`${date}T00:00:00Z`);
  const diff = Math.round((x - t) / 86400000);
  const label = diff === 0 ? '今日' : diff === 1 ? '明日' : `${m}月${d}日`;
  return `<h2 class="day">${label}<span> / ${wd}</span></h2>`;
}

/** 一覧の見出し（今日開催中のものも含めて、これからのイベントを日付順に並べる） */
const LIST_TITLE = '開催予定のイベント';

export function publicListPage(events, { today = '', isMine = () => false } = {}) {
  if (!events.length) return layout(LIST_TITLE, `<h1>${LIST_TITLE}</h1><p class="muted">いまは開催予定のイベントはありません。</p>`);
  let html = '', last = '';
  for (const e of events) {
    const date = e.starts_at.slice(0, 10);
    if (date !== last) { html += dayHeading(date, today || date); last = date; }
    const time = e.ends_at ? `${e.starts_at.slice(11, 16)}〜${e.ends_at.slice(11, 16)}` : e.starts_at.slice(11, 16);
    html += `<a class="ev" href="/e/${esc(e.id)}">
<div class="ev-img">${e.image_version ? `<img src="${esc(imageUrl(e))}" alt="" loading="lazy">` : LIST_ICON.mark}</div>
<div class="ev-body">
<div class="ev-top"><span class="ev-lv">${esc(e.level)}</span><span class="ev-tags">${isMine(e) ? '<span class="badge mine">あなたのイベント</span>' : ''}<span class="badge fee">${esc(listFee(e))}</span>${listBadge(e)}</span></div>
<div class="ev-t">${esc(e.title)}</div>
<div class="ev-meta"><span>${LIST_ICON.clock}${esc(time)}</span><span class="ev-place">${LIST_ICON.pin}<i>${esc(e.venue_name)}</i></span></div>
</div></a>`;
  }
  return layout(LIST_TITLE, `<h1 class="sr">${LIST_TITLE}</h1>${html}`);
}

/** 受付できるか。できないときは理由の文 */
export function applyBlocker(e, now) {
  if (e.status === 'cancelled') return 'このイベントは中止になりました。';
  if (e.status !== 'open') return '受付は終了しました。';
  const deadline = e.apply_deadline || e.starts_at;
  if (now >= deadline) return '受付は終了しました。';
  if (e.confirmed_count >= e.capacity && !e.waitlist_enabled) return '満員のため受付を終了しました。';
  return '';
}

export function eventPage(e, { now, origin = '', manage = null }) {
  const blocker = applyBlocker(e, now);
  const full = e.confirmed_count >= e.capacity;
  const cta = blocker
    ? `<div class="notice">${esc(blocker)}</div>`
    : `<div class="cta"><a class="btn primary big" href="/e/${esc(e.id)}/apply">${full ? 'キャンセル待ちで申し込む' : '申し込む'}</a>${full ? '<p class="muted">いまは満員です。キャンセルが出たら申込み順に繰り上がります。</p>' : ''}</div>`;
  const head = `<div>${seatsBadge(e)}${e.level ? `<span class="badge">${esc(e.level)}</span>` : ''}</div>
<h1>${esc(e.title)}</h1>
<div class="when-where"><div class="ww">${LIST_ICON.clock}<span>${esc(fmtRange(e.starts_at, e.ends_at))}</span></div></div>
${cta}`;
  const owner = manage
    ? `<div class="owner-bar"><span>${esc(manage.text)}${e.visibility === 'private' ? '<br><span class="muted">限定公開のイベントです（URL を知っている人だけが開けます）</span>' : ''}</span><a class="btn small" href="${esc(manage.href)}">${esc(manage.label)}</a></div>`
    : '';
  const body = `${owner}${e.image_version ? `<div class="hero"><img class="cover" src="${esc(imageUrl(e))}" alt=""><div>${head}</div></div>` : head}
<dl class="info">
<dt>定員</dt><dd>${esc(e.capacity)}名（参加確定 ${esc(e.confirmed_count - (e.pending_count || 0))}名${e.pending_count ? `・承認待ち ${esc(e.pending_count)}名` : ''}）</dd>
${approvalHtml(e)}
<dt>参加費</dt><dd>${feeHtml(e)}</dd>
${e.apply_deadline ? `<dt>締切</dt><dd>${esc(fmtDateTime(e.apply_deadline))}</dd>` : ''}
${policyHtml(e)}
</dl>
<details class="mapbox"><summary aria-label="地図アプリで開く"><iframe title="地図" loading="lazy" tabindex="-1" src="${esc(mapLinks(locationQuery(e)).embed)}"></iframe></summary>
<div class="place-menu"><a target="_blank" rel="noopener" href="${esc(mapLinks(locationQuery(e)).googleRoute)}">Googleマップ</a><a target="_blank" rel="noopener" href="${esc(mapLinks(locationQuery(e)).appleRoute)}">Appleマップ</a></div></details>
${e.description ? `<h2>内容</h2><div class="desc">${esc(e.description)}</div>` : ''}`;
  const og = `<meta property="og:title" content="${esc(e.title)}"><meta property="og:type" content="website">${
    e.image_version && origin ? `<meta property="og:image" content="${esc(origin + imageUrl(e))}"><meta name="twitter:card" content="summary_large_image">` : ''
  }`;
  const out = layout(e.title, body, { extraHead: og });
  return e.visibility === 'private' ? out.replace('index,follow', 'noindex,nofollow') : out;
}

/** 申込みの入力（「申し込む」を押した次の画面） */
export function applyPage(e, { now, error = '', values = {}, turnstileSiteKey = '' }) {
  const blocker = applyBlocker(e, now);
  const full = e.confirmed_count >= e.capacity;
  const v = (k) => esc(values[k] ?? '');
  const summary = `<a class="apply-ev" href="/e/${esc(e.id)}">${e.image_version ? `<img src="${esc(imageUrl(e))}" alt="">` : `<span class="apply-mark">${LIST_ICON.mark}</span>`}
<span><b>${esc(e.title)}</b><small>${esc(fmtRange(e.starts_at, e.ends_at))}</small></span></a>`;
  const form = blocker
    ? `<div class="notice">${esc(blocker)}</div><p><a href="/e/${esc(e.id)}">イベントのページへもどる</a></p>`
    : `${full ? '<div class="notice">いまは満員です。キャンセルが出たら申込み順に繰り上がり、確定したらお知らせします。</div>' : ''}
${e.approval_required ? '<div class="notice">このイベントは承認制です。主催者が申込みを確認し、承認すると参加確定です。結果はメールでお知らせします。</div>' : ''}
${error ? `<div class="notice err">${esc(error)}</div>` : ''}
<form method="post" action="/e/${esc(e.id)}/apply">
<div class="f"><label for="name">お名前<span class="req">必須</span></label><input id="name" name="name" required maxlength="60" autocomplete="name" value="${v('name')}"></div>
<div class="f"><label for="email">メールアドレス<span class="req">必須</span></label><input id="email" name="email" type="email" required maxlength="120" autocomplete="email" inputmode="email" value="${v('email')}"></div>
<div class="f"><label for="phone">電話番号<span class="req">必須</span></label><input id="phone" name="phone" type="tel" required maxlength="20" autocomplete="tel" inputmode="tel" placeholder="090-1234-5678" value="${v('phone')}"></div>
<div class="f"><label for="note">主催者への連絡（任意）</label><textarea id="note" name="note" maxlength="500">${v('note')}</textarea></div>
<div class="hp" aria-hidden="true"><label for="website">website</label><input id="website" name="website" tabindex="-1" autocomplete="off"></div>
${turnstileSiteKey ? `<div class="f"><div class="cf-turnstile" data-sitekey="${esc(turnstileSiteKey)}"></div></div>` : ''}
${payChoiceHtml(e, { full, values })}
<button class="primary big" type="submit">${full ? 'キャンセル待ちで申し込む' : e.pay_online && !e.pay_onsite ? (e.approval_required ? 'カード情報の入力へ進む' : 'お支払いへ進む') : 'この内容で申し込む'}</button>
</form>`;
  const extraHead = turnstileSiteKey && !blocker ? '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>' : '';
  return layout('申込み', `<p><a class="back" href="/e/${esc(e.id)}">← もどる</a></p><h1>${full ? 'キャンセル待ちに申し込む' : '申し込む'}</h1>${summary}${form}`, { extraHead });
}

const HOLD_PROMOTED_TEXT = '12時間以内';

/** 申込み画面の支払いの説明（現地払いも選べるときは、払い方を選ぶ欄） */
function payChoiceHtml(e, { full, values = {} }) {
  if (!e.pay_online && !e.pay_onsite) return '';
  const cardText = full
    ? `キャンセル待ちの間はお支払い不要です。繰り上がったら、${HOLD_PROMOTED_TEXT}にカードでお支払いいただきます。`
    : e.approval_required
      ? `次の画面でカード情報を入力してください。参加費（${esc(yen(e.fee_yen))}）を仮押さえし、主催者が承認したときに引き落とします。承認されなかった場合は請求されません。席は30分お取りします。`
      : `次の画面でカード（${esc(yen(e.fee_yen))}）をお支払いください。席は30分お取りします。お支払いが済むと参加確定です。`;
  if (!e.pay_onsite) return `<dl class="info">${policyHtml(e)}</dl><p class="muted">${cardText}</p>`;
  const onsiteText = `参加費（${esc(yen(e.onsite_fee_yen))}）は、当日、会場でお支払いください。`;
  if (!e.pay_online) return `<p class="muted">${onsiteText}</p>`;
  const onsite = values.pay_method === 'onsite';
  return `<fieldset class="paysel"><legend>お支払い方法</legend>
<label><input type="radio" name="pay_method" value="card"${onsite ? '' : ' checked'}><span>オンライン決済${full ? '<small>キャンセル待ちの間はお支払い不要</small>' : ''}</span><span class="amt">${esc(yen(e.fee_yen))}</span></label>
<label><input type="radio" name="pay_method" value="onsite"${onsite ? ' checked' : ''}><span>現地払い（現金のみ）</span><span class="amt">${esc(yen(e.onsite_fee_yen))}</span></label>
</fieldset>
${full || e.approval_required ? `<p class="muted">オンライン決済：${cardText}</p>` : ''}
<dl class="info">${policyHtml(e)}</dl>`;
}

const REG_STATUS = {
  confirmed: ['ok', '参加確定'],
  waitlisted: ['warn', 'キャンセル待ち'],
  cancelled: ['ng', '取り消し済み'],
};

export function registrationPage(reg, e, { justApplied = false, justPaid = false, payError = false, holdUntil = '', now = '', justCancelled = false, position = 0, mailState = '' }) {
  const held = reg.pay_state === 'unpaid' && !!reg.authorized_until; // 承認待ちでカードを仮押さえ中
  const awaiting = reg.status === 'confirmed' && reg.pay_state === 'unpaid' && !held; // カードの支払い（入力）待ち
  const pending = reg.status === 'confirmed' && reg.approval === 'pending' && !awaiting; // 承認待ち
  const payWord = reg.approval === 'pending' ? 'カード情報の入力' : 'お支払い';
  const [cls, label] = awaiting
    ? ['warn', `${payWord}待ち`]
    : pending
      ? ['warn', '承認待ち']
      : reg.status === 'cancelled' && reg.approval === 'declined'
        ? ['ng', '見送り']
        : REG_STATUS[reg.status];
  const PENDING_LEAD = '主催者が承認すると参加確定です。結果はメールでお知らせします。';
  let lead = '';
  if (justPaid && held) lead = `<div class="notice ok">カードの仮押さえが済み、お申込みを受け付けました。${PENDING_LEAD}承認されたときに引き落とされます。</div>`;
  else if (justPaid) lead = '<div class="notice ok">お支払いが完了しました。参加が確定しました。</div>';
  else if (awaiting && payError) lead = `<div class="notice err">${payWord}の画面を開けませんでした。時間をおいて、下のボタンをもう一度押してください。</div>`;
  else if (justApplied && awaiting) lead = `<div class="notice">お申込みを受け付けました。${reg.approval === 'pending' ? 'カード情報を入力すると、お申込み完了です。' : 'お支払いが済むと参加確定です。'}</div>`;
  else if (justApplied && pending) lead = `<div class="notice">お申込みを受け付けました。${PENDING_LEAD}</div>`;
  else if (justApplied && reg.status === 'confirmed') lead = '<div class="notice ok">お申込みありがとうございます。参加が確定しました。</div>';
  if (justApplied && reg.status === 'waitlisted') lead = `<div class="notice">キャンセル待ち（${position}番目）で受け付けました。繰り上がったら参加確定になります。${reg.approval === 'pending' ? '承認制のため、主催者の承認も必要です。' : ''}</div>`;
  if (!lead && reg.status === 'cancelled' && reg.approval === 'declined')
    lead = `<div class="notice">${reg.cancelled_by === 'system' ? '期限までに主催者の承認が得られなかったため、' : ''}今回はご参加いただけないことになりました。</div>`;
  if (justCancelled) lead = '<div class="notice">申込みを取り消しました。</div>';
  // このページには取り消しボタンを出さない（取り消しは確認メールの「キャンセルする」から）
  const cancelNote =
    reg.status !== 'cancelled' && e.status !== 'cancelled'
      ? '<p class="muted">キャンセルは、確認メールの「キャンセルする」からできます。</p>'
      : '';
  const payBox =
    awaiting && e.status !== 'cancelled' && (!now || now < e.starts_at)
      ? `<div class="pay-box"><p>${
          reg.approval === 'pending'
            ? `${holdUntil ? `<b>${esc(fmtDateTime(holdUntil))}</b> までに` : ''}カード情報を入力してください。参加費を仮押さえし、主催者が承認したときに引き落とします（承認されなかった場合は請求されません）。${holdUntil ? '期限を過ぎると申込みは取り消され、席は次の方に回ります。' : ''}`
            : holdUntil
              ? `<b>${esc(fmtDateTime(holdUntil))}</b> までにお支払いください。過ぎると申込みは取り消され、席は次の方に回ります。`
              : 'お支払いが済むと参加確定です。'
        }</p>
<form method="post" action="/r/${esc(reg.manage_token)}/pay"><button class="primary big" type="submit">${payWord}へ進む（${esc(yen(reg.amount_yen))}）</button></form></div>`
      : '';
  const body = `${lead}<h1>申込み内容</h1>
<p><span class="badge ${cls}">${label}</span>${reg.status === 'waitlisted' && position ? `<span class="muted">${position}番目</span>` : ''}</p>${payBox}
<dl class="info">
<dt>イベント</dt><dd><a href="/e/${esc(e.id)}">${esc(e.title)}</a>${e.status === 'cancelled' ? ' <span class="badge ng">中止</span>' : ''}</dd>
<dt>日時</dt><dd>${esc(fmtRange(e.starts_at, e.ends_at))}</dd>
<dt>場所</dt><dd>${esc(e.venue_name)}</dd>
${reg.approval ? approvalHtml({ approval_required: 1 }) : ''}
<dt>参加費</dt><dd>${esc(yen(reg.pay_state || reg.pay_method === 'onsite' ? reg.amount_yen : e.fee_yen))}<br><span class="muted">${esc(payNote(e, reg))}</span></dd>
<dt>お名前</dt><dd>${esc(reg.name)}</dd>
${reg.pay_state ? policyHtml({ ...e, pay_online: true }) : ''}
</dl>${cancelNote}`;
  return layout('申込み内容', body, { extraHead: '<meta name="referrer" content="same-origin">' }).replace('index,follow', 'noindex,nofollow');
}

/** 確認メールの「キャンセルする」から開く確認ページ。ここで「取り消す」を押したときだけ取り消す */
export function cancelConfirmPage(reg, e, { error = '', refund = null } = {}) {
  const back = `<p><a class="back" href="/r/${esc(reg.manage_token)}">← 申込み内容にもどる</a></p>`;
  const info = `<dl class="info">
<dt>イベント</dt><dd>${esc(e.title)}</dd>
<dt>日時</dt><dd>${esc(fmtRange(e.starts_at, e.ends_at))}</dd>
<dt>お名前</dt><dd>${esc(reg.name)}</dd>
${
  refund
    ? refund.rate === 0
      ? '<dt>返金</dt><dd><b>返金なし</b><br><span class="muted">開催日の当日のキャンセルのため</span></dd>'
      : `<dt>返金</dt><dd><b>${esc(yen(refund.amount))}</b><br><span class="muted">お支払い ${esc(yen(refund.paid))} から決済手数料 ${esc(yen(refund.fee))} を引いた額の${refund.rate}%。カード会社によって、反映まで数日かかることがあります</span></dd>`
    : reg.pay_state === 'unpaid' && reg.authorized_until
      ? '<dt>料金</dt><dd>カードの仮押さえを取り消します。請求はありません</dd>'
      : reg.pay_state === 'unpaid'
        ? '<dt>料金</dt><dd>お支払い前のため、かかりません</dd>'
        : ''
}
${reg.pay_state ? policyHtml({ ...e, pay_online: true }) : ''}
</dl>`;
  const body = error && !refund
    ? `${back}<h1>キャンセル</h1><div class="notice">${esc(error)}</div>${info}`
    : `${back}${error ? `<div class="notice err">${esc(error)}</div>` : ''}<h1>申込みを取り消しますか？</h1>${info}
<p class="muted">${reg.status === 'waitlisted' ? 'キャンセル待ちから外れます。' : '取り消すと、席はキャンセル待ちの方に回ります。'}取り消したあとは元に戻せません。</p>
<form method="post" action="/r/${esc(reg.manage_token)}/cancel"><button class="danger" type="submit">取り消す</button></form>`;
  return layout('キャンセル', body, { extraHead: '<meta name="referrer" content="same-origin">' }).replace('index,follow', 'noindex,nofollow');
}

/** イベントを消す前の確認ページ。ここで「削除する」を押したときだけ消す（編集画面の「削除する」はこのページを開くだけ） */
export function deleteConfirmPage(e, { action, back, admin = false, error = '' }) {
  const info = `<dl class="info">
<dt>イベント</dt><dd>${esc(e.title)}</dd>
<dt>日時</dt><dd>${esc(fmtRange(e.starts_at, e.ends_at))}</dd>
<dt>場所</dt><dd>${esc(e.venue_name)}</dd>
</dl>`;
  const backLink = `<p><a class="back" href="${esc(back)}">← もどる</a></p>`;
  const body = error
    ? `${backLink}<h1>イベントを削除できません</h1><div class="notice err">${esc(error)}</div>${info}`
    : `${backLink}<h1>このイベントを削除しますか？</h1>${info}
<p class="muted">写真や取り消し済みの申込みの記録もいっしょに消えます。削除したあとは元に戻せません。</p>
<form method="post" action="${esc(action)}"><input type="hidden" name="confirm" value="yes"><button class="danger" type="submit">削除する</button></form>
<p style="margin-top:16px"><a href="${esc(back)}">やめる</a></p>`;
  return layout('イベントの削除', body, { admin }).replace('index,follow', 'noindex,nofollow');
}

/** 特定商取引法に基づく表記。contact は問い合わせ先のメールアドレス（変数 CONTACT_EMAIL） */
export function tokushohoPage({ contact = '' } = {}) {
  const ON_REQUEST = '請求があった場合には、遅滞なく開示します';
  const rows = [
    ['販売事業者', 'Wozzy'],
    ['運営統括責任者', '魚島 琉生'],
    ['所在地', ON_REQUEST],
    ['電話番号', ON_REQUEST],
    ['メールアドレス', contact ? `<a href="mailto:${esc(contact)}">${esc(contact)}</a>` : '準備中', true],
    ['販売価格', '各イベントのページに表示する参加費（税込）'],
    ['参加費以外に必要な料金', '会場までの交通費、インターネットの通信料などは、お客様のご負担となります'],
    ['お支払い方法', 'クレジットカード（Stripe）。イベントによっては、当日、会場でのお支払い（現地払い・現金のみ）も選べます'],
    ['お支払いの時期', 'お申込みのとき（キャンセル待ちの場合は、繰り上がったとき）。現地払いを選んだ場合は、開催当日に会場で。承認制のイベントは、お申込みのときにカードで参加費を仮押さえし、主催者が承認したときに引き落とします。承認されなかった場合は請求しません'],
    ['サービスの提供時期', '各イベントのページに記載の日時'],
    [
      'お申込みの有効期限',
      'お申込みから35分以内（キャンセル待ちから繰り上がった場合は12時間以内）にお支払い（承認制のイベントはカード情報の入力）がない場合、お申込みは取り消されます。承認制のイベントで、期限（カードの仮押さえの期限、または開始時刻）までに主催者が承認しなかった場合も、お申込みは取り消され、請求はありません',
    ],
    [
      'キャンセル・返金',
      `<ul>
<li>開催日の3日前 23:59 まで：全額返金</li>
<li>開催日の前日 23:59 まで：50%返金</li>
<li>開催日の当日のキャンセル・連絡なしの欠席：返金なし</li>
<li>お客様のご都合による返金は、お支払い額から決済手数料（3.6%）を差し引いた額をもとに計算します</li>
<li>主催者の都合でイベントを中止した場合：全額返金</li>
</ul>キャンセルは、お申込みの確認メールの「キャンセルする」からできます。返金はお支払いに使ったカードに行います。カード会社によって、反映まで数日かかることがあります。`,
      true,
    ],
  ];
  return layout(
    '特定商取引法に基づく表記',
    `<h1>特定商取引法に基づく表記</h1><dl class="info legal">${rows.map(([k, v, raw]) => `<dt>${esc(k)}</dt><dd>${raw ? v : esc(v)}</dd>`).join('')}</dl>`,
  );
}

export function messagePage(title, text, status = 200) {
  return { html: layout(title, `<h1>${esc(title)}</h1><p>${esc(text)}</p><p><a href="/">イベント一覧へ</a></p>`), status };
}

/** 参加者がイベントを作る機能（/new）は準備中 */
export function hostEventsComingSoonPage() {
  return layout(
    'イベントを作る',
    '<h1>イベントを作る</h1><div class="notice">イベントを作る機能は準備中です。使えるようになるまで、もうしばらくお待ちください。</div><p><a href="/">開催予定のイベントを見る</a></p>',
  );
}

// 公開前（SITE_HIDDEN）に、主催者以外に見せるページ
export function hiddenPage() {
  return layout('準備中', '<h1>準備中</h1><p>このサイトはまだ公開していません。公開まで、もうしばらくお待ちください。</p>');
}

/* ---------- 主催者の画面 ---------- */

export function adminLoginPage(error = '') {
  return layout(
    '主催者ログイン',
    `<h1>主催者ログイン</h1>${error ? `<div class="notice err">${esc(error)}</div>` : ''}
<form method="post" action="/admin/login"><div class="f"><label for="password">パスワード</label><input id="password" name="password" type="password" required autocomplete="current-password"></div>
<button type="submit">ログイン</button></form>`,
    { admin: true },
  );
}

export function adminListPage(events, { flash = '' } = {}) {
  const rows = events
    .map(
      (e) => `<a class="card" href="/admin/events/${esc(e.id)}"><div>${seatsBadge(e)}${e.visibility === 'private' ? '<span class="badge">限定公開</span>' : ''}${e.approval_required ? '<span class="badge">承認制</span>' : ''}</div><div class="t">${esc(e.title)}</div>
<div class="muted">${esc(fmtRange(e.starts_at, e.ends_at))}　確定 ${e.confirmed_count - (e.pending_count || 0)}/${e.capacity}名${e.pending_count ? `　承認待ち ${e.pending_count}名` : ''}　キャンセル待ち ${e.waitlisted_count}名</div></a>`,
    )
    .join('');
  return layout(
    'イベント管理',
    `${flash ? `<div class="notice ok">${esc(flash)}</div>` : ''}<h1>イベント管理</h1><p><a class="btn" href="/admin/events/new">イベントを作る</a></p>${rows || '<p class="muted">まだイベントがありません。</p>'}
<form method="post" action="/admin/logout" style="margin-top:40px"><button class="small danger" type="submit">ログアウト</button></form>`,
    { admin: true },
  );
}

/** 地図のリンク（API キー不要の公式 URL） */
export function mapLinks(query) {
  const q = encodeURIComponent(query);
  return {
    google: `https://www.google.com/maps/search/?api=1&query=${q}`,
    apple: `https://maps.apple.com/?q=${q}`,
    // 経路（出発地を省くと、どちらのアプリも現在地から案内する）
    googleRoute: `https://www.google.com/maps/dir/?api=1&destination=${q}`,
    appleRoute: `https://maps.apple.com/?daddr=${q}`,
    embed: `https://www.google.com/maps?q=${q}&output=embed`,
  };
}
const locationQuery = (e) => [e?.venue_name, e?.venue_address].filter(Boolean).join(' ');

const ICON = {
  pin: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg>',
  text: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 6h14M5 11h14M5 16h9"/></svg>',
  yen: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4l6 8 6-8M12 12v8M8 13h8M8 17h8"/></svg>',
  users: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14a6.5 6.5 0 0 1 3.5 6"/></svg>',
  level: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 20v-5M12 20V10M19 20V4"/></svg>',
  wait: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>',
  photo: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3"/><circle cx="9" cy="10.5" r="1.8"/><path d="M21 16l-5-5-8 8"/></svg>',
  check: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M8.5 12.2l2.4 2.4 4.8-5"/></svg>',
  stop: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5h14v14H5z"/><path d="M9 12h6"/></svg>',
  card: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5.5" width="18" height="13" rx="2.5"/><path d="M3 10h18M7 15h4"/></svg>',
  globe: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 2.6 3.5 5.4 3.5 8.5s-1 5.9-3.5 8.5c-2.5-2.6-3.5-5.4-3.5-8.5s1-5.9 3.5-8.5z"/></svg>',
};

export const FORM_CSS = `
.ef{max-width:640px;margin:0 auto}
.ef-top{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:4px}
.ef-top a{font-size:14px;color:var(--gray);text-decoration:none}
.pill{appearance:none;-webkit-appearance:none;width:auto;font-size:13px;font-weight:700;padding:6px 30px 6px 14px;border-radius:999px;border:1px solid var(--line);background:#fff url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12'%3E%3Cpath d='M3 4.5l3 3 3-3' fill='none' stroke='%23092742' stroke-width='1.6'/%3E%3C/svg%3E") no-repeat right 10px center/12px}
.pill.st-open{background-color:var(--lime);border-color:var(--lime)}
.ef-title{resize:none;overflow:hidden;min-height:0;line-height:1.35;border:0;background:transparent;padding:6px 0;font-size:30px;font-weight:800;letter-spacing:-.01em;border-radius:0}
.ef-title::placeholder{color:#b9c3cf}
.ef-title:focus{outline:none;box-shadow:inset 0 -2px 0 var(--lime)}
.box{background:#fff;border:1px solid var(--line);border-radius:16px;margin:12px 0;overflow:hidden}
.box svg{width:20px;height:20px;flex:none;fill:none;stroke:var(--gray);stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
.when{display:grid;grid-template-columns:auto 1fr;gap:0}
.when .lbl{padding:14px 16px;color:var(--gray);font-size:14px;display:flex;align-items:center}
.when .val{display:flex;align-items:center;gap:8px;padding:8px 12px 8px 0;min-width:0}
.when .val input,.when .val select{width:auto;min-width:0;border:0;background:#f2f5f8;border-radius:10px;padding:8px 12px;font:inherit;font-size:16px;font-weight:700;color:var(--navy);font-variant-numeric:tabular-nums;-webkit-appearance:none;appearance:none;min-height:40px}
.when .val select{cursor:pointer;text-align:center}
.ef input::-webkit-date-and-time-value{text-align:left}
.when .val .dash{color:var(--gray)}
.when .sep{grid-column:1/-1;border-top:1px solid var(--line)}
.tz{font-size:12px;color:var(--gray);margin-left:auto;padding-right:4px}
.loc{display:flex;align-items:center;gap:12px;padding:6px 16px}
.loc input{border:0;padding:10px 0;font-weight:700;background:transparent}
.loc-in{flex:1;min-width:0}
.loc-addr{font-size:12px;color:var(--gray);margin:-6px 0 8px}
.loc-addr:empty{display:none}
.loc-list{border-top:1px solid var(--line)}
.loc-list button{display:block;width:100%;text-align:left;background:#fff;color:var(--navy);border:0;border-radius:0;padding:10px 16px 10px 48px;font-size:14px;font-weight:400}
.loc-list button+button{border-top:1px solid #eef2f6}
.loc-list button:hover,.loc-list button[aria-selected=true]{background:#f2f5f8}
.loc-list b{display:block;font-weight:700}
.loc-list small{color:var(--gray)}
.loc-list .by{padding:6px 16px;text-align:right;font-size:11px;color:var(--gray)}
.loc input:focus{outline:none}
.loc input::placeholder{font-weight:400;color:var(--gray)}
.map{display:none;border-top:1px solid var(--line)}
.map.on{display:block}
.map iframe{display:block;width:100%;height:200px;border:0;background:#eef2f6}
.map .links{display:flex;gap:8px;padding:10px 16px;flex-wrap:wrap}
.chip{display:inline-flex;align-items:center;gap:6px;font-size:13px;font-weight:700;padding:6px 12px;border-radius:999px;border:1px solid var(--line);text-decoration:none;background:#fff}
.desc-box{display:flex;gap:12px;padding:14px 16px;align-items:flex-start}
.desc-box textarea{border:0;padding:0;min-height:110px;resize:vertical;background:transparent}
.desc-box textarea:focus{outline:none}
.tpl-open{display:flex;justify-content:flex-end;margin:8px 2px 0}
.tpl{margin:auto;width:min(560px,calc(100% - 24px));max-height:min(88vh,760px);border:0;border-radius:18px;padding:0;background:#fff;color:var(--navy);font-weight:400;display:none}
.tpl[open]{display:flex;flex-direction:column}
.tpl::backdrop{background:rgba(11,37,64,.45)}
.tpl-h{display:flex;align-items:center;justify-content:space-between;padding:16px 20px 10px;font-size:17px;font-weight:800}
.tpl-b{overflow:auto;padding:0 20px 12px}
.tpl-sec{font-size:13px;font-weight:800;color:var(--gray);margin:14px 0 6px}
.tpl-f{display:block;margin:0 0 10px;font-weight:700;font-size:13px}
.tpl-f select{margin-top:4px}
.tpl-info{font-size:13px;color:var(--gray);margin:4px 0 0;white-space:pre-line}
.tpl-items{display:flex;flex-wrap:wrap;gap:8px}
.tpl-items label{position:relative;display:inline-flex;margin:0;padding:8px 14px;border:1.5px solid var(--line);border-radius:999px;font-size:14px;font-weight:700;cursor:pointer;background:#fff}
.tpl-items input{position:absolute;left:0;top:0;width:1px;height:1px;opacity:0}
.tpl-items label:has(:checked){background:var(--navy);border-color:var(--navy);color:#fff}
.tpl-items label:has(:focus-visible){outline:2px solid var(--navy);outline-offset:2px}
.tpl-pre{width:100%;min-height:220px;font-size:14px;line-height:1.6;background:#f7f9fb;border:1px solid var(--line);border-radius:12px;padding:12px;white-space:pre-wrap;resize:vertical}
.tpl-note{font-size:12px;color:var(--gray);margin:6px 0 0}
.tpl-foot{display:flex;gap:10px;padding:12px 20px calc(14px + env(safe-area-inset-bottom));border-top:1px solid var(--line)}
.tpl-foot button{flex:1}
.opts-h{font-size:13px;color:var(--gray);font-weight:700;margin:22px 4px 6px;display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.help-btn{width:20px;height:20px;padding:0;border-radius:50%;border:1.5px solid var(--gray);background:transparent;color:var(--gray);font-size:12px;font-weight:800;line-height:17px;text-align:center}
.help-btn:hover{border-color:var(--navy);color:var(--navy)}
.help-modal{margin:auto;width:min(520px,calc(100% - 32px));max-height:min(80vh,640px);overflow:auto;border:0;border-radius:16px;padding:0 20px 20px;background:#fff;color:var(--navy);font-weight:400;font-size:14px;line-height:1.65;box-shadow:0 12px 40px rgba(9,39,66,.25)}
.help-modal::backdrop{background:rgba(9,39,66,.45)}
.help-head{position:sticky;top:0;display:flex;align-items:center;justify-content:space-between;gap:12px;background:#fff;padding:16px 0 10px;margin-bottom:4px;border-bottom:1px solid var(--line)}
.help-head h2{margin:0;font-size:17px}
.help-close{width:32px;height:32px;padding:0;border-radius:50%;background:#eef2f6;color:var(--navy);font-size:18px;line-height:32px}
.help-modal dl{margin:10px 0 0}
.help-modal dt{font-weight:700;margin-top:12px}
.help-modal dd{margin:2px 0 0}
.opt{display:flex;align-items:center;gap:12px;padding:4px 16px;min-height:54px}
.opt+.opt{border-top:1px solid var(--line)}
.opt .k{flex:1;font-weight:700;font-size:15px}
.opt .k small{display:block;font-weight:400;color:var(--gray);font-size:12px;line-height:1.4}
.opt input:not([type=checkbox]),.opt select{font:inherit;font-size:16px;font-weight:700;color:var(--navy);font-variant-numeric:tabular-nums;-webkit-appearance:none;appearance:none}
.opt input:not([type=checkbox]){width:11em;text-align:right;border:0;background:transparent;padding:8px 0}
.opt input::placeholder{color:var(--gray);font-weight:700}
.opt input[type=number]{-moz-appearance:textfield}
.opt input::-webkit-inner-spin-button,.opt input::-webkit-outer-spin-button{-webkit-appearance:none;margin:0}
.opt input:focus{outline:none;box-shadow:inset 0 -2px 0 var(--lime)}
.opt input[type=datetime-local]{width:auto;min-height:40px}
.opt .u{color:var(--gray);font-size:14px;margin-left:-6px}
.opt input[type=number].opt-n,.opt .opt-n{width:6.5em}
.opt input[readonly]{cursor:pointer}
.opt select{flex:none;width:auto;min-width:0;border:0;padding:8px 20px 8px 0;text-align:right;text-align-last:right;cursor:pointer;background:transparent url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12'%3E%3Cpath d='M3 4.5l3 3 3-3' fill='none' stroke='%23092742' stroke-width='1.6'/%3E%3C/svg%3E") no-repeat right 2px center/12px}
.opt select:focus{outline:none;box-shadow:inset 0 -2px 0 var(--lime)}
.opt+.fee-lock,.fee-lock+.opt{border-top:1px solid var(--line)}
.box[data-free] [data-paid],.box:has(.pm-online:checked) [data-onsite-fee]{display:none}
.box:not(:has(.pm-both:checked)) .k-both,.box[data-free] .k-both,.box:has(.pm-both:checked):not([data-free]) .k-one{display:none}
.opt .k{white-space:nowrap}
@media (max-width:430px){.opt.pm{flex-wrap:wrap;padding-bottom:10px}.opt.pm select{flex:1 1 100%;margin-left:32px;text-align:left;text-align-last:left;background-color:#f2f5f8;border-radius:10px;padding:8px 32px 8px 12px;background-position:right 12px center}}
.fee-lock .stripe{display:none;padding:14px 16px 16px;border-top:1px solid var(--line);background:#f7f9fb}
.fee-lock.show .stripe{display:block}
.stripe p{margin:0 0 12px;font-size:14px}
.stripe .stripe-h{margin:0 0 4px;font-weight:700;font-size:15px}
.stripe-btns{display:flex;flex-wrap:wrap;gap:8px}
.stripe-btns button{font-size:14px;padding:10px 18px}
.stripe .stripe-msg{margin:10px 0 0}
.fld{display:block;padding:10px 16px}
.fld+.fld{border-top:1px solid var(--line)}
.fld>span{display:block;font-size:13px;color:var(--gray);font-weight:700}
.fld small{display:block;font-weight:400;font-size:12px;line-height:1.4}
.fld input{width:100%;box-sizing:border-box;border:0;background:transparent;color:var(--navy);font-size:16px;padding:6px 0}
.fld input:focus{outline:none;box-shadow:inset 0 -2px 0 var(--lime)}
.sw{position:relative;width:46px;height:28px;flex:none}
.sw input{position:absolute;inset:0;opacity:0;margin:0;cursor:pointer;width:100%;height:100%}
.sw span{position:absolute;inset:0;border-radius:999px;background:#d5dce4;transition:background-color .25s var(--ease);pointer-events:none}
.sw span:after{content:"";position:absolute;top:3px;left:3px;width:22px;height:22px;border-radius:999px;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.2);transition:left .3s var(--spring),width .2s var(--ease),background-color .25s}
.sw input:active+span:after{width:27px}
.sw input:checked:active+span:after{left:16px}
.sw input:checked+span{background:var(--navy)}
.sw input:checked+span:after{left:21px;background:var(--lime)}
.sw input:focus-visible+span{outline:2px solid var(--lime);outline-offset:2px}
.ef-head{display:grid;grid-template-columns:168px 1fr;gap:20px;align-items:center;margin:10px 0 6px}
.cover-pick{margin:0}
.cover-drop{position:relative;display:block;aspect-ratio:1/1;border-radius:16px;overflow:hidden;cursor:pointer;background:#fff;border:1.5px dashed #c5cfda;margin:0;font-weight:400}
.cover-drop:hover{border-color:var(--navy)}
.cover-drop input{position:absolute;inset:0;opacity:0;cursor:pointer;width:100%;height:100%}
.cover-img{display:none;width:100%;height:100%;object-fit:cover}
.cover-empty{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;color:var(--gray);text-align:center;padding:12px}
.cover-empty svg{width:34px;height:34px;fill:none;stroke:var(--gray);stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
.cover-empty b{color:var(--navy);font-size:15px}
.cover-pick.has .cover-drop{border-style:solid;border-color:transparent}
.cover-empty small{font-size:11px}
.num-msg{color:var(--red);font-size:12px;margin:4px 0 0 4px}
.cover-pick.drag .cover-drop{border:2px dashed var(--navy);background:#f2f5f8}
.cover-pick.has.drag .cover-img{opacity:.5}
.cover-pick.has .cover-img{display:block}
.cover-pick.has .cover-empty{display:none}
.cover-actions{display:none;gap:6px;justify-content:center;margin-top:8px}
.cover-actions button{padding:5px 12px;font-size:12px;white-space:nowrap}
.cover-actions button.danger{padding:4px 10px}
.cover-pick.has .cover-actions{display:flex}
.ef .submit{display:block;width:100%;margin-top:24px;padding:15px}
.submit-row{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:24px}
.submit-row .submit{margin-top:0}
.ef button.secondary{background:#fff;color:var(--navy);border:1px solid var(--navy)}
.ef button.danger.submit{margin-top:12px}
@media (max-width:560px){.ef-head{grid-template-columns:112px 1fr;gap:14px}.ef-title{font-size:22px}.opt input:not([type=checkbox]){width:8.5em}.tz{display:none}.when .val input,.when .val select{padding:8px 10px}.opt.wide{flex-wrap:wrap;padding-bottom:10px}.opt.wide input[type=datetime-local]{width:100%;text-align:left;background:#f2f5f8;border-radius:10px;padding:8px 12px;margin-left:32px}}
.ef .req{display:inline-block;color:var(--red);font-size:11px;font-weight:700;margin-left:6px;letter-spacing:0;white-space:nowrap;vertical-align:1px}
.ef-tt{display:flex;align-items:flex-start;gap:8px;min-width:0}
.ef-tt .ef-title{flex:1;min-width:0}
.ef-tt .req{margin-top:10px}
.loc>.req{flex:none}
.when .lbl{white-space:nowrap}
.fld>span .req{margin-left:6px}
.missing{background:#fdf1f0!important}
.when .val.missing{border-radius:10px}
.missing .req{animation:shake .4s var(--ease)}
.form-err{margin:18px 0 0;padding:10px 14px;border-radius:12px;background:#fde2e1;color:var(--red);font-size:14px;font-weight:700}
@keyframes shake{25%{transform:translateX(-3px)}75%{transform:translateX(3px)}}
/* 作成画面の動き */
.pill{transition:background-color .25s,border-color .25s,transform .18s var(--spring)}
.pill:active{transform:scale(.96)}
.help-btn{transition:transform .25s var(--spring),border-color .2s,color .2s}
.help-btn:hover{transform:scale(1.12);box-shadow:none}
.help-modal{opacity:0;transform:translateY(16px) scale(.97);transition:opacity .25s var(--ease),transform .3s var(--ease),overlay .3s allow-discrete,display .3s allow-discrete}
.help-modal:popover-open{opacity:1;transform:none}
@starting-style{.help-modal:popover-open{opacity:0;transform:translateY(16px) scale(.97)}}
.help-modal::backdrop{background:rgba(9,39,66,0);transition:background-color .3s var(--ease),overlay .3s allow-discrete,display .3s allow-discrete}
.help-modal:popover-open::backdrop{background:rgba(9,39,66,.45)}
@starting-style{.help-modal:popover-open::backdrop{background:rgba(9,39,66,0)}}
.help-close{transition:transform .25s var(--spring),background-color .2s}
.help-close:hover{transform:rotate(90deg);box-shadow:none;background:#e2e8ef}
[data-paid]{max-height:120px;overflow:hidden;transition:opacity .25s var(--ease),max-height .3s var(--ease),min-height .3s var(--ease),padding .3s var(--ease),display .3s allow-discrete}
@starting-style{[data-paid]{opacity:0;max-height:0;min-height:0;padding-top:0;padding-bottom:0}}
.box[data-free] [data-paid],.box:has(.pm-online:checked) [data-onsite-fee]{opacity:0;max-height:0;min-height:0;padding-top:0;padding-bottom:0}
.loc-list:not([hidden]){animation:drop .2s var(--ease)}
.loc-list button{transition:background-color .15s}
.loc-list button:hover,.loc-list button:active{box-shadow:none;transform:none}
.map.on{animation:fade .35s var(--ease)}
.cover-drop{transition:border-color .2s,transform .25s var(--spring)}
.cover-drop:active{transform:scale(.98)}
.cover-pick.has .cover-img{animation:fade .35s var(--ease)}
.cover-pick.has .cover-actions{animation:drop .25s var(--ease)}
.opt{transition:background-color .2s}
.opt:has(input:not([type=checkbox]):focus,select:focus){background:#fbfcf4}
.opt input:focus,.opt select:focus,.fld input:focus,.ef-title:focus{transition:box-shadow .25s var(--ease)}
.fee-lock.show .stripe{animation:drop .25s var(--ease)}
form.sending .submit{pointer-events:none}
form.sending .submit.busy{animation:busy 1s ease-in-out infinite}
@keyframes busy{50%{opacity:.6}}
@media (prefers-reduced-motion:reduce){*,*::before,*::after,::backdrop{animation-duration:.01ms!important;animation-delay:0s!important;transition-duration:.01ms!important}}
`;

/** 公開範囲の説明（作成画面の「公開範囲」の下に出す。admin-form.js でも同じ文を使う） */
export const VIS_NOTE = {
  public: `${SERVICE_NAME} のイベント一覧に載ります`,
  private: 'URL を知っている人だけが開けます（一覧には出ません）',
};

/** 現地払いの金額の選択肢：オンライン決済と同じ金額から ONSITE_MAX_EXTRA 円高いまで（100円ごと）。この外は選べない */
export function onsiteFeeOpts(fee, cur) {
  const out = [];
  for (let d = 0; d <= ONSITE_MAX_EXTRA; d += 100) {
    const v = fee + d;
    out.push(`<option value="${v}"${v === cur ? ' selected' : ''}>${esc(yen(v))}${d ? `（+${d}円）` : '（同額）'}</option>`);
  }
  return out.join('');
}

/** 対象レベルの選択肢（先頭は「指定なし」＝空） */
const LEVELS = ['指定なし', '初めての方', '初心者〜中級者', '中級者以上', 'どなたでも'];

/** 内容のテンプレートの持ち物（複数選べる） */
export const TEMPLATE_ITEMS = ['動きやすい服装', '室内用シューズ', '飲み物、タオル', 'パドル（レンタル有料）', 'パドル（レンタル無料）'];
/** 内容のテンプレートの「キャンセルについて」 */
export const TEMPLATE_CANCEL = '当日の遅刻・欠席など緊急のご連絡は、InstagramのDM（@spolynks）までお願いします。';

/** 内容のテンプレート（主催者の作成画面だけ）。会場は「予約する」の施設から選ぶ。日時・定員・参加費・対象はフォームの値を使う */
function descTemplate(facilities) {
  const fac = facilities.map((f) => ({ name: f.name, address: f.address || '', station: f.station || '' }));
  return `<div class="tpl-open"><button type="button" class="small" data-tpl-open>テンプレートから作る</button></div>
<dialog class="tpl" aria-label="内容のテンプレート" data-tpl data-facilities="${esc(JSON.stringify(fac))}" data-cancel="${esc(TEMPLATE_CANCEL)}">
<div class="tpl-h">内容のテンプレート<button type="button" class="small" data-tpl-close>閉じる</button></div>
<div class="tpl-b">
<div class="tpl-sec">■ 開催概要</div>
<label class="tpl-f">会場<select data-tpl-venue><option value="">${fac.length ? '選んでください' : '施設が登録されていません'}</option>${fac.map((f, i) => `<option value="${i}">${esc(f.name)}</option>`).join('')}</select></label>
<p class="tpl-info" data-tpl-venue-info hidden></p>
<label class="tpl-f">対象<select data-tpl-level><option value="">指定なし</option>${LEVELS.slice(1).map((l) => `<option>${esc(l)}</option>`).join('')}</select></label>
<p class="tpl-info">日時・定員・参加費は、このページの欄の内容が入ります。</p>
<div class="tpl-sec">■ 持ち物（いくつでも）</div>
<div class="tpl-items">${TEMPLATE_ITEMS.map((t) => `<label><input type="checkbox" value="${esc(t)}" data-tpl-item><span>${esc(t)}</span></label>`).join('')}</div>
<div class="tpl-sec">■ キャンセルについて</div>
<p class="tpl-info">${esc(TEMPLATE_CANCEL)}</p>
<div class="tpl-sec">できあがり</div>
<textarea class="tpl-pre" readonly aria-label="できあがり" data-tpl-out></textarea>
<p class="tpl-note">「内容に入れる」を押したあとも、内容の欄で自由に直せます。</p>
</div>
<div class="tpl-foot"><button type="button" class="secondary" data-tpl-close>キャンセル</button><button type="button" data-tpl-apply>内容に入れる</button></div>
</dialog>`;
}
function levelOpts(cur) {
  const list = LEVELS.slice(1);
  if (cur && !list.includes(cur)) list.push(cur); // 前に自由入力した値は残す
  return [`<option value=""${cur ? '' : ' selected'}>${LEVELS[0]}</option>`, ...list.map((l) => `<option${l === cur ? ' selected' : ''}>${esc(l)}</option>`)].join('');
}
/** 時刻の選択肢（15分ごと）。blank を渡すと空の選択肢を先頭に足す */
const QUARTERS = Array.from({ length: 96 }, (_, i) => `${String(Math.floor(i / 4)).padStart(2, '0')}:${String((i % 4) * 15).padStart(2, '0')}`);
export function timeOpts(cur, blank) {
  const list = cur && !QUARTERS.includes(cur) ? [...QUARTERS, cur].sort() : QUARTERS; // 前の5分刻みの時刻も残す
  return (blank ? `<option value=""${cur ? '' : ' selected'}>${blank}</option>` : '') + list.map((t) => `<option${t === cur ? ' selected' : ''}>${t}</option>`).join('');
}
/** 「設定」の横の「？」。押すと各項目の説明をモーダルで開く（ブラウザの popover を使うので JS なしで動く。外側を押すか Esc で閉じる） */
function settingsHelp(host) {
  const items = [
    ['公開範囲', `公開：${VIS_NOTE.public}。限定公開：${VIS_NOTE.private}。`],
    ['対象レベル', `${LEVELS.slice(1).join('・')}から選べます。イベントのページに表示します（指定なしなら出しません）。`],
    host
      ? ['参加費', 'いまは無料だけです。Stripe アカウントをつなぐと有料にできます。']
      : ['参加費', '0円なら無料のイベントです。金額を入れると、支払い方法を選べます。'],
    ...(host
      ? []
      : [
          [
            '支払い方法',
            `オンライン決済のみ：申込みのときにカードで払います。オンライン決済と現地払い：参加者が申込みのときにどちらで払うか選べます。現地払いの金額は、オンライン決済と同じ金額から${ONSITE_MAX_EXTRA}円高いまでの中から選びます。`,
          ],
        ]),
    ['定員', '定員に達したら満員です。'],
    ['承認制', `オンにすると、申込みは「承認待ち」になり、承認した人だけ参加確定です。${host ? '' : '有料のオンライン決済は承認したときに引き落とし、見送ると請求されません。'}`],
    ['キャンセル待ち', '満員のあとも申込みを受け、空きが出たら申込み順に繰り上げます。'],
    ['申込み締切', '空欄なら開始時刻まで受け付けます。'],
  ];
  return `<button type="button" class="help-btn" popovertarget="settings-help" aria-label="設定の説明">?</button>
<div id="settings-help" class="help-modal" popover role="dialog" aria-labelledby="settings-help-h">
<div class="help-head"><h2 id="settings-help-h">設定の説明</h2><button type="button" class="help-close" popovertarget="settings-help" popovertargetaction="hide" aria-label="閉じる">×</button></div>
<dl>${items.map(([k, t]) => `<dt>${esc(k)}</dt><dd>${esc(t)}</dd>`).join('')}</dl>
</div>`;
}

/** 参加者が作るイベントで、参加費を変えようとしたときに出す Stripe の案内（ボタンは準備中） */
/** 必須の欄の印（赤字） */
const REQ = '<span class="req">必須</span>';

const STRIPE_PANEL = `<div class="stripe" id="stripe-note">
<p class="stripe-h">参加費を受け取るには、Stripe アカウントが必要です</p>
<p>Stripe アカウントをつなぐと、参加費をオンラインで受け取れるようになります。売上は、あなたの銀行口座に自動で振り込まれます。</p>
<div class="stripe-btns"><button type="button" class="primary" data-stripe>Stripe アカウントを作成</button><button type="button" data-stripe>既存のアカウントと接続</button></div>
<p class="muted stripe-msg" hidden data-stripe-msg>Stripe との接続は準備中です。それまでは無料のイベントとして作成できます。</p>
</div>`;

/**
 * イベントの作成・編集画面。主催者画面と、参加者が作るイベント（host）で共通。
 * host: { turnstileSiteKey }（参加者の新規作成）/ { token }（作った人の管理画面）
 */
export function adminEventForm(e, { error = '', mapsKey = '', host = null, facilities = [] } = {}) {
  const isNew = !e?.id;
  const t = host?.token ? esc(host.token) : '';
  const P = host
    ? { save: isNew ? '/new' : `/m/${t}`, back: isNew ? '/' : `/m/${t}`, del: `/m/${t}/delete` }
    : { save: isNew ? '/admin/events' : `/admin/events/${esc(e.id)}`, back: isNew ? '/admin' : `/admin/events/${esc(e.id)}`, del: `/admin/events/${esc(e?.id)}/delete` };
  const v = (k, d = '') => esc(e?.[k] ?? d);
  const date = (e?.starts_at || '').slice(0, 10);
  const startT = (e?.starts_at || '').slice(11, 16) || '13:00';
  const endT = (e?.ends_at || '').slice(11, 16) || '15:00';
  const status = e?.status || (host ? 'open' : 'draft');
  // 参加費は0円（無料）から。有料にしたときだけ支払い方法を選ぶ（前の「現地払いのみ」は無料として開く）
  const formFee = host ? 0 : Math.max(0, Number(e?.fee_yen) || 0);
  const statusOpts = [
    ['draft', '下書き'],
    ['open', '受付中'],
    ['closed', '受付終了'],
    ['cancelled', '中止'],
  ]
    .map(([k, l]) => `<option value="${k}"${status === k ? ' selected' : ''}>${l}</option>`)
    .join('');
  const loc = locationQuery(e);
  const links = mapLinks(loc || '東京');
  const img = e?.id && e?.image_version ? imageUrl(e) : '';
  const body = `<div class="ef">${error ? `<div class="notice err">${esc(error)}</div>` : ''}
<form method="post" enctype="multipart/form-data" action="${P.save}" id="event-form">
<div class="ef-top"><a href="${P.back}">← もどる</a>
${isNew ? '' : `<select class="pill st-${status}" name="status" aria-label="公開の状態" data-pill>${statusOpts}</select>`}</div>

<div class="ef-head"><div class="cover-pick${img ? ' has' : ''}" data-cover>
<label class="cover-drop">
<img class="cover-img" alt="" ${img ? `src="${esc(img)}"` : ''} data-cover-img>
<span class="cover-empty">${ICON.photo}<b>写真を追加</b><small>又はドラッグして追加</small></span>
<input type="file" name="image" accept="image/jpeg,image/png,image/webp" data-cover-input>
</label>
<div class="cover-actions"><button type="button" class="small" data-cover-change>変更</button><button type="button" class="small danger" data-cover-remove>削除</button></div>
<input type="hidden" name="image_remove" value="0" data-cover-remove-flag>
</div>
<div class="ef-tt"><textarea class="ef-title" name="title" required maxlength="100" rows="1" placeholder="イベント名" aria-label="イベント名" autocomplete="off" data-autogrow>${v('title')}</textarea>${REQ}</div></div>

<div class="box when">
<div class="lbl">日付${REQ}</div><div class="val"><input type="date" name="date" required value="${esc(date)}" aria-label="日付"><span class="tz">日本時間</span></div>
<div class="sep"></div>
<div class="lbl">時間${REQ}</div><div class="val"><select name="start_time" required aria-label="開始">${timeOpts(startT)}</select><span class="dash">〜</span><select name="end_time" aria-label="終了">${timeOpts(endT, '未定')}</select></div>
</div>

<div class="box">
<div class="loc">${ICON.pin}<div class="loc-in"><input name="location" required maxlength="160" placeholder="場所を入力（施設名や住所）" aria-label="場所" value="${v('venue_name')}" autocomplete="off" data-location${mapsKey ? ` data-maps-key="${esc(mapsKey)}" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="loc-list"` : ''}>
<div class="loc-addr" data-location-addr-text>${v('venue_address')}</div></div>${REQ}</div>
<input type="hidden" name="location_address" value="${v('venue_address')}" data-location-addr>
<div class="loc-list" id="loc-list" role="listbox" hidden data-location-list></div>
<div class="map${loc ? ' on' : ''}" data-map>
<iframe title="地図" loading="lazy" referrerpolicy="${host ? 'strict-origin-when-cross-origin' : 'no-referrer-when-downgrade'}" ${loc ? `src="${esc(links.embed)}"` : ''} data-map-frame></iframe>
<div class="links"><a class="chip" target="_blank" rel="noopener" href="${esc(links.google)}" data-map-google>Googleマップで確認</a><a class="chip" target="_blank" rel="noopener" href="${esc(links.apple)}" data-map-apple>Appleマップで確認</a></div>
</div></div>

<div class="box desc-box">${ICON.text}<textarea name="description" maxlength="4000" placeholder="説明を追加（内容・持ち物・集合場所など）" aria-label="説明" data-desc>${v('description')}</textarea></div>
${host ? '' : descTemplate(facilities)}

<div class="opts-h">設定${settingsHelp(host)}</div>
<div class="box"${formFee > 0 ? '' : ' data-free'}>
<label class="opt">${ICON.globe}<span class="k">公開範囲</span><select name="visibility" aria-label="公開範囲" data-vis>${[
    ['public', '公開'],
    ['private', '限定公開'],
  ]
    .map(([k, l]) => `<option value="${k}"${(e?.visibility || 'public') === k ? ' selected' : ''}>${l}</option>`)
    .join('')}</select></label>
<label class="opt">${ICON.level}<span class="k">対象レベル</span><select name="level" aria-label="対象レベル">${levelOpts(e?.level || '')}</select></label>
${
  host
    ? `<div class="fee-lock" data-fee-lock><label class="opt">${ICON.yen}<span class="k">参加費</span><input class="opt-n" name="fee_yen" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="7" autocomplete="off" value="0" data-num aria-describedby="stripe-note" data-fee-input><span class="u">円</span></label>${STRIPE_PANEL}</div>`
    : `<label class="opt">${ICON.yen}<span class="k"><span class="k-one">参加費</span><span class="k-both">オンライン決済</span></span><input class="opt-n" name="fee_yen" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="7" autocomplete="off" placeholder="0" data-num value="${esc(formFee)}" data-fee><span class="u">円</span></label>
<label class="opt pm" data-paid>${ICON.card}<span class="k">支払い方法</span><select name="pay_mode" aria-label="支払い方法" data-paymode>${[
        ['online', 'オンライン決済のみ'],
        ['both', 'オンライン決済と現地払い'],
      ]
        .map(([k, l]) => `<option class="pm-${k}" value="${k}"${(e?.onsite_enabled && formFee > 0 ? 'both' : 'online') === k ? ' selected' : ''}>${l}</option>`)
        .join('')}</select></label>
<label class="opt" data-paid data-onsite-fee>${ICON.yen}<span class="k">現地払い</span><select name="onsite_fee_yen" aria-label="現地払いの参加費" data-onsite-select data-base="${esc(formFee)}">${onsiteFeeOpts(formFee, e?.onsite_enabled ? Number(e.onsite_fee_yen) : formFee)}</select></label>`
}
<label class="opt">${ICON.users}<span class="k">定員${REQ}</span><input class="opt-n" name="capacity" aria-label="定員" type="text" required inputmode="numeric" pattern="[0-9]*" maxlength="3" autocomplete="off" data-num value="${v('capacity', 12)}"><span class="u">名</span></label>
<label class="opt">${ICON.check}<span class="k">承認制</span><span class="sw"><input type="checkbox" name="approval" value="1"${e?.approval_required ? ' checked' : ''}><span></span></span></label>
<label class="opt">${ICON.wait}<span class="k">キャンセル待ち</span><span class="sw"><input type="checkbox" name="waitlist" value="1"${e?.waitlist_enabled === 0 ? '' : ' checked'}><span></span></span></label>
<label class="opt wide">${ICON.stop}<span class="k">申込み締切</span><input name="apply_deadline" type="datetime-local" value="${v('apply_deadline')}"></label>
</div>
${
  host && isNew
    ? `<div class="opts-h">あなたの連絡先</div>
<div class="box">
<label class="fld"><span>お名前${REQ}</span><input name="host_name" aria-label="お名前" required maxlength="60" autocomplete="name" value="${v('host_name')}"></label>
<label class="fld"><span>メールアドレス${REQ}<small>イベントの管理用リンクを送ります。公開はされません。</small></span><input name="host_email" aria-label="メールアドレス" type="email" required maxlength="120" autocomplete="email" inputmode="email" value="${v('host_email')}"></label>
</div>
<div class="hp" aria-hidden="true"><label for="website">website</label><input id="website" name="website" tabindex="-1" autocomplete="off"></div>
${host.turnstileSiteKey ? `<div class="cf-turnstile" data-sitekey="${esc(host.turnstileSiteKey)}"></div>` : ''}`
    : ''
}
<input type="hidden" name="waitlist_present" value="1">
<p class="form-err" role="alert" hidden data-form-err></p>
${
  isNew
    ? `<div class="submit-row"><button class="submit secondary" type="submit" name="save_as" value="draft">下書きに保存</button><button class="primary submit" type="submit" name="save_as" value="open">イベントを作成</button></div>`
    : '<button class="primary submit" type="submit">保存する</button>'
}
</form>${
    isNew
      ? ''
      : `<form method="get" action="${P.del}"><button class="danger submit" type="submit">削除する</button></form>`
  }</div>`;
  const turnstile = host?.turnstileSiteKey ? '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>' : '';
  const out = layout(isNew ? 'イベントを作る' : 'イベントを編集', body, {
    admin: !host,
    extraHead: `<style>${FORM_CSS}</style><script src="/admin-form.js?v=${ADMIN_FORM_VERSION}" defer></script>${turnstile}`,
  });
  return host?.token ? out.replace('index,follow', 'noindex,nofollow') : out;
}

/** 主催者が参加者を手動で追加する（DM などで受けた申込み）。連絡先は任意。メールは送らない。
    reg を渡すと、その参加者の編集（名前・連絡先・備考。手動で追加した人は払い方も） */
export function manualAddPage(e, { values = {}, error = '', reg = null } = {}) {
  const editing = Boolean(reg);
  const manual = !editing || reg.source === 'manual';
  if (editing && !Object.keys(values).length)
    values = { name: reg.name, email: reg.email, phone: reg.phone, note: reg.note, pay: reg.pay_method === 'onsite' ? 'onsite' : reg.pay_state === 'paid' ? 'paid' : 'none' };
  const v = (k) => esc(values[k] ?? '');
  const title = editing ? '参加者を編集する' : '参加者を手動で追加する';
  const back = `/admin/events/${esc(e.id)}`;
  const room = (e.confirmed_count || 0) < e.capacity;
  const status = values.status || (room ? 'confirmed' : 'waitlisted');
  const fee = e.onsite_fee_yen || e.fee_yen || 0;
  const paidFee = e.fee_yen || e.onsite_fee_yen || 0;
  const pay = values.pay || (fee ? 'onsite' : 'none');
  const opt = (name, val, label, cur) => `<label class="bk-radio"><input type="radio" name="${name}" value="${val}"${cur === val ? ' checked' : ''}> ${label}</label>`;
  const body = `<form class="ef" method="post" action="${editing ? `/admin/registrations/${esc(reg.id)}/edit` : `/admin/events/${esc(e.id)}/registrations/new`}">
<div class="ef-top"><a href="${back}">← もどる</a></div>
<h1 style="margin:14px 0 6px">${title}</h1>
<p class="muted" style="margin:0 0 12px">${esc(e.title)}（${esc(fmtRange(e.starts_at, e.ends_at))}）</p>
${error ? `<div class="notice err" role="alert">${esc(error)}</div>` : ''}
<div class="box">
<label class="fld"><span>名前${REQ}</span><input name="name" required maxlength="60" value="${v('name')}" aria-label="名前"></label>
<label class="fld"><span>メールアドレス${manual ? '' : REQ}</span><input name="email" type="email" maxlength="120" inputmode="email" autocomplete="off"${manual ? '' : ' required'} value="${v('email')}" aria-label="メールアドレス"></label>
<label class="fld"><span>電話番号</span><input name="phone" type="tel" maxlength="20" inputmode="tel" autocomplete="off" value="${v('phone')}" aria-label="電話番号"></label>
<label class="fld"><span>${manual ? '備考' : '連絡事項・備考'}</span><textarea name="note" maxlength="500" rows="3" aria-label="備考">${v('note')}</textarea></label>
</div>
${editing && !(manual && fee) ? '' : `<div class="box">
${editing ? '' : `<div class="fld"><span>状態</span><div class="bk-radios">${opt('status', 'confirmed', `参加確定${room ? '' : '（定員を超えます）'}`, status)}${opt('status', 'waitlisted', 'キャンセル待ち', status)}</div></div>`}
${fee ? `<div class="fld"><span>払い方</span><div class="bk-radios">${opt('pay', 'onsite', `現地払い ${esc(yen(fee))}`, pay)}${opt('pay', 'paid', `支払い済み ${esc(yen(paidFee))}`, pay)}${opt('pay', 'none', '支払いなし', pay)}</div></div>` : ''}
</div>`}
<div class="submit-row"><a class="btn secondary submit" href="${back}" style="text-align:center;background:#fff;color:var(--navy);border:1px solid var(--navy)">キャンセル</a><button class="primary submit" type="submit">${editing ? '保存する' : '追加する'}</button></div>
</form>`;
  return layout(title, body, {
    admin: true,
    extraHead: `<style>${FORM_CSS}
.bk-radios{display:flex;flex-direction:column;gap:8px;margin-top:4px}
.bk-radio{display:flex;align-items:center;gap:8px;font-weight:400;color:var(--navy)}
.bk-radio input{width:auto;margin:0}</style>`,
  });
}

export function adminEventPage(e, regs, { origin, flash = '', host = null, now = '', bookings = null }) {
  const active = regs.filter((r) => r.status !== 'cancelled');
  const t = host?.token ? esc(host.token) : '';
  const P = host
    ? { edit: `/m/${t}/edit`, csv: `/m/${t}/registrations.csv`, act: (id, a) => `/m/${t}/registrations/${esc(id)}/${a}` }
    : { edit: `/admin/events/${esc(e.id)}/edit`, csv: `/admin/events/${esc(e.id)}/registrations.csv`, act: (id, a) => `/admin/registrations/${esc(id)}/${a}` };
  const held = (r) => r.pay_state === 'unpaid' && !!r.authorized_until; // カードを仮押さえ中
  const payCell = (r) =>
    r.pay_method === 'onsite'
      ? `<br><span class="muted">現地払い ${esc(yen(r.amount_yen))}</span>`
      : r.pay_state === 'paid'
      ? `<br><span class="muted">支払い済 ${esc(yen(r.amount_yen))}</span>`
      : r.pay_state === 'refunded'
        ? `<br><span class="muted">返金 ${esc(yen(r.refund_yen))}／${esc(yen(r.amount_yen))}</span>`
        : held(r) && r.status !== 'cancelled'
          ? `<br><span class="muted">仮押さえ ${esc(yen(r.amount_yen))}<br>${esc(fmtDateTime(nowJstOf(r.authorized_until)))} までに承認</span>`
          : '';
  const badge = (r) => {
    if (r.status === 'confirmed' && r.pay_state === 'unpaid' && !held(r)) return ['warn', r.approval === 'pending' ? 'カード入力待ち' : '支払い待ち'];
    if (r.status === 'confirmed' && r.approval === 'pending') return ['warn', '承認待ち'];
    if (r.status === 'cancelled' && r.approval === 'declined') return ['ng', '見送り'];
    return REG_STATUS[r.status];
  };
  const btn = (r, a, label, cls) => `<form class="inline" method="post" action="${P.act(r.id, a)}"><button class="small${cls ? ` ${cls}` : ''}" type="submit">${label}</button></form>`;
  const editLink = (r) => (host ? '' : `<a class="btn small" href="/admin/registrations/${esc(r.id)}/edit">編集</a>`);
  const actions = (r) => {
    if (r.status === 'cancelled')
      return esc(r.approval === 'declined' ? (r.cancelled_by === 'system' ? '承認期限切れ' : '見送り') : { organizer: '主催者', system: '期限切れ' }[r.cancelled_by] || '本人');
    if (r.approval !== 'pending') return `<span class="acts">${editLink(r)}${btn(r, 'cancel', '取消', 'danger')}</span>`;
    // 承認待ち：カード入力の前は承認できない（入力が済むと仮押さえされ、承認できる）
    const canApprove = !(r.status === 'confirmed' && r.pay_state === 'unpaid' && !held(r));
    return `<span class="acts">${editLink(r)}${canApprove ? btn(r, 'approve', '承認', 'primary') : ''}${btn(r, 'decline', '見送る', 'danger')}</span>`;
  };
  const statusCell = (r) => `<span class="badge ${badge(r)[0]}">${badge(r)[1]}</span>${r.status === 'waitlisted' && r.approval ? `<br><span class="muted">${r.approval === 'approved' ? '承認済み' : '承認待ち'}</span>` : ''}${payCell(r)}`;
  const row = (r, i) => `<tr><td class="c-no">${i + 1}</td><td>${statusCell(r)}</td>
<td class="c-name">${esc(r.name)}${r.source === 'manual' ? '<br><span class="muted" style="font-weight:400;font-size:12px">手動で追加</span>' : ''}</td><td class="c-contact">${[r.email, r.phone].filter(Boolean).map(esc).join('<br>')}</td><td class="c-level">${esc(r.level)}</td><td class="desc c-note${r.source === 'manual' ? ' memo' : ''}">${esc(r.note)}</td>
<td class="c-act">${actions(r)}</td></tr>`;
  const pendingN = e.pending_count || 0;
  const publicUrl = `${origin}/e/${e.id}`;
  return layout(
    e.title,
    `${flash ? `<div class="notice ok">${esc(flash)}</div>` : ''}${e.image_version ? `<div class="hero"><img class="cover" src="${esc(imageUrl(e))}" alt=""><div><div>${seatsBadge(e)}</div><h1>${esc(e.title)}</h1></div></div>` : `<div>${seatsBadge(e)}</div><h1>${esc(e.title)}</h1>`}
<dl class="info"><dt>日時</dt><dd>${esc(fmtRange(e.starts_at, e.ends_at))}</dd><dt>場所</dt><dd>${esc(e.venue_name)}</dd>
<dt>申込み</dt><dd>確定 ${e.confirmed_count - pendingN}/${e.capacity}名${pendingN ? `・<b>承認待ち ${pendingN}名</b>` : ''}・キャンセル待ち ${e.waitlisted_count}名</dd>
${adminFeeHtml(e)}
${bookings ? courtHtml(e, bookings) : ''}
<dt>参加方法</dt><dd>${e.approval_required ? '承認制<br><span class="muted">申込みを確認して「承認」か「見送る」を選んでください。有料なら承認したときに引き落とし、見送ると請求されません</span>' : '申し込んだら参加確定'}</dd>
<dt>公開範囲</dt><dd>${e.visibility === 'private' ? '限定公開<br><span class="muted">下の URL を知っている人だけが開けます（一覧には出ません）</span>' : `公開<br><span class="muted">${esc(VIS_NOTE.public)}</span>`}</dd>
<dt>${e.visibility === 'private' ? '共有用URL' : '公開URL'}</dt><dd><a href="/e/${esc(e.id)}" target="_blank">${esc(publicUrl)}</a>${
       e.status === 'draft'
         ? '<br><span class="muted">下書きのため、まだ公開されていません</span>'
         : now && (e.ends_at || e.starts_at) < now
           ? '<br><span class="muted">終了したイベントのため、一覧には出ていません</span>'
           : ''
     }</dd>
${!host && e.created_by === 'host' ? `<dt>作成者</dt><dd>${esc(e.host_name)}<br><span class="muted">${esc(e.host_email)}（参加者が作成）</span></dd>` : ''}</dl>
<p><a class="btn small" href="${P.edit}">編集する</a>${host ? '' : ` <a class="btn small" href="/admin/events/${esc(e.id)}/registrations/new">手動で追加する</a>`} <a class="btn small" href="${P.csv}">参加者をCSVで出す</a></p>
<h2>参加者（${active.length}名）</h2>
<div class="tablewrap"><table class="regs"><thead><tr><th>#</th><th>状態</th><th>名前</th><th>連絡先</th><th>経験</th><th>連絡事項・備考</th><th></th></tr></thead>
<tbody>${regs.map(row).join('') || '<tr><td colspan="7" class="muted">まだ申込みはありません</td></tr>'}</tbody></table></div>
${host ? '<p class="muted">このページの URL は、イベントの管理用です。知っている人は誰でも編集できるので、他の人には教えないでください。</p>' : ''}`,
    { admin: !host },
  ).replace('index,follow', host ? 'noindex,nofollow' : 'index,follow');
}
