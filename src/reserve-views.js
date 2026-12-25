// 「予約する」：コートを予約できる施設の一覧（主催者の画面）。予約そのものは各施設のページで行う
import { layout, mapLinks, FORM_CSS, timeOpts } from './views.js';
import { esc, fmtDateTime } from './util.js';
import { RESERVE_VERSION, NEAR_KM } from './reserve-script.js';
import { parsePrice } from './court-price.js';

export const SPORTS = ['ピックルボール', 'テニス', 'パデル', 'バドミントン', '卓球'];
export const PLACES = { indoor: '屋内', outdoor: '屋外', both: '屋内・屋外' };
const RENTALS = { none: 'なし', free: '無料', paid: '有料' };

const ICON = {
  train: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="3.5" width="14" height="13" rx="3"/><path d="M5 10.5h14M9 20l-2 1.5M15 20l2 1.5M8.5 14h.01M15.5 14h.01"/></svg>',
  pin: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg>',
  yen: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4l6 8 6-8M12 12v8M8 13h8M8 17h8"/></svg>',
  paddle: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5.5" y="2.5" width="13" height="13" rx="5"/><path d="M12 15.5v6"/></svg>',
  ext: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>',
  search: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>',
};

const CSS = `
.rv-head{display:flex;align-items:baseline;justify-content:space-between;gap:12px;flex-wrap:wrap}
.rv-head a{font-size:14px;color:var(--gray)}
.rv-links{display:flex;gap:14px}
.rv-log{grid-column:1/-1;justify-self:end;font-size:13px;color:var(--gray)}
.bk-sum{display:flex;gap:10px;flex-wrap:wrap;margin:10px 0 4px}
.bk-sum div{background:#fff;border:1px solid var(--line);border-radius:14px;padding:10px 14px;min-width:140px}
.bk-sum small{display:block;color:var(--gray);font-size:12px}
.bk-sum b{font-size:18px}
.bk-h{font-size:13px;font-weight:800;color:var(--gray);margin:20px 4px 6px}
.bk-row{display:grid;grid-template-columns:1fr auto;gap:2px 12px;padding:12px 16px;text-decoration:none;color:inherit}
.bk-row+.bk-row{border-top:1px solid var(--line)}
.bk-row:hover{background:#f7f9fb}
.bk-when{font-weight:800;font-size:15px}
.bk-amt{font-weight:800;font-size:15px;text-align:right}
.bk-row small{grid-column:1/-1;color:var(--gray);font-size:12px}
.bk-row .bk-fac{grid-column:1/-1;font-size:14px}
.rv-lead{color:var(--gray);font-size:14px;margin:-8px 0 16px}
.rv-head{margin-bottom:8px}
.rv-head h1{margin-bottom:0}
.rv-head+.rv-lead{margin-top:0}
.rv-filter{display:grid;gap:10px;margin:0 0 6px}
.rv-search{display:flex;align-items:center;gap:8px;border:1px solid var(--line);border-radius:12px;background:#fff;padding:0 12px}
.rv-search svg{width:18px;height:18px;flex:none;fill:none;stroke:var(--gray);stroke-width:1.8;stroke-linecap:round}
.rv-search input{border:0;padding:11px 0;background:transparent;font-size:16px}
.rv-search input:focus{outline:none}
.rv-search:focus-within{border-color:var(--navy)}
.rv-chips{display:flex;gap:8px;overflow-x:auto;padding-bottom:4px;scrollbar-width:none}
.rv-chip{flex:none;font-size:13px;font-weight:700;padding:7px 14px;border-radius:999px;border:1px solid var(--line);background:#fff;color:var(--navy);text-decoration:none;transition:background-color .2s,color .2s,border-color .2s}
.rv-chip[aria-current=true]{background:var(--navy);border-color:var(--navy);color:#fff}
.rv-count{font-size:13px;color:var(--gray);margin:4px 2px 8px}
.rv{display:grid;grid-template-columns:1fr auto;gap:10px 14px;align-items:start;padding:16px 18px;border:1px solid var(--line);border-radius:16px;background:#fff;margin:10px 0}
.rv-name{font-weight:800;font-size:17px;line-height:1.35;margin:0}
.rv-tags{display:flex;gap:4px;flex-wrap:wrap;margin-top:6px}
.rv-tags .badge{margin:0}
.badge.pl-indoor{background:#e3efff}
.badge.pl-outdoor{background:#e6f6e6}
.badge.pl-both{background:#efe9ff}
.badge.paid{background:#fff3cd}
.badge.free{background:#f3fcc7}
.rv-meta{grid-column:1/-1;display:grid;gap:6px;font-size:14px;margin:0}
.rv-meta div{display:flex;gap:8px;align-items:flex-start}
.rv-meta dt{display:flex;align-items:center;gap:6px;color:var(--gray);flex:none;width:6.4em}
.rv-meta dt svg{width:16px;height:16px;fill:none;stroke:var(--gray);stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.rv-meta dd{margin:0;font-weight:700;min-width:0;overflow-wrap:anywhere}
.rv-meta .none{color:var(--gray);font-weight:400}
.rv-meta .addr{color:inherit;font-weight:400;text-decoration:underline;text-decoration-color:#c5cfda;text-underline-offset:4px}
.rv .btn{display:inline-flex;align-items:center;gap:6px;padding:10px 18px;font-size:15px;white-space:nowrap}
.rv .btn svg{width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.rv-note{font-size:12px;color:var(--gray);margin:16px 2px 0}
.rv-where{position:relative}
.rv-where .loc-list{position:absolute;left:0;right:0;top:calc(100% + 4px);z-index:5;background:#fff;border:1px solid var(--line);border-radius:12px;overflow:hidden;box-shadow:0 8px 24px rgba(9,39,66,.12)}
.rv-where .loc-list button{display:block;width:100%;text-align:left;background:#fff;color:var(--navy);border:0;border-radius:0;padding:10px 16px;font-size:14px;font-weight:400;box-shadow:none;transform:none}
.rv-where .loc-list button+button{border-top:1px solid #eef2f6}
.rv-where .loc-list button:hover,.rv-where .loc-list button[aria-selected=true]{background:#f2f5f8}
.rv-where .loc-list b{display:block;font-weight:700}
.rv-where .loc-list small{display:block;color:var(--gray);font-size:12px}
.rv-where .loc-list .by{padding:6px 16px;text-align:right;font-size:11px;color:var(--gray)}
.rv-where .loc-list .mine small{color:#1a7f37}
.rv-here{flex:none;font-size:12px;font-weight:700;color:#1a5fb4;background:none;border:0;padding:6px 0 6px 8px;white-space:nowrap}
.rv-near{color:var(--gray);font-size:13px;margin:4px 2px 8px}
.rv-near b{color:var(--navy)}
.badge.dist{background:var(--navy);color:#fff}
.price{display:grid;gap:1px}
.price .ph{color:var(--gray);font-size:12px;margin-top:4px}
.price .ph:first-child{margin-top:0}
.price span:not(.ph){white-space:nowrap}
.fa-row .badge{margin:0 0 0 6px;font-size:11px}
.fld>label>span{display:block;font-size:13px;color:var(--gray);font-weight:700}
.fld>label>span .req{margin-left:6px}
.fld .ac input{font-weight:700}
.fld textarea{field-sizing:content;width:100%;box-sizing:border-box;border:0;background:transparent;color:var(--navy);font:inherit;font-size:16px;font-weight:700;padding:6px 0;resize:vertical;min-height:96px}
.fld textarea:focus{outline:none;box-shadow:inset 0 -2px 0 var(--lime)}
.fld .ac{position:relative}
.fld .loc-list{border:1px solid var(--line);border-radius:12px;overflow:hidden;margin-top:4px;background:#fff}
.fld .loc-list button{padding-left:16px}
.geo{font-size:12px;color:var(--gray);margin:6px 4px 0}
.geo.ok{color:#1a7f37}
.sheet{margin:auto auto 0;width:min(480px,100%);max-width:100%;max-height:none;border:0;padding:10px 12px calc(14px + env(safe-area-inset-bottom));background:transparent;color:var(--navy)}
.sheet::backdrop{background:rgba(9,39,66,.45)}
.sheet[open]{animation:sheet-up .28s var(--ease)}
.sheet[open]::backdrop{animation:fade .28s var(--ease)}
@keyframes sheet-up{from{transform:translateY(100%)}}
@keyframes fade{from{opacity:0}}
.sheet-g{border-radius:14px;overflow:hidden;background:#fff}
.sheet-h{margin:0;padding:14px 16px;text-align:center;font-weight:700;font-size:14px;border-bottom:1px solid var(--line)}
.sheet-h small{display:block;font-weight:400;color:var(--gray);font-size:12px;margin-top:2px}
.sheet-b{display:block;text-align:center;padding:15px;font-weight:700;font-size:17px;text-decoration:none;color:#1a5fb4}
.sheet-b+.sheet-b{border-top:1px solid var(--line)}
.sheet form{margin:8px 0 0}
.sheet-c{display:block;width:100%;background:#fff;color:var(--navy);border-radius:14px;padding:15px;font-size:17px}
.fa-list{border:1px solid var(--line);border-radius:16px;background:#fff;overflow:hidden;margin:14px 0}
.fa-row{display:block;padding:12px 16px;text-decoration:none;color:inherit}
.fa-row+.fa-row{border-top:1px solid var(--line)}
.fa-row b{display:block;font-size:15px}
.fa-row small{display:block;color:var(--gray);font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.seg{display:flex;gap:6px;padding:6px 0 2px}
.seg label{flex:1;margin:0;font-size:14px;text-align:center;border:1px solid var(--line);border-radius:10px;padding:8px 0;cursor:pointer;font-weight:700;color:var(--navy);transition:background-color .2s,color .2s}
.seg label:has(input:checked){background:var(--navy);color:#fff;border-color:var(--navy)}
.seg label,.sports label{position:relative}
.seg input,.sports input{position:absolute;left:0;top:0;width:1px;height:1px;margin:0;opacity:0;pointer-events:none}
.seg label:has(input:focus-visible),.sports label:has(input:focus-visible){outline:2px solid var(--lime);outline-offset:1px}
.sports{display:flex;gap:6px;flex-wrap:wrap;padding:12px 16px}
.sports label{margin:0;font-size:14px;font-weight:700;border:1px solid var(--line);border-radius:999px;padding:6px 14px;cursor:pointer;color:var(--navy);transition:background-color .2s,color .2s}
.sports label:has(input:checked){background:var(--navy);color:#fff;border-color:var(--navy)}
.fld.rental-fee{display:none}
.box:has([name=rental][value=paid]:checked) .rental-fee{display:block}
.find-msg{font-size:12px;color:#1a5fb4;margin:6px 4px 0}
.loc svg{width:20px;height:20px;flex:none;fill:none;stroke:var(--gray);stroke-width:1.8;stroke-linecap:round}
.del-link{display:block;text-align:center;margin-top:28px;font-size:14px;color:var(--red)}
`;

