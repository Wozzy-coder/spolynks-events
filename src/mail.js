// 確認メール（Cloudflare Email Service の send_email バインディング EMAIL）
// MAIL_ENABLED が 'true' で、EMAIL と MAIL_FROM がそろっているときだけ送る。
import { esc, fmtRange, yen, EMAIL_RE } from './util.js';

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
};

export function buildMail(kind, event, reg, link) {
  const head = STATUS_TEXT[kind];
  const subject = `【Spolynks】${head}：${event.title}`;
  const lines = [
    `${reg.name} 様`,
    '',
    `「${event.title}」について、${head}。`,
    '',
    `日時：${fmtRange(event.starts_at, event.ends_at)}`,
    `会場：${event.venue_name}${event.venue_address ? `（${event.venue_address}）` : ''}`,
    `参加費：${yen(event.fee_yen)}${event.payment_note ? `（${event.payment_note}）` : ''}`,
    '',
    kind === 'cancelled' || kind === 'event_cancelled' ? '' : `申込み内容の確認・取り消しはこちら：\n${link}`,
    '',
    'Spolynks',
  ];
  const text = lines.join('\n').replace(/\n{3,}/g, '\n\n');
  const html = `<div style="font-family:sans-serif;line-height:1.7;color:#092742">${text
    .split('\n')
    .map((l) => (l.startsWith('https://') || l.startsWith('http://') ? `<a href="${esc(l)}">${esc(l)}</a>` : esc(l)))
    .join('<br>')}</div>`;
  return { subject, text, html };
}

/** 送れなくても申込み自体は成功させる。失敗はログにだけ残す（メールアドレスは出さない）。 */
export async function sendMail(env, to, kind, event, reg, link) {
  if (!mailReady(env)) return 'not-configured';
  try {
    await env.EMAIL.send({ to, ...sender(env), ...buildMail(kind, event, reg, link) });
    return 'sent';
  } catch (e) {
    console.error('mail failed', { kind, registration: reg.id, error: String(e?.message || e).slice(0, 200) });
    return 'failed';
  }
}
