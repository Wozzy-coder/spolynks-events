// 確認メール（Cloudflare Email Service の send_email バインディング EMAIL）
// MAIL_ENABLED が 'true' で、EMAIL と MAIL_FROM がそろっているときだけ送る。
import { esc, fmtRange, fmtDateTime, yen, EMAIL_RE, nowJst, SERVICE_NAME } from './util.js';
import { payNote } from './views.js';
import { policyLines, HOLD_PROMOTED_HOURS } from './stripe.js';

export function mailReady(env) {
  return env.MAIL_ENABLED === 'true' && !!env.EMAIL && !!sender(env);
}

function sender(env) {
  const raw = String(env.MAIL_FROM || '').trim();
  const m = /^(.*?)\s*<([^<>]+)>$/.exec(raw);
  const email = (m ? m[2] : raw).trim();
  if (!EMAIL_RE.test(email)) return null;
  const name = m ? m[1].trim().replace(/^"|"$/g, '') : '';
  const reply = String(env.MAIL_REPLY_TO || '').trim();
  return { from: name ? { email, name } : email, ...(EMAIL_RE.test(reply) ? { replyTo: reply } : {}) };
}

const STATUS_TEXT = {
  confirmed: '参加が確定しました',
  waitlisted: 'キャンセル待ちで受け付けました',
  promoted: 'キャンセル待ちから参加が確定しました',
  cancelled: '申込みを取り消しました',
  event_cancelled: 'イベントが中止になりました',
  event_created: 'イベントを作成しました',
  awaiting: 'お支払いをお待ちしています',
  promoted_pay: '席が空きました。お支払いをお願いします',
  expired: 'お支払いの期限が過ぎたため、申込みを取り消しました',
  pending: 'お申込みを受け付けました（承認待ち）',
  promoted_pending: '席が空きました（承認待ち）',
  approved: '参加が承認されました',
  declined: '今回はご参加いただけないことになりました',
  approval_request: '承認待ちの申込みがあります',
  host_new: '申込みがありました',
  host_cancel: 'キャンセルがありました',
};

// 種類ごとの本文（帯の下の一文）
const LEAD_TEXT = {
  confirmed: '当日お会いできるのを楽しみにしています。',
  waitlisted: '空きが出たら申込み順に繰り上がります。参加が確定したら、メールでお知らせします。',
  promoted: 'キャンセルが出たため、キャンセル待ちから参加が確定しました。当日お会いできるのを楽しみにしています。',
  cancelled: 'このイベントへの申込みを取り消しました。',
  event_cancelled: '誠に申し訳ありませんが、このイベントは中止になりました。',
  event_created: '参加者の確認、イベントの編集・削除は「イベントを管理する」からできます。リンクを知っている人は誰でも管理できるので、他の人には教えないでください。',
  awaiting: '席を30分お取りしています。お支払いが済むと参加確定です。お支払い画面を閉じてしまった場合は、「お支払いへ進む」から続けられます。',
  promoted_pay: `キャンセルが出たため、キャンセル待ちから繰り上がりました。${HOLD_PROMOTED_HOURS}時間以内にお支払いください。お支払いが済むと参加確定です。期限を過ぎると、次の方に回ります。`,
  expired: 'お支払いが確認できなかったため、申込みを取り消しました。席は次の方に回ります。参加をご希望の場合は、もう一度お申し込みください。',
  pending: 'このイベントは承認制です。主催者が内容を確認し、承認すると参加確定です。結果はメールでお知らせします。',
  promoted_pending: 'キャンセルが出たため、キャンセル待ちから繰り上がりました。このイベントは承認制のため、主催者が承認すると参加確定です。結果はメールでお知らせします。',
  approved: '主催者が参加を承認しました。参加確定です。当日お会いできるのを楽しみにしています。',
  declined: '誠に申し訳ありませんが、主催者の判断により、今回のお申込みはお受けできないことになりました。',
  approval_request: '承認制のイベントに申込みがありました。管理画面で「承認」か「見送る」を選んでください。',
  host_new: 'イベントに申込みがありました。',
  host_cancel: '参加者が申込みをキャンセルしました。',
};