const head = () => `<style>${CSS}</style><script src="/reserve.js?v=${RESERVE_VERSION}" defer></script>`;
const norm = (s) => String(s ?? '').normalize('NFKC').toLowerCase();

export { NEAR_KM };

/** 2点の距離（km） */
export function distanceKm(a, b) {
  const r = (x) => (x * Math.PI) / 180;
  const dLat = r(b.lat - a.lat), dLng = r(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}
const hasPos = (f) => Number.isFinite(f.lat) && Number.isFinite(f.lng);

/** 一覧の絞り込み（施設名・駅・住所の文字、スポーツ、屋内・屋外、ラケット貸し出しあり）。
    場所（緯度・経度）があれば 10km 以内だけを近い順に並べ、distance（km）を付ける。
    位置がなければ、q の文字で施設名・駅・住所を探す */
export function filterFacilities(list, { q = '', at = null, sport = '', place = '', racket = false } = {}) {
  const words = at ? [] : norm(q).split(/\s+/).filter(Boolean);
  const out = list.filter((f) => {
    if (sport && !f.sports.includes(sport)) return false;
    if (place && !(f.place === place || f.place === 'both')) return false;
    if (racket && !['free', 'paid'].includes(f.rental)) return false;
    const hay = norm(`${f.name} ${f.station} ${f.address}`);
    return words.every((w) => hay.includes(w));
  });
  if (!at) return out;
  return out
    .filter(hasPos)
    .map((f) => ({ ...f, distance: distanceKm(at, f) }))
    .filter((f) => f.distance <= NEAR_KM)
    .sort((a, b) => a.distance - b.distance);
}
const kmText = (d) => (d < 1 ? `約${Math.max(100, Math.round(d * 10) * 100)}m` : `約${d.toFixed(1)}km`);

/** 料金：1行ずつ出す。金額のない行（「Oneコート」など）は小見出し */
function priceHtml(v) {
  const lines = String(v || '').split('\n').map((x) => x.trim()).filter(Boolean);
  if (!lines.length) return '<span class="none">未確認</span>';
  return `<span class="price">${lines.map((l) => `<span${/[0-9０-９]/.test(l) && /円/.test(l) ? '' : ' class="ph"'}>${esc(l)}</span>`).join('')}</span>`;
}

const placeBadge = (f) => (f.place ? `<span class="badge pl-${f.place}">${PLACES[f.place]}</span>` : '');
const rentalHtml = (f) =>
  f.rental === 'free' ? '<span class="badge free">無料で貸し出し</span>'
  : f.rental === 'paid' ? `<span class="badge paid">有料${f.rental_fee ? ` ${esc(f.rental_fee)}` : ''}</span>`
  : f.rental === 'none' ? '<span class="none">貸し出しなし</span>'
  : '<span class="none">未確認</span>';
const orNone = (v) => (v ? esc(v) : '<span class="none">未確認</span>');
const mapQuery = (f) => [f.name, f.address].filter(Boolean).join(' ');

function card(f) {
  const addr = f.address
    ? `<a class="addr" href="${esc(mapLinks(mapQuery(f)).google)}" target="_blank" rel="noopener" data-sheet="map-${esc(f.id)}">${esc(f.address)}</a>`
    : '<span class="none">未確認</span>';
  return `<article class="rv">
<div><h2 class="rv-name">${esc(f.name)}</h2><div class="rv-tags">${f.distance != null ? `<span class="badge dist">${kmText(f.distance)}</span>` : ''}${f.sports.map((s) => `<span class="badge">${esc(s)}</span>`).join('')}${placeBadge(f)}</div></div>
<a class="btn primary" href="${esc(f.url)}" target="_blank" rel="noopener">予約する${ICON.ext}</a>
<dl class="rv-meta">
<div><dt>${ICON.train}最寄駅</dt><dd>${orNone(f.station)}</dd></div>
<div><dt>${ICON.pin}住所</dt><dd>${addr}</dd></div>
<div><dt>${ICON.yen}料金</dt><dd>${priceHtml(f.price)}</dd></div>
<div><dt>${ICON.paddle}ラケット</dt><dd>${rentalHtml(f)}</dd></div>
</dl>
<a class="rv-log" href="/admin/bookings/new?facility=${esc(f.id)}">予約したら記録する</a></article>`;
}

/** 住所を押したときに下から出す選択（ほかの操作はできない。JS がないときは住所のリンクで Googleマップを開く） */
function sheet(f) {
  if (!f.address) return '';
  const l = mapLinks(mapQuery(f));
  return `<dialog id="map-${esc(f.id)}" class="sheet" aria-label="地図アプリで開く"><div class="sheet-g"><p class="sheet-h">${esc(f.name)}<small>${esc(f.address)}</small></p><a class="sheet-b" href="${esc(l.google)}" target="_blank" rel="noopener">Googleマップで開く</a><a class="sheet-b" href="${esc(l.apple)}" target="_blank" rel="noopener">Appleマップで開く</a></div><form method="dialog"><button class="sheet-c" type="submit">キャンセル</button></form></dialog>`;
}

export function reserveListPage(all, { q = '', at = null, sport = '', place = '', racket = false, mapsKey = '' } = {}) {
  const state = { q, at, sport, place, racket };
  const shown = filterFacilities(all, state);
  const href = (change) => {
    const s = { ...state, ...change };
    const p = new URLSearchParams();
    if (s.q) p.set('q', s.q);
    if (s.q && s.at) { p.set('lat', s.at.lat.toFixed(5)); p.set('lng', s.at.lng.toFixed(5)); }
    if (s.sport) p.set('sport', s.sport);
    if (s.place) p.set('place', s.place);
    if (s.racket) p.set('racket', '1');
    const qs = p.toString();
    return `/admin/reserve${qs ? `?${qs}` : ''}`;
  };
  const chip = (label, on, change) => `<a class="rv-chip" href="${esc(href(change))}"${on ? ' aria-current="true"' : ''}>${esc(label)}</a>`;
  const sports = [...new Set([...SPORTS.filter((s) => all.some((f) => f.sports.includes(s))), ...all.flatMap((f) => f.sports)])];
  const chips = [
    chip('すべて', !sport && !place && !racket, { sport: '', place: '', racket: false }),
    ...sports.map((s) => chip(s, sport === s, { sport: sport === s ? '' : s })),
    chip('屋内', place === 'indoor', { place: place === 'indoor' ? '' : 'indoor' }),
    chip('屋外', place === 'outdoor', { place: place === 'outdoor' ? '' : 'outdoor' }),
    chip('ラケット貸し出しあり', racket, { racket: !racket }),
  ].join('');
  const hidden = [sport && ['sport', sport], place && ['place', place], racket && ['racket', '1']]
    .filter(Boolean)
    .map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v)}">`)
    .join('');
  const filtered = q || sport || place || racket;
  const noPos = at ? all.filter((f) => !hasPos(f)).length : 0;
  const count = at && q
    ? `<p class="rv-near"><b>「${esc(q)}」</b>から${NEAR_KM}km 以内・近い順　${shown.length}件${noPos ? `<br><small>位置が未設定の施設（${noPos}件）は出ていません。</small>` : ''}</p>`
    : `<p class="rv-count">${shown.length}件${filtered && shown.length !== all.length ? `（全${all.length}件）` : ''}</p>`;
  const body = !all.length
    ? '<p class="muted">まだ施設がありません。</p><p><a class="btn primary" href="/admin/facilities/new">＋ 施設を追加</a></p>'
    : `<form class="rv-filter" method="get" action="/admin/reserve" role="search" id="rv-form">
<div class="rv-where"><label class="rv-search">${ICON.search}<input type="search" name="q" value="${esc(q)}" placeholder="施設名・駅名・地名で探す" aria-label="施設名・駅名・地名で探す" enterkeyhint="search" autocomplete="off" data-where data-names="${esc(JSON.stringify(all.map((f) => f.name)))}"${mapsKey ? ` data-maps-key="${esc(mapsKey)}"` : ''} role="combobox" aria-expanded="false" aria-controls="rv-where-list"><button type="button" class="rv-here" data-here>現在地</button></label><div class="loc-list" id="rv-where-list" role="listbox" hidden data-where-list></div></div>
<input type="hidden" name="lat" value="${at ? at.lat.toFixed(5) : ''}" data-lat><input type="hidden" name="lng" value="${at ? at.lng.toFixed(5) : ''}" data-lng>${hidden}
<nav class="rv-chips" aria-label="絞り込み">${chips}</nav>
</form>
${count}
${shown.map(card).join('\n') || `<p class="muted">条件に合う施設がありません。<a href="/admin/reserve">絞り込みをやめる</a></p>`}
${shown.map(sheet).join('')}
<p class="rv-note">料金や貸し出しは変わることがあります。くわしくは各施設のページでご確認ください。</p>`;
  return layout(
    'コートを予約する',
    `<div class="rv-head"><h1>コートを予約する</h1><span class="rv-links"><a href="/admin/bookings">予約の記録</a><a href="/admin/facilities">施設の追加・編集</a></span></div>
<p class="rv-lead">予約は各施設のページで行います（Spolynk Spot では予約しません）。</p>${body}`,
    { admin: true, extraHead: head() },
  );
}

