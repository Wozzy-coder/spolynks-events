// カード払い（Stripe Checkout）のテスト。Stripe の API は偽物（outboundService）で受ける
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHmac } from 'node:crypto';
import { Miniflare } from 'miniflare';

const root = fileURLToPath(new URL('..', import.meta.url));
const BASE = 'https://events.test';
const WHSEC = 'whsec_test_secret';
let mf, DB, cookie;

/* ---------- 偽の Stripe ---------- */
const stripe = { sessions: new Map(), created: [], refunds: [], expired: [], n: 0 };
async function fakeStripe(request) {
  const url = new URL(request.url);
  if (url.hostname !== 'api.stripe.com') return new Response('blocked', { status: 599 });
  assert.equal(request.headers.get('Authorization'), 'Bearer sk_test_dummy');
  const params = request.method === 'POST' ? new URLSearchParams(await request.text()) : new URLSearchParams();
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
  let m;
  if (url.pathname === '/v1/checkout/sessions' && request.method === 'POST') {
    const id = `cs_test_${++stripe.n}`;
    const s = {
      id,
      url: `https://checkout.stripe.com/c/pay/${id}`,
      expires_at: Number(params.get('expires_at')),
      payment_status: 'unpaid',
      amount_total: Number(params.get('line_items[0][price_data][unit_amount]')),
      payment_intent: null,
      client_reference_id: params.get('client_reference_id'),
      metadata: { registration_id: params.get('metadata[registration_id]'), event_id: params.get('metadata[event_id]') },
    };
    stripe.sessions.set(id, s);
    stripe.created.push(Object.fromEntries(params));
    return json(s);
  }
  if ((m = url.pathname.match(/^\/v1\/checkout\/sessions\/([^/]+)\/expire$/))) {
    const s = stripe.sessions.get(m[1]);
    if (!s || s.payment_status === 'paid') return json({ error: { code: 'checkout_session_complete' } }, 400);
    stripe.expired.push(m[1]);
    return json({ ...s, status: 'expired' });
  }
  if ((m = url.pathname.match(/^\/v1\/checkout\/sessions\/([^/]+)$/))) {
    const s = stripe.sessions.get(m[1]);
    return s ? json(s) : json({ error: { code: 'resource_missing' } }, 404);
  }
  if ((m = url.pathname.match(/^\/v1\/payment_intents\/([^/]+)$/))) {
    const s = [...stripe.sessions.values()].find((x) => x.payment_intent === m[1]);
    if (!s) return json({ error: { code: 'resource_missing' } }, 404);
    assert.equal(url.searchParams.get('expand[]'), 'latest_charge.balance_transaction');
    return json({ id: m[1], latest_charge: { balance_transaction: { fee: Math.round(s.amount_total * 0.036) } } });
  }
  if (url.pathname === '/v1/refunds' && request.method === 'POST') {
    stripe.refunds.push({ ...Object.fromEntries(params), key: request.headers.get('Idempotency-Key') });
    return json({ id: `re_${stripe.refunds.length}`, status: 'succeeded' });
  }
  return json({ error: { code: 'not_mocked' } }, 404);
}
/** 偽の Stripe で「支払いが済んだ」ことにする */
function payOnStripe(sessionId, amount) {
  const s = stripe.sessions.get(sessionId);
  Object.assign(s, { payment_status: 'paid', status: 'complete', amount_total: amount ?? s.amount_total, payment_intent: `pi_${sessionId}` });
  return s;
}