/** 帯の見出し（承認制でカードを仮押さえするときは「お支払い」を「カード情報の入力」にする） */
function headText(kind, event, reg) {
  if (kind === 'awaiting' && reg.approval === 'pending') return 'カード情報の入力をお待ちしています';
  if (kind === 'promoted_pay' && reg.approval === 'pending') return '席が空きました。カード情報の入力をお願いします';
  if (kind === 'host_new' && reg.applicant?.status === 'waitlisted') return 'キャンセル待ちの申込みがありました';
  return STATUS_TEXT[kind];
}

/** 種類と申込みの状況に合わせた本文の一文 */
function leadText(kind, event, reg) {
  let t = LEAD_TEXT[kind];
  if (kind === 'confirmed' && reg.pay_state === 'paid') t = `お支払いを確認しました（${yen(reg.amount_yen)}）。${t}`;
  if (kind === 'waitlisted' && reg.pay_state === 'unpaid') t = `${t}繰り上がったら、カードでお支払いいただきます（キャンセル待ちの間はお支払い不要です）。`;
  if (kind === 'cancelled' && reg.refund_yen > 0) t = `${t}${yen(reg.refund_yen)}を返金しました。カード会社によって、反映まで数日かかることがあります。`;
  if (kind === 'event_cancelled' && reg.refund_yen > 0) t = `${t}お支払いいただいた参加費（${yen(reg.refund_yen)}）は全額返金しました。カード会社によって、反映まで数日かかることがあります。`;
  const held = reg.pay_state === 'unpaid' && reg.authorized_until; // カードを仮押さえ中
  const until = (iso) => fmtDateTime(nowJst(Date.parse(iso)));
  if (kind === 'pending' && held) t = `${t}参加費（${yen(reg.amount_yen)}）はカードで仮押さえしています。承認されたときに引き落とされ、承認されなかった場合は請求されません。`;
  if (kind === 'approved' && reg.status === 'waitlisted')
    t = `主催者が参加を承認しました。いまはキャンセル待ちのため、空きが出て繰り上がったら参加確定です${reg.pay_state === 'unpaid' ? '（そのときにカードでお支払いいただきます）' : ''}。`;
  if (kind === 'approved' && reg.pay_state === 'paid') t = `${t}参加費（${yen(reg.amount_yen)}）を引き落としました。`;
  if (kind === 'declined' && reg.cancelled_by === 'system') t = '期限までに主催者の承認が得られなかったため、お申込みを取り消しました。申し訳ありません。';
  if (['declined', 'cancelled', 'event_cancelled'].includes(kind) && reg.released) t = `${t}カードの仮押さえは取り消しました。請求はありません。`;
  if (kind === 'waitlisted' && reg.approval === 'pending') t = `${t}このイベントは承認制のため、繰り上がったあと、主催者が承認すると参加確定です。`;
  if (kind === 'awaiting' && reg.approval === 'pending')
    t = '席を30分お取りしています。カード情報を入力すると、参加費を仮押さえしてお申込み完了です。引き落としは主催者が承認したときで、承認されなかった場合は請求されません。画面を閉じてしまった場合は、下のボタンから続けられます。';
  if (kind === 'approval_request' && reg.applicant?.authorized_until)
    t = `${t}参加費はカードで仮押さえ済みです。${until(reg.applicant.authorized_until)} までに承認しないと、自動で見送りになります（請求はされません）。`;
  if (kind === 'promoted_pay' && reg.hold_until && reg.approval === 'pending')
    t = `キャンセルが出たため、キャンセル待ちから繰り上がりました。${until(reg.hold_until)} までにカード情報を入力してください。参加費を仮押さえし、主催者が承認したときに引き落とします。期限を過ぎると、次の方に回ります。`;
  else if (kind === 'promoted_pay' && reg.hold_until) t = `キャンセルが出たため、キャンセル待ちから繰り上がりました。${fmtDateTime(nowJst(Date.parse(reg.hold_until)))} までにお支払いください。お支払いが済むと参加確定です。期限を過ぎると、次の方に回ります。`;
  return t;
}

const C = { navy: '#092742', lime: '#D2FA00', gray: '#6B7C93', line: '#dde3ea', bg: '#FEFFFA' };
const FONT = '-apple-system,BlinkMacSystemFont,&quot;Hiragino Sans&quot;,&quot;Noto Sans JP&quot;,&quot;Yu Gothic&quot;,Meiryo,sans-serif';

