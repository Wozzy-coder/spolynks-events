// 画面（サーバーで HTML を組み立てる。JS なしで動く）
import { esc, fmtRange, fmtDateTime, yen } from './util.js';

const CSS = `
:root{--navy:#092742;--white:#FEFFFA;--lime:#D2FA00;--gray:#6B7C93;--line:#dde3ea;--red:#b42318}
*{box-sizing:border-box}
body{margin:0;background:var(--white);color:var(--navy);font-family:-apple-system,BlinkMacSystemFont,"Hiragino Sans","Noto Sans JP",sans-serif;line-height:1.7;-webkit-text-size-adjust:100%}
a{color:var(--navy)}
header.top{background:var(--navy);padding:12px 20px}
header.top .in{max-width:760px;margin:0 auto;display:flex;align-items:center;justify-content:space-between;gap:12px}
header.top img{height:30px;display:block}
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
dl.info{display:grid;grid-template-columns:6em 1fr;gap:6px 12px;margin:0}
dl.info dt{color:var(--gray);font-size:14px}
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
.hp{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}
table{width:100%;border-collapse:collapse;font-size:14px}
th,td{text-align:left;padding:8px 6px;border-bottom:1px solid var(--line);vertical-align:top}
th{color:var(--gray);font-weight:400}
.tablewrap{overflow-x:auto}
.inline{display:inline}
footer{max-width:760px;margin:0 auto;padding:0 20px 40px;color:var(--gray);font-size:12px}
@media (max-width:560px){.row{grid-template-columns:1fr}dl.info{grid-template-columns:5em 1fr}}
`;

export function layout(title, body, { admin = false, extraHead = '' } = {}) {
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}｜Spolynks</title>
<meta name="robots" content="${admin ? 'noindex,nofollow' : 'index,follow'}">
<link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="apple-touch-icon" href="/apple-touch-icon.png">
<style>${CSS}</style>${extraHead}</head><body>
<header class="top"><div class="in"><a href="${admin ? '/admin' : '/'}"><img src="/logo-on-navy.svg" alt="Spolynks"></a>
<nav>${admin ? '<a href="/">公開ページ</a><a href="/admin/events/new">イベントを作る</a>' : '<a href="/">イベント一覧</a>'}</nav></div></header>
<main>${body}</main>
<footer>Spolynks</footer></body></html>`;
}

function seatsBadge(e) {
  if (e.status === 'cancelled') return '<span class="badge ng">中止</span>';
  if (e.status === 'closed') return '<span class="badge">受付終了</span>';
  if (e.status === 'draft') return '<span class="badge">下書き</span>';
  const left = e.capacity - e.confirmed_count;
  if (left > 0) return `<span class="badge ok">残り${left}枠</span>`;
  return e.waitlist_enabled ? '<span class="badge warn">満員・キャンセル待ち受付中</span>' : '<span class="badge ng">満員</span>';
}

export function publicListPage(events) {
  const items = events.length
    ? events
        .map(
          (e) => `<a class="card" href="/e/${esc(e.id)}">
  <div>${seatsBadge(e)}${e.level ? `<span class="badge">${esc(e.level)}</span>` : ''}</div>
  <div class="t">${esc(e.title)}</div>
  <div class="muted">${esc(fmtRange(e.starts_at, e.ends_at))}　${esc(e.venue_name)}　${esc(yen(e.fee_yen))}</div></a>`,
        )
        .join('')
    : '<p class="muted">いま募集中のイベントはありません。</p>';
  return layout('ピックルボールのイベント', `<h1>ピックルボールのイベント</h1>${items}`);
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

export function eventPage(e, { now, error = '', values = {}, turnstileSiteKey = '' }) {
  const blocker = applyBlocker(e, now);
  const full = e.confirmed_count >= e.capacity;
  const v = (k) => esc(values[k] ?? '');
  const levelOpts = ['初めて', '初心者（数回やったことがある）', '初級', '中級', '上級']
    .map((o) => `<option${values.level === o ? ' selected' : ''}>${o}</option>`)
    .join('');
  const form = blocker
    ? `<div class="notice">${esc(blocker)}</div>`
    : `<h2>${full ? 'キャンセル待ちに申し込む' : '申し込む'}</h2>