before(async () => {
  mf = new Miniflare({
    modules: true,
    scriptPath: `${root}src/worker.js`,
    modulesRoot: root,
    modulesRules: [
      { type: 'ESModule', include: ['**/*.js'] },
      { type: 'Text', include: ['**/*.svg'] },
      { type: 'Data', include: ['**/*.png'] },
    ],
    compatibilityDate: '2026-05-15',
    d1Databases: ['DB'],
    bindings: { ADMIN_PASSWORD: 'secret-pass', STRIPE_SECRET_KEY: 'sk_test_dummy', STRIPE_WEBHOOK_SECRET: WHSEC, PUBLIC_ORIGIN: BASE },
    outboundService: fakeStripe,
  });
  DB = await mf.getD1Database('DB');
  for (const name of readdirSync(`${root}migrations`).filter((n) => n.endsWith('.sql')).sort()) {
    const sql = readFileSync(`${root}migrations/${name}`, 'utf8').replace(/--[^\n]*/g, '');
    for (const stmt of sql.split(';').map((s) => s.trim()).filter(Boolean)) await DB.prepare(stmt).run();
  }
  const r = await post('/admin/login', { password: 'secret-pass' });
  cookie = r.headers.get('Set-Cookie').split(';')[0];
});
after(() => mf?.dispose());

const req = (path, init = {}) => mf.dispatchFetch(BASE + path, { redirect: 'manual', ...init });
const post = (path, obj, headers = {}) =>
  req(path, { method: 'POST', body: new URLSearchParams(obj), headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers } });
const adminPost = (path, obj) => post(path, obj, { Cookie: cookie });
const regByEmail = (email) => DB.prepare('SELECT * FROM registrations WHERE email = ?').bind(email).first();
const apply = (eventId, name, email) => post(`/e/${eventId}/apply`, { name, email, phone: '090-1234-5678', note: '', website: '' });

function signed(body, t = Math.floor(Date.now() / 1000)) {
  const sig = createHmac('sha256', WHSEC).update(`${t}.${body}`).digest('hex');
  return { 'Stripe-Signature': `t=${t},v1=${sig}`, 'Content-Type': 'application/json' };
}
const webhook = (obj, headers) => {
  const body = JSON.stringify(obj);
  return req('/stripe/webhook', { method: 'POST', body, headers: headers || signed(body) });
};

/** 日本時間で今から days 日後の日付 */
function jstDate(days) {
  return new Date(Date.now() + 9 * 3600e3 + days * 86400e3).toISOString().slice(0, 10);
}
async function createEvent(extra = {}) {
  const r = await adminPost('/admin/events', {
    title: '有料プレー会', date: '2099-01-17', start_time: '13:00', end_time: '15:00', location: 'テストコート',
    capacity: '1', fee_yen: '3000', status: 'open', waitlist_present: '1', waitlist: '1', ...extra,
  });
  assert.equal(r.status, 303, await r.text());
  return r.headers.get('Location').match(/\/admin\/events\/([a-z0-9]+)/)[1];
}

let paidEvent;