/** 主催者用：登録した施設の一覧（押すと編集）。位置が未設定の施設は Google からまとめて設定できる */
export function facilityAdminListPage(list, { flash = '', mapsKey = '' } = {}) {
  const missing = list.filter((f) => !hasPos(f));
  const rows = list
    .map((f) => `<a class="fa-row" href="/admin/facilities/${esc(f.id)}"><b>${esc(f.name)}${hasPos(f) ? '' : '<span class="badge warn">位置が未設定</span>'}</b><small>${esc([...f.sports, PLACES[f.place]].filter(Boolean).join('・'))}　${esc(f.url)}</small></a>`)
    .join('');
  const bulk = missing.length && mapsKey
    ? `<div class="notice" data-geo-bulk data-maps-key="${esc(mapsKey)}" data-items="${esc(JSON.stringify(missing.map((f) => ({ id: f.id, q: [f.name, f.address].filter(Boolean).join(' ') }))))}">位置が未設定の施設が${missing.length}件あります。位置がないと、駅名や地名で近くを探したときに出ません。<br><button class="small" type="button" data-geo-run>Google から位置をまとめて設定</button> <span data-geo-msg></span></div>`
    : missing.length ? `<div class="notice">位置が未設定の施設が${missing.length}件あります。施設を開いて、施設名か住所を Google の候補から選び直すと設定されます。</div>` : '';
  return layout(
    '予約できる施設',
    `${flash ? `<div class="notice ok">${esc(flash)}</div>` : ''}<div class="rv-head"><h1>予約できる施設</h1><a href="/admin/reserve">「予約する」を見る</a></div>
<p class="rv-lead">「予約する」に出す施設です。押すと編集できます。</p>
${bulk}
<p><a class="btn primary" href="/admin/facilities/new">＋ 施設を追加</a></p>
${rows ? `<div class="fa-list">${rows}</div>` : '<p class="muted">まだ施設がありません。</p>'}`,
    { admin: true, extraHead: head() },
  );
}