${full ? '<div class="notice">いまは満員です。キャンセルが出たら申込み順に繰り上がり、確定したらお知らせします。</div>' : ''}
${error ? `<div class="notice err">${esc(error)}</div>` : ''}
<form method="post" action="/e/${esc(e.id)}/apply">
<div class="f"><label for="name">お名前<span class="req">必須</span></label><input id="name" name="name" required maxlength="60" autocomplete="name" value="${v('name')}"></div>
<div class="f"><label for="email">メールアドレス<span class="req">必須</span></label><input id="email" name="email" type="email" required maxlength="120" autocomplete="email" value="${v('email')}"></div>
<div class="f"><label for="phone">電話番号（当日の連絡用）</label><input id="phone" name="phone" type="tel" maxlength="20" autocomplete="tel" value="${v('phone')}"></div>
<div class="f"><label for="level">ピックルボールの経験</label><select id="level" name="level"><option value="">選んでください</option>${levelOpts}</select></div>
<div class="f"><label for="note">主催者への連絡（任意）</label><textarea id="note" name="note" maxlength="500">${v('note')}</textarea></div>
<div class="hp" aria-hidden="true"><label for="website">website</label><input id="website" name="website" tabindex="-1" autocomplete="off"></div>
${turnstileSiteKey ? `<div class="f"><div class="cf-turnstile" data-sitekey="${esc(turnstileSiteKey)}"></div></div>` : ''}
<p class="muted">参加費は当日、会場でお支払いください（${esc(e.payment_note || '現金など')}）。</p>
<button class="primary" type="submit">${full ? 'キャンセル待ちで申し込む' : 'この内容で申し込む'}</button>
</form>`;
  const body = `<div>${seatsBadge(e)}${e.level ? `<span class="badge">${esc(e.level)}</span>` : ''}</div>
<h1>${esc(e.title)}</h1>
<dl class="info">
<dt>日時</dt><dd>${esc(fmtRange(e.starts_at, e.ends_at))}</dd>
<dt>会場</dt><dd>${esc(e.venue_name)}${e.venue_address ? `<br><span class="muted">${esc(e.venue_address)}</span>` : ''}${e.venue_url ? `<br><a href="${esc(e.venue_url)}" target="_blank" rel="noopener">会場の情報</a>` : ''}</dd>
<dt>定員</dt><dd>${esc(e.capacity)}名（参加確定 ${esc(e.confirmed_count)}名）</dd>
<dt>参加費</dt><dd>${esc(yen(e.fee_yen))}${e.payment_note ? `<br><span class="muted">${esc(e.payment_note)}</span>` : ''}</dd>
${e.apply_deadline ? `<dt>締切</dt><dd>${esc(fmtDateTime(e.apply_deadline))}</dd>` : ''}
</dl>
${e.description ? `<h2>内容</h2><div class="desc">${esc(e.description)}</div>` : ''}
${form}`;
  const extraHead = turnstileSiteKey && !blocker ? '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>' : '';
  return layout(e.title, body, { extraHead });
}

const REG_STATUS = {
  confirmed: ['ok', '参加確定'],
  waitlisted: ['warn', 'キャンセル待ち'],
  cancelled: ['ng', '取り消し済み'],
};

export function registrationPage(reg, e, { justApplied = false, justCancelled = false, position = 0, mailState = '' }) {
  const [cls, label] = REG_STATUS[reg.status];
  let lead = '';
  if (justApplied && reg.status === 'confirmed') lead = '<div class="notice ok">お申込みありがとうございます。参加が確定しました。</div>';
  if (justApplied && reg.status === 'waitlisted') lead = `<div class="notice">キャンセル待ち（${position}番目）で受け付けました。繰り上がったら参加確定になります。</div>`;
  if (justCancelled) lead = '<div class="notice">申込みを取り消しました。</div>';
  const bookmark =
    reg.status !== 'cancelled'
      ? `<p class="muted">このページのURLで、申込みの確認と取り消しができます。${mailState === 'sent' ? '同じURLをメールでもお送りしました。' : 'ブックマークなどで保存してください。'}</p>`
      : '';
  const cancelForm =
    reg.status !== 'cancelled' && e.status !== 'cancelled'
      ? `<h2>申込みを取り消す</h2><form method="post" action="/r/${esc(reg.manage_token)}/cancel"><button class="danger" type="submit">取り消す</button></form>`
      : '';
  const body = `${lead}<h1>申込み内容</h1>