test('有料イベント：申し込むと席を取って Stripe の支払い画面へ。満員ならキャンセル待ち（支払いなし）', async () => {
  paidEvent = await createEvent();
  const page = await (await req(`/e/${paidEvent}`)).text();
  assert.match(page, /カードでお支払いいただきます/);
  assert.match(page, /キャンセル規定/);
  assert.match(page, /1月14日\(水\) 23:59 まで（開催日の3日前）：全額返金/);
  assert.match(page, /1月16日\(金\) 23:59 まで（開催日の前日）：50%返金/);
  assert.match(page, /開催日の当日（1月17日\(土\)）・連絡なしの欠席：返金なし/);
  assert.match(await (await req(`/e/${paidEvent}/apply`)).text(), /お支払いへ進む/);

  const a = await apply(paidEvent, '支払 一郎', 'pay1@example.com');
  assert.equal(a.status, 303);
  assert.match(a.headers.get('Location'), /^https:\/\/checkout\.stripe\.com\/c\/pay\/cs_test_/);
  const ra = await regByEmail('pay1@example.com');
  assert.equal(ra.status, 'confirmed');
  assert.equal(ra.pay_state, 'unpaid');
  assert.equal(ra.amount_yen, 3000);
  assert.ok(ra.hold_until > new Date(Date.now() + 30 * 60e3).toISOString(), '支払い画面が閉じるまで席を取っておく');
  const params = stripe.created.at(-1);
  assert.equal(params['line_items[0][price_data][unit_amount]'], '3000');
  assert.equal(params['line_items[0][price_data][currency]'], 'jpy');
  assert.equal(params.allow_promotion_codes, 'true');
  assert.equal(params['payment_method_types[0]'], undefined, '今の Stripe では使えない');
  assert.equal(params.customer_email, 'pay1@example.com');
  assert.match(params.success_url, new RegExp(`/r/${ra.manage_token}\\?paid=1&session_id=\\{CHECKOUT_SESSION_ID\\}$`));
  assert.ok(Number(params.expires_at) - Date.now() / 1000 >= 30 * 60, 'Stripe の支払い画面は30分以上開いておく');

  // 申込み内容のページ：支払い待ちと「お支払いへ進む」
  const rp = await (await req(`/r/${ra.manage_token}`)).text();
  assert.match(rp, /お支払い待ち/);
  assert.match(rp, new RegExp(`action="/r/${ra.manage_token}/pay"`));

  const b = await apply(paidEvent, '待機 二郎', 'pay2@example.com');
  assert.equal(b.status, 303);
  assert.match(b.headers.get('Location'), /^\/r\//);
  const rb = await regByEmail('pay2@example.com');
  assert.deepEqual([rb.status, rb.pay_state, rb.hold_until], ['waitlisted', 'unpaid', null]);
});

test('Webhook：署名がないものは受けない。支払いが済んだら参加確定', async () => {
  const ra = await regByEmail('pay1@example.com');
  const s = payOnStripe(ra.stripe_session_id);
  const ev = { type: 'checkout.session.completed', data: { object: s } };
  assert.equal((await webhook(ev, { 'Content-Type': 'application/json' })).status, 400);
  const body = JSON.stringify(ev);
  assert.equal((await req('/stripe/webhook', { method: 'POST', body, headers: signed(body, Math.floor(Date.now() / 1000) - 600) })).status, 400, '古い署名');
  assert.equal((await DB.prepare('SELECT pay_state FROM registrations WHERE id = ?').bind(ra.id).first()).pay_state, 'unpaid');

  assert.equal((await webhook(ev)).status, 200);
  assert.equal((await webhook(ev)).status, 200, '同じ知らせが2回来ても大丈夫');
  const after = await regByEmail('pay1@example.com');
  assert.deepEqual([after.status, after.pay_state, after.amount_yen, after.stripe_payment_intent, after.hold_until], ['confirmed', 'paid', 3000, `pi_${s.id}`, null]);
  const rp = await (await req(`/r/${ra.manage_token}`)).text();
  assert.match(rp, /参加確定/);
  assert.match(rp, /3,000円<br><span class="muted">お支払い済み<\/span>/);
  assert.doesNotMatch(rp, /\/pay"/);
  // 主催者画面と CSV
  assert.match(await (await req(`/admin/events/${paidEvent}`, { headers: { Cookie: cookie } })).text(), /支払い済 3,000円/);
  assert.match(await (await req(`/admin/events/${paidEvent}/registrations.csv`, { headers: { Cookie: cookie } })).text(), /支払い済み,3000/);
});

test('参加者のキャンセル（3日前まで）：手数料を引いて全額返金し、キャンセル待ちを支払い待ちで繰り上げる', async () => {
  const ra = await regByEmail('pay1@example.com');
  const conf = await (await req(`/r/${ra.manage_token}/cancel`)).text();
  assert.match(conf, /2,892円<\/b><br><span class="muted">お支払い 3,000円 から決済手数料 108円 を引いた額の100%/);
  const c = await post(`/r/${ra.manage_token}/cancel`, {});
  assert.equal(c.status, 303);
  const rf = stripe.refunds.at(-1);
  assert.deepEqual([rf.payment_intent, rf.amount, rf.key], [ra.stripe_payment_intent, '2892', `refund-${ra.id}-2892`]);
  const after = await regByEmail('pay1@example.com');
  assert.deepEqual([after.status, after.pay_state, after.refund_yen, after.fee_yen], ['cancelled', 'refunded', 2892, 108]);

  const rb = await regByEmail('pay2@example.com');
  assert.deepEqual([rb.status, rb.pay_state], ['confirmed', 'unpaid']);
  const hours = (Date.parse(rb.hold_until) - Date.now()) / 3600e3;
  assert.ok(hours > 11.9 && hours <= 12, `繰り上がった人は12時間以内に支払う（${hours}）`);
  assert.match(await (await req(`/r/${rb.manage_token}`)).text(), /までにお支払いください/);
});

test('支払い期限を過ぎたら取り消して次の人へ。支払い画面から戻ったときも支払いを記録する', async () => {
  const c = await apply(paidEvent, '三番 三郎', 'pay3@example.com');
  assert.match(c.headers.get('Location'), /^\/r\//); // 満員なのでキャンセル待ち
  const rb = await regByEmail('pay2@example.com');
  await DB.prepare(`UPDATE registrations SET hold_until = '2000-01-01T00:00:00.000Z' WHERE id = ?`).bind(rb.id).run();
  await req(`/e/${paidEvent}`); // 開いたときに期限切れを片づける
  const b2 = await regByEmail('pay2@example.com');
  assert.deepEqual([b2.status, b2.cancelled_by], ['cancelled', 'system']);
  const rc = await regByEmail('pay3@example.com');
  assert.deepEqual([rc.status, rc.pay_state], ['confirmed', 'unpaid']);

  // 「お支払いへ進む」→ Stripe → 戻ってくる（Webhook より先）
  const go = await post(`/r/${rc.manage_token}/pay`, {});
  assert.equal(go.status, 303);
  assert.match(go.headers.get('Location'), /^https:\/\/checkout\.stripe\.com\//);
  const sid = (await regByEmail('pay3@example.com')).stripe_session_id;
  // もう一度押したら前の画面は閉じる（二重に払われないように）
  const again = await post(`/r/${rc.manage_token}/pay`, {});
  assert.ok(stripe.expired.includes(sid));
  const sid2 = (await regByEmail('pay3@example.com')).stripe_session_id;
  assert.notEqual(sid2, sid);
  assert.match(again.headers.get('Location'), new RegExp(sid2));
  payOnStripe(sid2, 2500); // クーポンで 2,500円
  const back = await req(`/r/${rc.manage_token}?paid=1&session_id=${sid2}`);
  assert.match(await back.text(), /お支払いが完了しました。参加が確定しました。/);
  const paid = await regByEmail('pay3@example.com');
  assert.deepEqual([paid.pay_state, paid.amount_yen], ['paid', 2500]);
});

test('主催者が取り消したら全額返金。イベントを中止したら支払い済みの人に全額返金', async () => {
  const rc = await regByEmail('pay3@example.com');
  const n = stripe.refunds.length;
  const r = await adminPost(`/admin/registrations/${rc.id}/cancel`, {});
  assert.equal(r.status, 303);
  assert.equal(stripe.refunds.length, n + 1);
  assert.equal(stripe.refunds.at(-1).amount, '2500');
  assert.deepEqual(Object.values({ ...(await DB.prepare('SELECT pay_state, refund_yen FROM registrations WHERE id = ?').bind(rc.id).first()) }), ['refunded', 2500]);

  // 中止
  const ev2 = await createEvent({ title: '中止テスト', capacity: '5' });
  await apply(ev2, '中止 四郎', 'pay4@example.com');
  const r4 = await regByEmail('pay4@example.com');
  await webhook({ type: 'checkout.session.completed', data: { object: payOnStripe(r4.stripe_session_id) } });
  const f = await req(`/admin/events/${ev2}/edit`, { headers: { Cookie: cookie } });
  assert.equal(f.status, 200);
  const save = await adminPost(`/admin/events/${ev2}`, {
    title: '中止テスト', date: '2099-01-17', start_time: '13:00', end_time: '15:00', location: 'テストコート',
    capacity: '5', fee_yen: '3000', status: 'cancelled', waitlist_present: '1', waitlist: '1',
  });
  assert.equal(save.status, 303);
  // 返金は waitUntil の中で動くので、少し待つ
  for (let i = 0; i < 20 && (await regByEmail('pay4@example.com')).pay_state !== 'refunded'; i++) await new Promise((ok) => setTimeout(ok, 50));
  const after = await regByEmail('pay4@example.com');
  assert.deepEqual([after.pay_state, after.refund_yen], ['refunded', 3000]);
});

test('前日までのキャンセルは手数料を引いた額の50%を返金', async () => {
  const soon = await createEvent({ title: '直前テスト', date: jstDate(1), start_time: '23:30', end_time: '23:50', capacity: '5' });
  await apply(soon, '直前 五郎', 'pay5@example.com');
  const r5 = await regByEmail('pay5@example.com');
  await webhook({ type: 'checkout.session.completed', data: { object: payOnStripe(r5.stripe_session_id) } });
  const conf = await (await req(`/r/${r5.manage_token}/cancel`)).text();
  assert.match(conf, /1,446円<\/b><br><span class="muted">お支払い 3,000円 から決済手数料 108円 を引いた額の50%/);
  await post(`/r/${r5.manage_token}/cancel`, {});
  assert.equal(stripe.refunds.at(-1).amount, '1446');
  const after = await regByEmail('pay5@example.com');
  assert.deepEqual([after.status, after.pay_state, after.refund_yen], ['cancelled', 'refunded', 1446]);
});

test('支払い前のキャンセルは料金なし。無料イベントは支払いなし', async () => {
  const ev = await createEvent({ title: '支払い前キャンセル', capacity: '5' });
  await apply(ev, '前 六郎', 'pay6@example.com');
  const r6 = await regByEmail('pay6@example.com');
  assert.match(await (await req(`/r/${r6.manage_token}/cancel`)).text(), /お支払い前のため、かかりません/);
  const n = stripe.refunds.length;
  await post(`/r/${r6.manage_token}/cancel`, {});
  assert.equal(stripe.refunds.length, n);
  assert.ok(stripe.expired.includes(r6.stripe_session_id), '開いていた支払い画面を閉じる');
  assert.equal((await regByEmail('pay6@example.com')).status, 'cancelled');

  const free = await createEvent({ title: '無料', fee_yen: '0', capacity: '5' });
  const fr = await apply(free, '無料 七郎', 'pay7@example.com');
  assert.match(fr.headers.get('Location'), /^\/r\//);
  const r7 = await regByEmail('pay7@example.com');
  assert.deepEqual([r7.status, r7.pay_state], ['confirmed', null]);
});

test('支払い画面で払った直後に取り消したら、払ったことにしてから返金額を見せ直す', async () => {
  const ev = await createEvent({ title: '同時テスト', capacity: '5' });
  await apply(ev, '同時 八郎', 'pay8@example.com');
  const r8 = await regByEmail('pay8@example.com');
  payOnStripe(r8.stripe_session_id); // Webhook はまだ届いていない
  const c = await post(`/r/${r8.manage_token}/cancel`, {});
  assert.equal(c.headers.get('Location'), `/r/${r8.manage_token}/cancel`);
  const now = await regByEmail('pay8@example.com');
  assert.deepEqual([now.status, now.pay_state], ['confirmed', 'paid']);
  assert.match(await (await req(`/r/${r8.manage_token}/cancel`)).text(), /2,892円<\/b>/);
  await post(`/r/${r8.manage_token}/cancel`, {});
  const done = await regByEmail('pay8@example.com');
  assert.deepEqual([done.status, done.pay_state, done.refund_yen], ['cancelled', 'refunded', 2892]);
});

test('キャンセル規定の境目（日本時間）', async () => {
  const { refundRate, refundAmount } = await import('../src/stripe.js');
  const e = { starts_at: '2027-01-03T10:00' };
  assert.equal(refundRate(e, '2026-12-31T23:59'), 100);
  assert.equal(refundRate(e, '2027-01-01T00:00'), 50);
  assert.equal(refundRate(e, '2027-01-02T23:59'), 50);
  assert.equal(refundRate(e, '2027-01-03T00:00'), 0);
  assert.equal(refundRate(e, '2027-01-03T09:59'), 0);
  assert.equal(refundAmount(3000, 108, 100), 2892);
  assert.equal(refundAmount(3000, 108, 50), 1446);
  assert.equal(refundAmount(3000, 108, 0), 0);
  assert.equal(refundAmount(0, 0, 100), 0);
});