/**
 * 確認メールの件名・本文（テキストと HTML）。
 * HTML はメールソフトで崩れないよう、表組みとインラインの style だけで組む。
 * base はロゴ画像の URL に使う（無ければロゴの代わりに文字を出す）。
 */
const isHostMail = (kind) => ['event_created', 'approval_request', 'host_new', 'host_cancel'].includes(kind);

/** 主催者への申込み・キャンセルのお知らせの払い方 */
function payText(a) {
  if (a.pay_method === 'onsite') return `現地払い（現金） ${yen(a.amount_yen)}`;
  if (a.pay_state === 'paid' || a.pay_state === 'refunded') return `カード払い済み ${yen(a.amount_yen)}`;
  if (a.pay_state === 'unpaid') return 'カード払い（繰り上がったら支払い）';
  return '無料';
}

export function buildMail(kind, event, reg, link, base = '') {
  const head = headText(kind, event, reg);
  const subject = `【${SERVICE_NAME}】${head}：${event.title}`;
  const place = `${event.venue_name}${event.venue_address ? `（${event.venue_address}）` : ''}`;
  const showLink = !['cancelled', 'event_cancelled', 'expired', 'declined'].includes(kind) && !!link;
  const lead = leadText(kind, event, reg);
  const payButton = kind === 'awaiting' || kind === 'promoted_pay'; // 主ボタンを「お支払いへ進む」にする
  const payLabel = reg.approval === 'pending' ? 'カード情報の入力へ進む' : 'お支払いへ進む';
  const isHost = isHostMail(kind); // 作った人・主催者へ：管理用リンクだけ（キャンセルは出さない）
  const notice = kind === 'host_new' || kind === 'host_cancel';
  const rows = [
    ['イベント', event.title],
    ['日時', fmtRange(event.starts_at, event.ends_at)],
    ['場所', place],
    ...(notice ? [] : [['参加費', yen(reg.pay_state || reg.pay_method === 'onsite' ? reg.amount_yen : event.fee_yen), isHost || kind === 'expired' ? '' : payNote(event, reg)]]),
  ];
  if (notice) {
    const a = reg.applicant;
    rows.push(['申込者', a.name, kind === 'host_new' && a.status === 'waitlisted' ? `キャンセル待ち${reg.waitNo ? ` ${reg.waitNo}番目` : ''}` : '']);
    if (kind === 'host_new' && a.level) rows.push(['レベル', a.level]);
    rows.push(['払い方', payText(a)]);
    if (kind === 'host_cancel' && a.refund_yen > 0) rows.push(['返金', yen(a.refund_yen)]);
    if (kind === 'host_cancel' && a.released) rows.push(['返金', 'カードの仮押さえを取り消し（請求なし）']);
    if (kind === 'host_cancel' && reg.promoted?.length) rows.push(['繰り上がり', reg.promoted.join('、'), 'キャンセル待ちから参加確定（支払いが要る人は支払い待ち）']);
    rows.push(['参加者', `参加確定 ${reg.confirmed}人／定員 ${event.capacity}人${reg.waitlisted ? `（キャンセル待ち ${reg.waitlisted}人）` : ''}`]);
    if (kind === 'host_new' && a.note) rows.push(['連絡事項', a.note]);
  }
  if (kind === 'approval_request') {
    const a = reg.applicant;
    rows.push(['申込者', a.name, a.status === 'waitlisted' ? 'キャンセル待ち' : '']);
    if (a.note) rows.push(['連絡事項', a.note]);
  }
  // カード払いの申込みには、キャンセル規定を添える
  if (reg.pay_state && ['confirmed', 'promoted', 'awaiting', 'promoted_pay', 'pending', 'approved'].includes(kind)) rows.push(['キャンセル規定', policyLines(event).join('\n')]);

  const text = [
    `${reg.name} 様`,
    '',
    `${head}。`,
    lead,
    '',
    ...rows.map(([k, val, note]) => `${k}：${val}${note ? `（${note}）` : ''}`),
    '',
    ...(showLink && isHost ? ['イベントの管理はこちら：', link, ''] : []),
    ...(showLink && !isHost ? [payButton ? `${payLabel.replace(/へ進む$/, '')}はこちら：` : '申込み内容の確認はこちら：', link, '', 'キャンセルはこちら：', `${link}/cancel`, ''] : []),
    'このメールは送信専用です。',
    SERVICE_NAME,
  ].join('\n');

  // ロゴ画像には旧名が入っているので、新しいロゴが届くまでは名前を文字で出す
  const logo = `<span style="color:#ffffff;font-weight:800;font-size:19px;letter-spacing:-0.01em">${esc(SERVICE_NAME)}</span>`;
  const rowHtml = rows
    .map(
      ([k, val, note], i) => `<tr>
<td style="padding:12px 0;${i ? `border-top:1px solid ${C.line};` : ''}color:${C.gray};font-size:14px;width:84px;vertical-align:top">${esc(k)}</td>
<td style="padding:12px 0;${i ? `border-top:1px solid ${C.line};` : ''}color:${C.navy};font-size:14px;font-weight:700;vertical-align:top">${esc(val).replace(/\n/g, '<br>')}${note ? `<div style="font-weight:400;color:${C.gray};font-size:12px;margin-top:2px">${esc(note)}</div>` : ''}</td>
</tr>`,
    )
    .join('');
  // 「申込み内容を見る」と「キャンセルする」を横に並べる。キャンセルは確認ページを開くだけで、そこで押したときに取り消す
  const button = showLink
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0 8px"><tr>
<td style="background:${C.navy};border:1px solid ${C.navy};border-radius:999px">
<a href="${esc(link)}" style="display:inline-block;padding:11px 22px;color:#ffffff;font-size:14px;font-weight:700;text-decoration:none;border-radius:999px">${isHost ? 'イベントを管理する' : payButton ? payLabel : '申込み内容を見る'}</a>
</td>${
      isHost
        ? ''
        : `<td style="width:10px"></td>
<td style="background:#ffffff;border:1px solid ${C.line};border-radius:999px">
<a href="${esc(link)}/cancel" style="display:inline-block;padding:11px 22px;color:${C.navy};font-size:14px;font-weight:700;text-decoration:none;border-radius:999px">キャンセルする</a>
</td>`
    }</tr></table>`
    : '';

  const html = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:${C.bg}">
<div style="display:none;max-height:0;overflow:hidden">${esc(`${head}：${event.title}`)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${C.bg}"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;background:#ffffff;border:1px solid ${C.line};border-radius:12px;border-collapse:separate;overflow:hidden;font-family:${FONT};line-height:1.7">
<tr><td style="background:${C.navy};padding:18px 24px;border-radius:12px 12px 0 0">${logo}</td></tr>
<tr><td style="background:${C.lime};padding:12px 24px;color:${C.navy};font-size:17px;font-weight:700">${esc(head)}</td></tr>
<tr><td style="padding:24px 24px 8px;color:${C.navy};font-size:15px">
<p style="margin:0 0 16px">${esc(reg.name)} 様</p>
<p style="margin:0 0 12px;font-size:14px">${esc(lead)}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse">${rowHtml}</table>
${button}
</td></tr>
<tr><td style="padding:8px 24px 24px;color:${C.gray};font-size:12px">このメールは送信専用です。</td></tr>
</table>
</td></tr></table>
</body></html>`;
  return { subject, text, html };
}

/** 送れなくても申込み自体は成功させる。失敗はログにだけ残す（メールアドレスは出さない）。 */
export async function sendMail(env, to, kind, event, reg, link) {
  if (!mailReady(env)) return 'not-configured';
  if (!EMAIL_RE.test(String(to || ''))) return 'no-address'; // 手動で追加した参加者は、メールアドレスがないことがある
  if (reg?.source === 'manual' && to === reg.email) return 'manual'; // 手動で追加した参加者本人には送らない（取り消し・繰り上がりも）
  try {
    const base = String(env.PUBLIC_ORIGIN || '').replace(/\/+$/, '');
    await env.EMAIL.send({ to, ...sender(env), ...buildMail(kind, event, reg, link, base) });
    return 'sent';
  } catch (e) {
    console.error('mail failed', { kind, registration: reg.id, error: String(e?.message || e).slice(0, 200) });
    return 'failed';
  }
}
