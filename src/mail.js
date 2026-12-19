// 確認メール（Cloudflare Email Service の send_email バインディング EMAIL）
// MAIL_ENABLED が 'true' で、EMAIL と MAIL_FROM がそろっているときだけ送る。
import { esc, fmtRange, yen, EMAIL_RE } from './util.js';
import { PAY_NOTE } from './views.js';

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
};

// 種類ごとの本文（帯の下の一文）
const LEAD_TEXT = {
  confirmed: '当日お会いできるのを楽しみにしています。',
  waitlisted: '空きが出たら申込み順に繰り上がります。参加が確定したら、メールでお知らせします。',
  promoted: 'キャンセルが出たため、キャンセル待ちから参加が確定しました。当日お会いできるのを楽しみにしています。',
  cancelled: 'このイベントへの申込みを取り消しました。',
  event_cancelled: '誠に申し訳ありませんが、このイベントは中止になりました。',
  event_created: '参加者の確認、イベントの編集・削除は「イベントを管理する」からできます。リンクを知っている人は誰でも管理できるので、他の人には教えないでください。',
};

const C = { navy: '#092742', lime: '#D2FA00', gray: '#6B7C93', line: '#dde3ea', bg: '#FEFFFA' };
const FONT = '-apple-system,BlinkMacSystemFont,&quot;Hiragino Sans&quot;,&quot;Noto Sans JP&quot;,&quot;Yu Gothic&quot;,Meiryo,sans-serif';

/**
 * 確認メールの件名・本文（テキストと HTML）。
 * HTML はメールソフトで崩れないよう、表組みとインラインの style だけで組む。
 * base はロゴ画像の URL に使う（無ければロゴの代わりに文字を出す）。
 */
export function buildMail(kind, event, reg, link, base = '') {
  const head = STATUS_TEXT[kind];
  const subject = `【Spolynks】${head}：${event.title}`;
  const place = `${event.venue_name}${event.venue_address ? `（${event.venue_address}）` : ''}`;
  const showLink = kind !== 'cancelled' && kind !== 'event_cancelled' && !!link;
  const isHost = kind === 'event_created'; // 作った人へ：管理用リンクだけ（キャンセルは出さない）
  const rows = [
    ['イベント', event.title],
    ['日時', fmtRange(event.starts_at, event.ends_at)],
    ['場所', place],
    ['参加費', yen(event.fee_yen), PAY_NOTE],
  ];

  const text = [
    `${reg.name} 様`,
    '',
    `${head}。`,
    LEAD_TEXT[kind],
    '',
    ...rows.map(([k, val, note]) => `${k}：${val}${note ? `（${note}）` : ''}`),
    '',
    ...(showLink && isHost ? ['イベントの管理はこちら：', link, ''] : []),
    ...(showLink && !isHost ? ['申込み内容の確認はこちら：', link, '', 'キャンセルはこちら：', `${link}/cancel`, ''] : []),
    'このメールは送信専用です。',
    'Spolynks',
  ].join('\n');

  const logo = base
    ? `<img src="${esc(base)}/logo-on-navy.png" width="104" height="26" alt="Spolynks" style="display:block;border:0;height:26px;width:104px;color:#ffffff;font-weight:700;font-size:18px">`
    : `<span style="color:#ffffff;font-weight:700;font-size:18px">Spolynks</span>`;
  const rowHtml = rows
    .map(
      ([k, val, note], i) => `<tr>
<td style="padding:12px 0;${i ? `border-top:1px solid ${C.line};` : ''}color:${C.gray};font-size:14px;width:84px;vertical-align:top">${esc(k)}</td>
<td style="padding:12px 0;${i ? `border-top:1px solid ${C.line};` : ''}color:${C.navy};font-size:14px;font-weight:700;vertical-align:top">${esc(val)}${note ? `<div style="font-weight:400;color:${C.gray};font-size:12px;margin-top:2px">${esc(note)}</div>` : ''}</td>
</tr>`,
    )
    .join('');
  // 「申込み内容を見る」と「キャンセルする」を横に並べる。キャンセルは確認ページを開くだけで、そこで押したときに取り消す
  const button = showLink
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0 8px"><tr>
<td style="background:${C.navy};border:1px solid ${C.navy};border-radius:999px">
<a href="${esc(link)}" style="display:inline-block;padding:11px 22px;color:#ffffff;font-size:14px;font-weight:700;text-decoration:none;border-radius:999px">${isHost ? 'イベントを管理する' : '申込み内容を見る'}</a>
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
<p style="margin:0 0 12px;font-size:14px">${esc(LEAD_TEXT[kind])}</p>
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
  try {
    const base = String(env.PUBLIC_ORIGIN || '').replace(/\/+$/, '');
    await env.EMAIL.send({ to, ...sender(env), ...buildMail(kind, event, reg, link, base) });
    return 'sent';
  } catch (e) {
    console.error('mail failed', { kind, registration: reg.id, error: String(e?.message || e).slice(0, 200) });
    return 'failed';
  }
}