<p><span class="badge ${cls}">${label}</span>${reg.status === 'waitlisted' && position ? `<span class="muted">${position}番目</span>` : ''}</p>
<dl class="info">
<dt>イベント</dt><dd><a href="/e/${esc(e.id)}">${esc(e.title)}</a>${e.status === 'cancelled' ? ' <span class="badge ng">中止</span>' : ''}</dd>
<dt>日時</dt><dd>${esc(fmtRange(e.starts_at, e.ends_at))}</dd>
<dt>会場</dt><dd>${esc(e.venue_name)}</dd>
<dt>参加費</dt><dd>${esc(yen(e.fee_yen))}（${esc(e.payment_note || '当日払い')}）</dd>
<dt>お名前</dt><dd>${esc(reg.name)}</dd>
</dl>${bookmark}${cancelForm}`;
  return layout('申込み内容', body, { extraHead: '<meta name="referrer" content="no-referrer">' }).replace('index,follow', 'noindex,nofollow');
}

export function messagePage(title, text, status = 200) {
  return { html: layout(title, `<h1>${esc(title)}</h1><p>${esc(text)}</p><p><a href="/">イベント一覧へ</a></p>`), status };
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

export function adminListPage(events) {
  const rows = events
    .map(
      (e) => `<a class="card" href="/admin/events/${esc(e.id)}"><div>${seatsBadge(e)}</div><div class="t">${esc(e.title)}</div>
<div class="muted">${esc(fmtRange(e.starts_at, e.ends_at))}　確定 ${e.confirmed_count}/${e.capacity}名　キャンセル待ち ${e.waitlisted_count}名</div></a>`,
    )
    .join('');
  return layout(
    'イベント管理',
    `<h1>イベント管理</h1><p><a class="btn" href="/admin/events/new">イベントを作る</a></p>${rows || '<p class="muted">まだイベントがありません。</p>'}
<form method="post" action="/admin/logout" style="margin-top:40px"><button class="small danger" type="submit">ログアウト</button></form>`,
    { admin: true },
  );
}

export function adminEventForm(e, { error = '' } = {}) {
  const isNew = !e?.id;
  const v = (k, d = '') => esc(e?.[k] ?? d);
  const statusOpts = [
    ['draft', '下書き（公開しない）'],
    ['open', '受付中'],
    ['closed', '受付終了（ページは公開）'],
    ['cancelled', '中止'],
  ]
    .map(([k, l]) => `<option value="${k}"${(e?.status || 'draft') === k ? ' selected' : ''}>${l}</option>`)
    .join('');
  return layout(
    isNew ? 'イベントを作る' : 'イベントを編集',
    `<h1>${isNew ? 'イベントを作る' : 'イベントを編集'}</h1>${error ? `<div class="notice err">${esc(error)}</div>` : ''}