const REQ = '<span class="req">必須</span>';

/** 施設の追加・編集。施設名・住所・最寄駅は入れると Google の候補が出る（キーがあるときだけ）。
    施設名か住所を選ぶと、正式名称・住所・最寄駅・位置が入る */
export function facilityForm(f, { error = '', mapsKey = '' } = {}) {
  const editing = Boolean(f?.id);
  const sports = f?.sports || [];
  const other = sports.filter((s) => !SPORTS.includes(s)).join('、');
  const radio = (name, opts, cur) =>
    Object.entries(opts).map(([v, label]) => `<label><input type="radio" name="${name}" value="${v}"${cur === v ? ' checked' : ''}>${label}</label>`).join('');
  const ac = (kind) => (mapsKey ? ` data-ac="${kind}" autocomplete="off" role="combobox" aria-expanded="false" aria-controls="ac-${kind}"` : '');
  const list = (kind) => (mapsKey ? `<div class="loc-list" id="ac-${kind}" role="listbox" hidden data-ac-list="${kind}"></div>` : '');
  const pos = hasPos(f || {});
  const body = `<form class="ef" id="facility-form" method="post" action="${editing ? `/admin/facilities/${esc(f.id)}` : '/admin/facilities'}" novalidate${mapsKey ? ` data-maps-key="${esc(mapsKey)}"` : ''}>
<div class="ef-top"><a href="/admin/facilities">← もどる</a></div>
<h1 style="margin:14px 0 6px">${editing ? '施設を編集' : '施設を追加'}</h1>
${error ? `<div class="notice err" role="alert">${esc(error)}</div>` : ''}
<div class="opts-h">施設</div>
<div class="box">
<div class="fld"><label for="f-name"><span>施設名（正式名称）${REQ}</span></label><div class="ac"><input id="f-name" name="name" value="${esc(f?.name)}" required maxlength="120" aria-label="施設名"${mapsKey ? ' placeholder="入れると Google の候補が出ます"' : ''}${ac('name')}>${list('name')}</div></div>
<div class="fld"><label for="f-address"><span>住所</span></label><div class="ac"><input id="f-address" name="address" value="${esc(f?.address)}" maxlength="200" aria-label="住所"${ac('address')}>${list('address')}</div></div>
<div class="fld"><label for="f-station"><span>最寄駅</span></label><div class="ac"><input id="f-station" name="station" value="${esc(f?.station)}" maxlength="100" placeholder="例：赤羽橋駅 徒歩約5分" aria-label="最寄駅"${ac('station')}>${list('station')}</div></div>
<label class="fld"><span>予約ページの URL${REQ}</span><input name="url" type="url" inputmode="url" value="${esc(f?.url)}" required maxlength="500" placeholder="https://" aria-label="予約ページの URL"></label>
</div>
<input type="hidden" name="lat" value="${pos ? f.lat : ''}" data-lat><input type="hidden" name="lng" value="${pos ? f.lng : ''}" data-lng>
<p class="geo${pos ? ' ok' : ''}" data-geo>${pos ? '位置：設定済み（駅名や地名で近くを探したときに出ます）' : '位置：未設定（施設名か住所を Google の候補から選ぶと設定されます）'}</p>
<p class="find-msg" data-fmsg hidden></p>
<div class="opts-h">対象スポーツ${REQ}</div>
<div class="box" data-sports><div class="sports">${SPORTS.map((s) => `<label><input type="checkbox" name="sports" value="${esc(s)}"${sports.includes(s) ? ' checked' : ''}>${esc(s)}</label>`).join('')}</div>
<label class="fld" style="border-top:1px solid var(--line)"><span>ほかのスポーツ</span><input name="sport_other" value="${esc(other)}" maxlength="60" placeholder="例：スカッシュ、ラケットボール" aria-label="ほかのスポーツ"></label></div>
<div class="opts-h">屋内・屋外</div>
<div class="box"><div class="fld"><div class="seg">${radio('place', { indoor: '屋内', outdoor: '屋外', both: '両方' }, f?.place)}</div></div></div>
<div class="opts-h">一覧に出す内容</div>
<div class="box">
<label class="fld"><span>料金<small>時間帯ごとに1行ずつ。コートの種類ごとに分けるときは、種類の名前だけの行を入れる</small></span><textarea name="price" rows="${Math.max(4, String(f?.price || '').split('\n').length + 1)}" maxlength="400" placeholder="平日（9:00-17:00）4,400円&#10;平日（17:00-22:00）5,500円&#10;土日祝（9:00-22:00）6,600円" aria-label="料金">${esc(f?.price)}</textarea></label>
<div class="fld"><span>ラケットの貸し出し</span><div class="seg">${radio('rental', RENTALS, f?.rental)}</div></div>
<label class="fld rental-fee"><span>貸し出しの料金</span><input name="rental_fee" value="${esc(f?.rental_fee)}" maxlength="50" placeholder="例：パドル 500円／1時間" aria-label="貸し出しの料金"></label>
</div>
<p class="form-err" role="alert" hidden data-form-err></p>
<div class="submit-row"><a class="btn secondary submit" href="/admin/facilities" style="text-align:center;background:#fff;color:var(--navy);border:1px solid var(--navy)">キャンセル</a><button class="primary submit" type="submit">${editing ? '保存する' : '追加する'}</button></div>
${editing ? `<a class="del-link" href="/admin/facilities/${esc(f.id)}/delete">この施設を削除する</a>` : ''}
</form>`;
  return layout(editing ? '施設を編集' : '施設を追加', body, { admin: true, extraHead: `<style>${FORM_CSS}</style>${head()}` });
}

