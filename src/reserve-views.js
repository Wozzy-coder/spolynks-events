// 「予約する」：コートを予約できる施設の一覧（主催者の画面）。予約そのものは各施設のページで行う
import { layout, mapLinks, FORM_CSS } from './views.js';
import { esc } from './util.js';
import { RESERVE_VERSION } from './reserve-script.js';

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
.rv-lead{color:var(--gray);font-size:14px;margin:-8px 0 16px}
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

/** 一覧の絞り込み（施設名・駅・住所の文字、スポーツ、屋内・屋外、ラケット貸し出しあり） */
export function filterFacilities(list, { q = '', sport = '', place = '', racket = false } = {}) {
  const words = norm(q).split(/\s+/).filter(Boolean);
  return list.filter((f) => {
    if (sport && !f.sports.includes(sport)) return false;
    if (place && !(f.place === place || f.place === 'both')) return false;
    if (racket && !['free', 'paid'].includes(f.rental)) return false;
    const hay = norm(`${f.name} ${f.station} ${f.address}`);
    return words.every((w) => hay.includes(w));
  });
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
<div><h2 class="rv-name">${esc(f.name)}</h2><div class="rv-tags">${f.sports.map((s) => `<span class="badge">${esc(s)}</span>`).join('')}${placeBadge(f)}</div></div>
<a class="btn primary" href="${esc(f.url)}" target="_blank" rel="noopener">予約する${ICON.ext}</a>
<dl class="rv-meta">
<div><dt>${ICON.train}最寄駅</dt><dd>${orNone(f.station)}</dd></div>
<div><dt>${ICON.pin}住所</dt><dd>${addr}</dd></div>
<div><dt>${ICON.yen}料金</dt><dd>${orNone(f.price)}</dd></div>
<div><dt>${ICON.paddle}ラケット</dt><dd>${rentalHtml(f)}</dd></div>
</dl></article>`;
}

/** 住所を押したときに下から出す選択（ほかの操作はできない。JS がないときは住所のリンクで Googleマップを開く） */
function sheet(f) {
  if (!f.address) return '';
  const l = mapLinks(mapQuery(f));
  return `<dialog id="map-${esc(f.id)}" class="sheet" aria-label="地図アプリで開く"><div class="sheet-g"><p class="sheet-h">${esc(f.name)}<small>${esc(f.address)}</small></p><a class="sheet-b" href="${esc(l.google)}" target="_blank" rel="noopener">Googleマップで開く</a><a class="sheet-b" href="${esc(l.apple)}" target="_blank" rel="noopener">Appleマップで開く</a></div><form method="dialog"><button class="sheet-c" type="submit">キャンセル</button></form></dialog>`;
}

export function reserveListPage(all, { q = '', sport = '', place = '', racket = false } = {}) {
  const state = { q, sport, place, racket };
  const shown = filterFacilities(all, state);
  const href = (change) => {
    const s = { ...state, ...change };
    const p = new URLSearchParams();
    if (s.q) p.set('q', s.q);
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
  const body = !all.length
    ? '<p class="muted">まだ施設がありません。</p><p><a class="btn primary" href="/admin/facilities/new">＋ 施設を追加</a></p>'
    : `<form class="rv-filter" method="get" action="/admin/reserve" role="search">
<label class="rv-search">${ICON.search}<input type="search" name="q" value="${esc(q)}" placeholder="施設名・駅名・住所で探す" aria-label="施設名・駅名・住所で探す" enterkeyhint="search"></label>${hidden}
<nav class="rv-chips" aria-label="絞り込み">${chips}</nav>
</form>
<p class="rv-count">${shown.length}件${filtered && shown.length !== all.length ? `（全${all.length}件）` : ''}</p>
${shown.map(card).join('\n') || `<p class="muted">条件に合う施設がありません。<a href="/admin/reserve">絞り込みをやめる</a></p>`}
${shown.map(sheet).join('')}
<p class="rv-note">料金や貸し出しは変わることがあります。くわしくは各施設のページでご確認ください。</p>`;
  return layout(
    'コートを予約する',
    `<div class="rv-head"><h1>コートを予約する</h1><a href="/admin/facilities">施設の追加・編集</a></div>
<p class="rv-lead">予約は各施設のページで行います（Spolynk Spot では予約しません）。</p>${body}`,
    { admin: true, extraHead: head() },
  );
}

/** 主催者用：登録した施設の一覧（押すと編集） */
export function facilityAdminListPage(list, { flash = '' } = {}) {
  const rows = list
    .map((f) => `<a class="fa-row" href="/admin/facilities/${esc(f.id)}"><b>${esc(f.name)}</b><small>${esc([...f.sports, PLACES[f.place]].filter(Boolean).join('・'))}　${esc(f.url)}</small></a>`)
    .join('');
  return layout(
    '予約できる施設',
    `${flash ? `<div class="notice ok">${esc(flash)}</div>` : ''}<div class="rv-head"><h1>予約できる施設</h1><a href="/admin/reserve">「予約する」を見る</a></div>
<p class="rv-lead">「予約する」に出す施設です。押すと編集できます。</p>
<p><a class="btn primary" href="/admin/facilities/new">＋ 施設を追加</a></p>
${rows ? `<div class="fa-list">${rows}</div>` : '<p class="muted">まだ施設がありません。</p>'}`,
    { admin: true, extraHead: head() },
  );
}

const REQ = '<span class="req">必須</span>';

/** 施設の追加・編集。Google で探すと正式名称・住所・最寄駅が入る（キーがあるときだけ） */
export function facilityForm(f, { error = '', mapsKey = '' } = {}) {
  const editing = Boolean(f?.id);
  const sports = f?.sports || [];
  const other = sports.filter((s) => !SPORTS.includes(s)).join('、');
  const radio = (name, opts, cur) =>
    Object.entries(opts).map(([v, label]) => `<label><input type="radio" name="${name}" value="${v}"${cur === v ? ' checked' : ''}>${label}</label>`).join('');
  const find = mapsKey
    ? `<div class="opts-h">Google で施設を探す</div>
<div class="box"><div class="loc">${ICON.search}<div class="loc-in"><input data-fsearch data-maps-key="${esc(mapsKey)}" placeholder="施設名を入れると候補が出ます" aria-label="Google で施設を探す" autocomplete="off" role="combobox" aria-expanded="false" aria-controls="fsearch-list"></div></div><div class="loc-list" id="fsearch-list" role="listbox" hidden data-flist></div></div>
<p class="find-msg" data-fmsg hidden></p>`
    : '';
  const body = `<form class="ef" id="facility-form" method="post" action="${editing ? `/admin/facilities/${esc(f.id)}` : '/admin/facilities'}" novalidate>
<div class="ef-top"><a href="/admin/facilities">← もどる</a></div>
<h1 style="margin:14px 0 6px">${editing ? '施設を編集' : '施設を追加'}</h1>
${error ? `<div class="notice err" role="alert">${esc(error)}</div>` : ''}
${find}
<div class="opts-h">施設</div>
<div class="box">
<label class="fld"><span>施設名（正式名称）${REQ}</span><input name="name" value="${esc(f?.name)}" required maxlength="120" aria-label="施設名"></label>
<label class="fld"><span>住所</span><input name="address" value="${esc(f?.address)}" maxlength="200" aria-label="住所"></label>
<label class="fld"><span>最寄駅</span><input name="station" value="${esc(f?.station)}" maxlength="100" placeholder="例：赤羽橋駅 徒歩約5分" aria-label="最寄駅"></label>
<label class="fld"><span>予約ページの URL${REQ}</span><input name="url" type="url" inputmode="url" value="${esc(f?.url)}" required maxlength="500" placeholder="https://" aria-label="予約ページの URL"></label>
</div>
<div class="opts-h">対象スポーツ${REQ}</div>
<div class="box" data-sports><div class="sports">${SPORTS.map((s) => `<label><input type="checkbox" name="sports" value="${esc(s)}"${sports.includes(s) ? ' checked' : ''}>${esc(s)}</label>`).join('')}</div>
<label class="fld" style="border-top:1px solid var(--line)"><span>ほかのスポーツ</span><input name="sport_other" value="${esc(other)}" maxlength="60" placeholder="例：スカッシュ、ラケットボール" aria-label="ほかのスポーツ"></label></div>
<div class="opts-h">屋内・屋外</div>
<div class="box"><div class="fld"><div class="seg">${radio('place', { indoor: '屋内', outdoor: '屋外', both: '両方' }, f?.place)}</div></div></div>
<div class="opts-h">一覧に出す内容</div>
<div class="box">
<label class="fld"><span>料金</span><input name="price" value="${esc(f?.price)}" maxlength="100" placeholder="例：1面1時間 4,400円〜" aria-label="料金"></label>
<div class="fld"><span>ラケットの貸し出し</span><div class="seg">${radio('rental', RENTALS, f?.rental)}</div></div>
<label class="fld rental-fee"><span>貸し出しの料金</span><input name="rental_fee" value="${esc(f?.rental_fee)}" maxlength="50" placeholder="例：1本 500円" aria-label="貸し出しの料金"></label>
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