<form method="post" action="${isNew ? '/admin/events' : `/admin/events/${esc(e.id)}`}">
<div class="f"><label for="title">タイトル<span class="req">必須</span></label><input id="title" name="title" required maxlength="100" value="${v('title')}"></div>
<div class="row"><div class="f"><label for="starts_at">開始<span class="req">必須</span></label><input id="starts_at" name="starts_at" type="datetime-local" required value="${v('starts_at')}"></div>
<div class="f"><label for="ends_at">終了</label><input id="ends_at" name="ends_at" type="datetime-local" value="${v('ends_at')}"></div></div>
<div class="f"><label for="apply_deadline">申込み締切（空なら開始時刻まで）</label><input id="apply_deadline" name="apply_deadline" type="datetime-local" value="${v('apply_deadline')}"></div>
<div class="f"><label for="venue_name">会場名<span class="req">必須</span></label><input id="venue_name" name="venue_name" required maxlength="100" value="${v('venue_name')}"></div>
<div class="f"><label for="venue_address">住所</label><input id="venue_address" name="venue_address" maxlength="200" value="${v('venue_address')}"></div>
<div class="f"><label for="venue_url">会場のURL（地図など）</label><input id="venue_url" name="venue_url" type="url" maxlength="300" value="${v('venue_url')}"></div>
<div class="f"><label for="level">対象レベル</label><input id="level" name="level" maxlength="40" placeholder="初心者〜中級者" value="${v('level')}"></div>
<div class="row"><div class="f"><label for="capacity">定員<span class="req">必須</span></label><input id="capacity" name="capacity" type="number" min="1" max="500" required value="${v('capacity', 12)}"></div>
<div class="f"><label for="fee_yen">参加費（円）</label><input id="fee_yen" name="fee_yen" type="number" min="0" max="1000000" value="${v('fee_yen', 0)}"></div></div>
<div class="f"><label for="payment_note">支払い方法</label><input id="payment_note" name="payment_note" maxlength="100" placeholder="当日現金またはPayPay" value="${v('payment_note')}"></div>
<div class="f"><label for="description">内容・持ち物など</label><textarea id="description" name="description" maxlength="4000" rows="8">${v('description')}</textarea></div>
<div class="row"><div class="f"><label for="status">状態</label><select id="status" name="status">${statusOpts}</select></div>
<div class="f"><label for="waitlist_enabled">満員のとき</label><select id="waitlist_enabled" name="waitlist_enabled"><option value="1"${e?.waitlist_enabled === 0 ? '' : ' selected'}>キャンセル待ちを受け付ける</option><option value="0"${e?.waitlist_enabled === 0 ? ' selected' : ''}>受け付けない</option></select></div></div>
<button type="submit">${isNew ? '作成する' : '保存する'}</button>
</form>`,
    { admin: true },
  );
}

export function adminEventPage(e, regs, { origin, flash = '' }) {
  const active = regs.filter((r) => r.status !== 'cancelled');
  const row = (r, i) => `<tr><td>${i + 1}</td><td><span class="badge ${REG_STATUS[r.status][0]}">${REG_STATUS[r.status][1]}</span></td>
<td>${esc(r.name)}</td><td>${esc(r.email)}${r.phone ? `<br>${esc(r.phone)}` : ''}</td><td>${esc(r.level)}</td><td class="desc">${esc(r.note)}</td>
<td>${r.status !== 'cancelled' ? `<form class="inline" method="post" action="/admin/registrations/${esc(r.id)}/cancel"><button class="small danger" type="submit">取消</button></form>` : esc(r.cancelled_by === 'organizer' ? '主催者' : '本人')}</td></tr>`;
  const publicUrl = `${origin}/e/${e.id}`;
  return layout(
    e.title,
    `${flash ? `<div class="notice ok">${esc(flash)}</div>` : ''}<div>${seatsBadge(e)}</div><h1>${esc(e.title)}</h1>
<dl class="info"><dt>日時</dt><dd>${esc(fmtRange(e.starts_at, e.ends_at))}</dd><dt>会場</dt><dd>${esc(e.venue_name)}</dd>
<dt>申込み</dt><dd>確定 ${e.confirmed_count}/${e.capacity}名・キャンセル待ち ${e.waitlisted_count}名</dd>
<dt>公開URL</dt><dd><a href="/e/${esc(e.id)}" target="_blank">${esc(publicUrl)}</a>${e.status === 'draft' ? '<br><span class="muted">下書きのため、まだ公開されていません</span>' : ''}</dd></dl>
<p><a class="btn small" href="/admin/events/${esc(e.id)}/edit">編集する</a> <a class="btn small" href="/admin/events/${esc(e.id)}/registrations.csv">参加者をCSVで出す</a></p>
<h2>参加者（${active.length}名）</h2>
<div class="tablewrap"><table><thead><tr><th>#</th><th>状態</th><th>名前</th><th>連絡先</th><th>経験</th><th>連絡事項</th><th></th></tr></thead>
<tbody>${regs.map(row).join('') || '<tr><td colspan="7" class="muted">まだ申込みはありません</td></tr>'}</tbody></table></div>`,
    { admin: true },
  );
}