export function facilityDeletePage(f) {
  return layout(
    '施設を削除',
    `<h1>施設を削除しますか？</h1><p><b>${esc(f.name)}</b> を「予約する」の一覧から消します。元には戻せません。</p>
<form method="post" action="/admin/facilities/${esc(f.id)}/delete"><input type="hidden" name="confirm" value="yes"><button class="danger" type="submit">削除する</button> <a href="/admin/facilities/${esc(f.id)}">やめる</a></form>`,
    { admin: true },
  );
}

/* ---------- コートの予約の記録 ---------- */

const yenText = (n) => `${Number(n || 0).toLocaleString('ja-JP')}円`;
const timeRange = (b) => `${b.start_time}〜${b.end_time || ''}`;
const dayText = (date) => fmtDateTime(`${date}T00:00`).replace(/ 00:00$/, '');
/** 記録した日時（日本時間） */
const recordedAt = (iso) => {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? fmtDateTime(new Date(t + 9 * 3600e3).toISOString().slice(0, 16)) : '';
};

function bookingRow(b) {
  return `<a class="bk-row" href="/admin/bookings/${esc(b.id)}"><span class="bk-when">${esc(dayText(b.date))} ${esc(timeRange(b))}</span><span class="bk-amt">${esc(yenText(b.amount_yen))}</span>
<span class="bk-fac">${esc(b.facility_name)}</span>
<small>${[[b.court_type, Number(b.courts) > 1 ? `${b.courts}面` : ''].filter(Boolean).map(esc).join(' '), b.event_title && `イベント：${esc(b.event_title)}`, b.note && esc(b.note), `記録：${esc(recordedAt(b.created_at))}`].filter(Boolean).join('　')}</small></a>`;
}

/** 予約の記録の一覧：これから（近い順）と、これまで（新しい順）。合計の金額も出す */
export function bookingListPage(list, { today, flash = '' }) {
  const next = list.filter((b) => b.date >= today);
  const past = list.filter((b) => b.date < today).reverse();
  const month = today.slice(0, 7);
  const sum = (xs) => xs.reduce((t, b) => t + Number(b.amount_yen || 0), 0);
  const thisMonth = list.filter((b) => b.date.startsWith(month));
  const section = (title, xs, empty) => `<div class="bk-h">${title}（${xs.length}件）</div>${xs.length ? `<div class="fa-list" style="margin-top:0">${xs.map(bookingRow).join('')}</div>` : `<p class="muted">${empty}</p>`}`;
  return layout(
    'コートの予約の記録',
    `${flash ? `<div class="notice ok">${esc(flash)}</div>` : ''}<div class="rv-head"><h1>コートの予約の記録</h1><a href="/admin/reserve">「予約する」を見る</a></div>
<p class="rv-lead">各施設のサイトで予約したコートの、日時と金額の記録です。押すと直せます。</p>
<div class="bk-sum"><div><small>これからの予約</small><b>${esc(yenText(sum(next)))}</b></div><div><small>${Number(month.slice(5))}月の予約</small><b>${esc(yenText(sum(thisMonth)))}</b></div></div>
<p><a class="btn primary" href="/admin/bookings/new">＋ 予約を記録する</a></p>
${section('これから', next, 'これからの予約はありません。')}
${section('これまで', past, 'まだ記録がありません。')}`,
    { admin: true, extraHead: head() },
  );
}

/** 予約の記録の追加・編集。使うイベントを先に選ぶと、日付・時間・施設が入る。施設は「予約する」の施設から選ぶ
    （登録にない施設は名前を入れる）。金額は施設の料金（時間帯ごと）と時間・面数から計算して入れる（直せる） */
export function bookingForm(b, { facilities = [], events = [], error = '' } = {}) {
  const editing = Boolean(b?.id);
  const cur = facilities.find((f) => f.id === b?.facility_id);
  const other = Boolean(b?.facility_name) && !cur;
  const facOpts = `<option value=""${!cur && !other ? ' selected' : ''} disabled>選んでください</option>${facilities
    .map((f) => `<option value="${esc(f.id)}"${cur?.id === f.id ? ' selected' : ''}>${esc(f.name)}</option>`)
    .join('')}<option value="other"${other ? ' selected' : ''}>登録にない施設</option>`;
  const evOpts = `<option value="">なし</option>${events
    .map((e) => `<option value="${esc(e.id)}" data-date="${esc(e.starts_at.slice(0, 10))}" data-start="${esc(e.starts_at.slice(11, 16))}" data-end="${esc((e.ends_at || '').slice(11, 16))}" data-venue="${esc(e.venue_name)}"${b?.event_id === e.id ? ' selected' : ''}>${esc(fmtDateTime(e.starts_at).replace(/ \d\d:\d\d$/, ''))} ${esc(e.title)}</option>`)
    .join('')}`;
  const types = cur ? parsePrice(cur.price).map((g) => g.type) : [];
  const typeOpts = types.map((t) => `<option value="${esc(t)}"${b?.court_type === t ? ' selected' : ''}>${esc(t || 'ふつう')}</option>`).join('');
  const courts = Number(b?.courts) || 1;
  const facData = facilities.map((f) => ({ id: f.id, name: f.name, price: f.price || '' }));
  const body = `<form class="ef" id="booking-form" method="post" action="${editing ? `/admin/bookings/${esc(b.id)}` : '/admin/bookings'}" data-facilities="${esc(JSON.stringify(facData))}">
<div class="ef-top"><a href="/admin/bookings">← もどる</a></div>
<h1 style="margin:14px 0 6px">${editing ? '予約の記録を直す' : '予約を記録する'}</h1>
${error ? `<div class="notice err" role="alert">${esc(error)}</div>` : ''}
<div class="opts-h">イベント</div>
<div class="box">
<label class="fld"><span>使うイベント<small>先に選ぶと、日付・時間・施設（場所が登録した施設と同じとき）が入ります</small></span><select name="event_id" aria-label="使うイベント">${evOpts}</select></label>
</div>
<div class="opts-h">コート</div>
<div class="box">
<label class="fld"><span>施設${REQ}</span><select name="facility" required aria-label="施設">${facOpts}</select></label>
<label class="fld bk-other"><span>施設名</span><input name="facility_name" value="${esc(other ? b.facility_name : '')}" maxlength="120" aria-label="施設名"></label>
<label class="fld bk-type"${types.length > 1 ? '' : ' hidden'}><span>コートの種類</span><select name="court_type" aria-label="コートの種類">${typeOpts}</select></label>
<label class="fld"><span>日付${REQ}</span><input type="date" name="date" required value="${esc(b?.date)}" aria-label="日付"></label>
<div class="fld"><span>時間${REQ}</span><div class="bk-time"><select name="start_time" required aria-label="開始">${timeOpts(b?.start_time || '13:00')}</select><span>〜</span><select name="end_time" aria-label="終了">${timeOpts(b?.end_time === undefined ? '15:00' : b?.end_time || '', '未定')}</select></div></div>
<label class="fld"><span>面数</span><select name="courts" aria-label="面数" class="bk-courts">${Array.from({ length: 10 }, (_, k) => `<option value="${k + 1}"${courts === k + 1 ? ' selected' : ''}>${k + 1}面</option>`).join('')}</select></label>
<div class="fld"><label for="bk-amount"><span>金額（円）${REQ}<small>施設の料金と時間・面数から計算して入れます。直すこともできます（半角の数字）</small></span></label><input id="bk-amount" name="amount_yen" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="7" required autocomplete="off" value="${esc(b?.amount_yen ?? '')}" placeholder="8000" aria-label="金額">
<p class="bk-calc" data-calc hidden></p><button type="button" class="small" data-calc-use hidden></button></div>
</div>
<div class="opts-h">メモ</div>
<div class="box">
<label class="fld"><span>メモ<small>コート番号・予約番号・支払い方法など</small></span><input name="note" value="${esc(b?.note)}" maxlength="200" aria-label="メモ"></label>
</div>
<div class="submit-row"><a class="btn secondary submit" href="/admin/bookings" style="text-align:center;background:#fff;color:var(--navy);border:1px solid var(--navy)">キャンセル</a><button class="primary submit" type="submit">${editing ? '保存する' : '記録する'}</button></div>
${editing ? `<a class="del-link" href="/admin/bookings/${esc(b.id)}/delete">この記録を削除する</a>` : ''}
</form>`;
  return layout(editing ? '予約の記録を直す' : '予約を記録する', body, {
    admin: true,
    extraHead: `<style>${FORM_CSS}
.fld.bk-other{display:none}
.box:has([name=facility] option[value=other]:checked) .fld.bk-other{display:block}
.fld[hidden]{display:none!important}
.bk-time{display:flex;align-items:center;gap:8px}
.bk-time select,.bk-courts{width:auto}
.bk-calc{font-size:13px;color:var(--gray);margin:6px 0 0;white-space:pre-line}
.bk-calc.err{color:var(--red)}
[data-calc-use]{margin-top:6px}
[data-calc-use][hidden]{display:none}
#bk-amount{font-weight:700}</style>${head()}`,
  });
}

export function bookingDeletePage(b) {
  return layout(
    '予約の記録を削除',
    `<h1>この記録を削除しますか？</h1><p><b>${esc(dayText(b.date))} ${esc(timeRange(b))}　${esc(b.facility_name)}</b>（${esc(yenText(b.amount_yen))}）の記録を消します。施設での予約は取り消されません。元には戻せません。</p>
<form method="post" action="/admin/bookings/${esc(b.id)}/delete"><input type="hidden" name="confirm" value="yes"><button class="danger" type="submit">削除する</button> <a href="/admin/bookings/${esc(b.id)}">やめる</a></form>`,
    { admin: true },
  );
}
