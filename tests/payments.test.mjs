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
const stripe = { sessions: new Map(), intents: new Map(), created: [], refunds: [], expired: [], captured: [], released: [], n: 0 };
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
    if (!s || s.payment_status === 'paid' || s.status === 'complete') return json({ error: { code: 'checkout_session_complete' } }, 400);
    stripe.expired.push(m[1]);
    return json({ ...s, status: 'expired' });
  }
  if ((m = url.pathname.match(/^\/v1\/checkout\/sessions\/([^/]+)$/))) {
    const s = stripe.sessions.get(m[1]);
    return s ? json(s) : json({ error: { code: 'resource_missing' } }, 404);
  }
  if ((m = url.pathname.match(/^\/v1\/payment_intents\/([^/]+)\/(capture|cancel)$/)) && request.method === 'POST') {
    const pi = stripe.intents.get(m[1]);
    if (!pi || pi.status !== 'requires_capture') return json({ error: { code: 'payment_intent_unexpected_state' } }, 400);
    pi.status = m[2] === 'capture' ? 'succeeded' : 'canceled';
    (m[2] === 'capture' ? stripe.captured : stripe.released).push(m[1]);
    return json({ id: m[1], status: pi.status });
  }
  if ((m = url.pathname.match(/^\/v1\/payment_intents\/([^/]+)$/))) {
    const s = [...stripe.sessions.values()].find((x) => x.payment_intent === m[1]);
    if (!s) return json({ error: { code: 'resource_missing' } }, 404);
    const pi = stripe.intents.get(m[1]) || { status: 'succeeded' };
    const expand = url.searchParams.get('expand[]');
    if (expand === 'latest_charge')
      return json({ id: m[1], status: pi.status, amount: s.amount_total, latest_charge: { payment_method_details: { card: { capture_before: pi.capture_before } } } });
    assert.equal(expand, 'latest_charge.balance_transaction');
    return json({ id: m[1], status: pi.status, latest_charge: { balance_transaction: { fee: Math.round(s.amount_total * 0.036) } } });
  }
  if (url.pathname === '/v1/refunds' && request.method === 'POST') {
    stripe.refunds.push({ ...Object.fromEntries(params), key: request.headers.get('Idempotency-Key') });
    return json({ id: `re_${stripe.refunds.length}`, status: 'succeeded' });
  }
  return json({ error: { code: 'not_mocked' } }, 404);
}
/** 偽の Stripe で「カードを仮押さえした」ことにする（承認制。payment_status は unpaid のまま） */
function authorizeOnStripe(sessionId, captureBefore = Math.floor(Date.now() / 1000) + 7 * 86400) {
  const s = stripe.sessions.get(sessionId);
  Object.assign(s, { status: 'complete', payment_status: 'unpaid', payment_intent: `pi_${sessionId}` });
  stripe.intents.set(s.payment_intent, { status: 'requires_capture', capture_before: captureBefore });
  return s;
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
    bindings: { ADMIN_PASSWORD: 'secret-pass', HOST_EVENTS_ENABLED: 'true', STRIPE_SECRET_KEY: 'sk_test_dummy', STRIPE_WEBHOOK_SECRET: WHSEC, PUBLIC_ORIGIN: BASE },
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

/* ---------- 承認制 ---------- */

const regs = (eventId) => DB.prepare('SELECT * FROM registrations WHERE event_id = ? ORDER BY seq').bind(eventId).all().then((r) => r.results);

test('作成画面：承認制のスイッチは定員の下（主催者・参加者の両方）', async () => {
  for (const html of [
    await (await req('/admin/events/new', { headers: { Cookie: cookie } })).text(),
    await (await req('/new')).text(),
  ]) {
    assert.match(html, /<span class="k">定員<\/span>[^\n]*\n<label class="opt">[^\n]*<span class="k">承認制<small>[^<]*<\/small><\/span><span class="sw"><input type="checkbox" name="approval" value="1"><span><\/span><\/span><\/label>/);
  }
});

test('承認制（無料）：申し込むと承認待ち。承認で参加確定、見送ると取り消し', async () => {
  const ev = await createEvent({ fee_yen: '0', capacity: '3', approval: '1' });
  assert.equal((await DB.prepare('SELECT approval_required FROM events WHERE id = ?').bind(ev).first()).approval_required, 1);
  assert.match(await (await req(`/e/${ev}`)).text(), /<dt>参加方法<\/dt><dd>承認制/);
  assert.match(await (await req(`/e/${ev}/apply`)).text(), /このイベントは承認制です/);
  assert.equal((await apply(ev, '承認 一郎', 'ap1@example.com')).status, 303);
  assert.equal((await apply(ev, '承認 二郎', 'ap2@example.com')).status, 303);
  const [a, b] = await regs(ev);
  assert.deepEqual([a.status, a.approval, a.pay_state], ['confirmed', 'pending', null]);
  assert.match(await (await req(`/r/${a.manage_token}?done=apply`)).text(), /お申込みを受け付けました。主催者が承認すると参加確定です[\s\S]*<span class="badge warn">承認待ち<\/span>/);
  assert.match(await (await req(`/e/${ev}`)).text(), /参加確定 0名・承認待ち 2名/);

  const adm = await (await req(`/admin/events/${ev}`, { headers: { Cookie: cookie } })).text();
  assert.match(adm, /承認待ち 2名/);
  assert.match(adm, new RegExp(`action="/admin/registrations/${a.id}/approve"`));
  assert.match(adm, new RegExp(`action="/admin/registrations/${a.id}/decline"`));
  assert.doesNotMatch(adm, new RegExp(`/admin/registrations/${a.id}/cancel`));

  const ok = await adminPost(`/admin/registrations/${a.id}/approve`, {});
  assert.equal(ok.headers.get('Location'), `/admin/events/${ev}?flash=approved`);
  assert.equal((await regByEmail('ap1@example.com')).approval, 'approved');
  assert.match(await (await req(`/r/${a.manage_token}`)).text(), /<span class="badge ok">参加確定<\/span>/);

  const no = await adminPost(`/admin/registrations/${b.id}/decline`, {});
  assert.equal(no.headers.get('Location'), `/admin/events/${ev}?flash=declined`);
  const b2 = await regByEmail('ap2@example.com');
  assert.deepEqual([b2.status, b2.approval, b2.cancelled_by], ['cancelled', 'declined', 'organizer']);
  assert.match(await (await req(`/r/${b.manage_token}`)).text(), /今回はご参加いただけないことになりました[\s\S]*<span class="badge ng">見送り<\/span>/);
  // 承認していない人を外から承認できない（ログインなし）
  assert.equal((await post(`/admin/registrations/${b.id}/approve`, {})).status, 303);
  assert.equal((await regByEmail('ap2@example.com')).approval, 'declined');
});

test('承認制（有料）：カードを仮押さえして承認待ち。承認したときに引き落とす', async () => {
  const ev = await createEvent({ approval: '1' }); // 3,000円・定員1
  assert.match(await (await req(`/e/${ev}/apply`)).text(), /カード情報の入力へ進む/);
  const a = await apply(ev, '仮押 一郎', 'hold1@example.com');
  assert.match(a.headers.get('Location'), /^https:\/\/checkout\.stripe\.com\//);
  assert.equal(stripe.created.at(-1)['payment_intent_data[capture_method]'], 'manual');
  let ra = await regByEmail('hold1@example.com');
  // カード入力の前は承認できない（見送るだけ）
  let adm = await (await req(`/admin/events/${ev}`, { headers: { Cookie: cookie } })).text();
  assert.match(adm, /カード入力待ち/);
  assert.doesNotMatch(adm, new RegExp(`/admin/registrations/${ra.id}/approve`));
  assert.match(await (await adminPost(`/admin/registrations/${ra.id}/approve`, {})).text(), /カード情報の入力を待っています/);

  const capBefore = Math.floor(Date.now() / 1000) + 7 * 86400;
  const s = authorizeOnStripe(ra.stripe_session_id, capBefore);
  assert.equal((await webhook({ type: 'checkout.session.completed', data: { object: s } })).status, 200);
  ra = await regByEmail('hold1@example.com');
  assert.deepEqual([ra.status, ra.pay_state, ra.approval, ra.hold_until, ra.stripe_payment_intent], ['confirmed', 'unpaid', 'pending', null, s.payment_intent]);
  assert.equal(Date.parse(ra.authorized_until), (capBefore - 3 * 3600) * 1000, '仮押さえの期限の3時間前まで承認を待つ');
  assert.equal((await webhook({ type: 'checkout.session.completed', data: { object: s } })).status, 200, '2回来ても大丈夫');
  const rp = await (await req(`/r/${ra.manage_token}?paid=1&session_id=${s.id}`)).text();
  assert.match(rp, /カードの仮押さえが済み、お申込みを受け付けました/);
  assert.match(rp, /<span class="badge warn">承認待ち<\/span>/);
  assert.doesNotMatch(rp, /\/pay"/);
  adm = await (await req(`/admin/events/${ev}`, { headers: { Cookie: cookie } })).text();
  assert.match(adm, /仮押さえ 3,000円/);
  assert.match(adm, new RegExp(`/admin/registrations/${ra.id}/approve`));
  assert.match(await (await req(`/admin/events/${ev}/registrations.csv`, { headers: { Cookie: cookie } })).text(), /承認待ち,仮押さえ中/);

  // 満員：次の人はキャンセル待ち（支払いなし）
  assert.match((await apply(ev, '仮押 二郎', 'hold2@example.com')).headers.get('Location'), /^\/r\//);

  const ok = await adminPost(`/admin/registrations/${ra.id}/approve`, {});
  assert.equal(ok.status, 303);
  assert.deepEqual(stripe.captured, [s.payment_intent]);
  const done = await regByEmail('hold1@example.com');
  assert.deepEqual([done.status, done.pay_state, done.approval, done.authorized_until, done.amount_yen], ['confirmed', 'paid', 'approved', null, 3000]);
  assert.match(await (await req(`/r/${ra.manage_token}`)).text(), /<span class="badge ok">参加確定<\/span>[\s\S]*お支払い済み/);
  assert.equal((await DB.prepare('SELECT fee_yen FROM registrations WHERE id = ?').bind(ra.id).first()).fee_yen, 108);
});

test('承認制（有料）：見送り・本人の取り消し・承認の期限切れでは仮押さえを外す（請求なし）', async () => {
  const ev = await createEvent({ approval: '1', capacity: '3' });
  const held = async (name, email) => {
    await apply(ev, name, email);
    const r = await regByEmail(email);
    await webhook({ type: 'checkout.session.completed', data: { object: authorizeOnStripe(r.stripe_session_id) } });
    return regByEmail(email);
  };
  const refundsBefore = stripe.refunds.length;
  // 見送る
  const a = await held('見送 一郎', 'dec1@example.com');
  await adminPost(`/admin/registrations/${a.id}/decline`, {});
  assert.ok(stripe.released.includes(a.stripe_payment_intent));
  assert.deepEqual(Object.values(await DB.prepare('SELECT status, approval, authorized_until FROM registrations WHERE id = ?').bind(a.id).first()), ['cancelled', 'declined', null]);
  // 本人が取り消す
  const b = await held('取消 二郎', 'dec2@example.com');
  assert.match(await (await req(`/r/${b.manage_token}/cancel`)).text(), /カードの仮押さえを取り消します。請求はありません/);
  assert.equal((await post(`/r/${b.manage_token}/cancel`, {})).status, 303);
  assert.ok(stripe.released.includes(b.stripe_payment_intent));
  assert.deepEqual(Object.values(await DB.prepare('SELECT status, cancelled_by FROM registrations WHERE id = ?').bind(b.id).first()), ['cancelled', 'participant']);
  // 承認の期限切れ
  const c = await held('期限 三郎', 'dec3@example.com');
  await DB.prepare(`UPDATE registrations SET authorized_until = '2000-01-01T00:00:00.000Z' WHERE id = ?`).bind(c.id).run();
  await req(`/e/${ev}`);
  assert.ok(stripe.released.includes(c.stripe_payment_intent));
  assert.deepEqual(Object.values(await DB.prepare('SELECT status, approval, cancelled_by FROM registrations WHERE id = ?').bind(c.id).first()), ['cancelled', 'declined', 'system']);
  assert.match(await (await req(`/admin/events/${ev}`, { headers: { Cookie: cookie } })).text(), /承認期限切れ/);
  assert.equal(stripe.refunds.length, refundsBefore, '返金ではなく仮押さえを外すだけ');
  assert.equal(stripe.captured.filter((p) => [a, b, c].some((r) => r.stripe_payment_intent === p)).length, 0);
});

test('承認制の期限は、仮押さえの期限か開始時刻の早いほう', async () => {
  const { approvalDeadline } = await import('../src/stripe.js');
  const now = Date.parse('2027-01-01T00:00:00Z');
  const e = { starts_at: '2027-01-03T10:00' }; // 日本時間 → 2027-01-03T01:00Z
  assert.equal(approvalDeadline(e, now / 1000 + 7 * 86400, now), '2027-01-03T01:00:00.000Z');
  assert.equal(approvalDeadline({ starts_at: '2027-02-01T10:00' }, now / 1000 + 7 * 86400, now), '2027-01-07T21:00:00.000Z');
  assert.equal(approvalDeadline({ starts_at: '2027-02-01T10:00' }, null, now), '2027-01-07T00:00:00.000Z', 'わからなければ6日');
});

test('参加者が作るイベントでも承認制を選べる（管理用リンクから承認）', async () => {
  const r = await post('/new', {
    title: '仲間うちの会', date: '2099-02-01', start_time: '10:00', end_time: '12:00', location: 'どこかのコート',
    capacity: '4', status: 'open', waitlist_present: '1', waitlist: '1', approval: '1', host_name: '幹事', host_email: 'host-ap@example.com', website: '',
  });
  assert.equal(r.status, 303);
  const token = r.headers.get('Location').match(/^\/m\/([a-z0-9]+)/)[1];
  const ev = (await DB.prepare('SELECT id, approval_required FROM events WHERE host_token = ?').bind(token).first());
  assert.equal(ev.approval_required, 1);
  await apply(ev.id, '参加 花子', 'host-ap1@example.com');
  const reg = await regByEmail('host-ap1@example.com');
  assert.equal(reg.approval, 'pending');
  const mg = await (await req(`/m/${token}`)).text();
  assert.match(mg, new RegExp(`action="/m/${token}/registrations/${reg.id}/approve"`));
  assert.equal((await post(`/m/${token}/registrations/${reg.id}/approve`, {})).headers.get('Location'), `/m/${token}?flash=approved`);
  assert.equal((await regByEmail('host-ap1@example.com')).approval, 'approved');
  assert.match(await (await req(`/m/${token}/edit`)).text(), /name="approval" value="1" checked/);
});

test('承認制のメール：主催者への知らせと、見送り・期限切れの文面', async () => {
  const { buildMail } = await import('../src/mail.js');
  const e = { id: 'x', title: '会', starts_at: '2099-01-17T13:00', ends_at: null, venue_name: 'コート', fee_yen: 3000, approval_required: 1 };
  const applicant = { name: '申込 太郎', note: 'よろしく', status: 'confirmed', authorized_until: '2099-01-10T00:00:00.000Z' };
  const m = buildMail('approval_request', e, { id: 'r', name: '主催者', applicant }, 'https://x/admin/events/x');
  assert.match(m.subject, /承認待ちの申込みがあります：会/);
  assert.match(m.text, /申込者：申込 太郎/);
  assert.match(m.text, /1月10日\(土\) 09:00 までに承認しないと、自動で見送り/);
  assert.match(m.html, /イベントを管理する/);
  assert.doesNotMatch(m.html, /キャンセルする/);
  const d = buildMail('declined', e, { name: 'A', pay_state: 'unpaid', amount_yen: 3000, released: true, cancelled_by: 'system' }, '');
  assert.match(d.text, /期限までに主催者の承認が得られなかった/);
  assert.match(d.text, /カードの仮押さえは取り消しました。請求はありません。/);
  const p = buildMail('awaiting', e, { name: 'A', pay_state: 'unpaid', amount_yen: 3000, approval: 'pending' }, 'https://x/r/t');
  assert.match(p.subject, /カード情報の入力をお待ちしています/);
  assert.match(p.html, />カード情報の入力へ進む</);
});

test('現地払い：Stripe を使わず申し込んだら参加確定。画面・メールに「当日、会場でお支払いください」', async () => {
  const before = stripe.created.length;
  const id = await createEvent({ title: '現地払いの試打会', fee_yen: '500', capacity: '2', payment_method: 'onsite' });
  assert.equal((await DB.prepare('SELECT payment_method FROM events WHERE id = ?').bind(id).first()).payment_method, 'onsite');
  // 編集画面で「現地払い」が選ばれている
  assert.match(await (await req(`/admin/events/${id}/edit`, { headers: { Cookie: cookie } })).text(), /<option value="onsite" selected>現地払い<\/option>/);

  const page = await (await req(`/e/${id}`)).text();
  assert.match(page, /500円<br><span class="muted">当日、会場でお支払いください<\/span>/);
  assert.doesNotMatch(page, /キャンセル規定/);
  assert.doesNotMatch(page, /準備中/);
  const ap = await (await req(`/e/${id}/apply`)).text();
  assert.match(ap, /参加費（500円）は、当日、会場でお支払いください/);
  assert.match(ap, />この内容で申し込む</);
  assert.doesNotMatch(ap, /お支払いへ進む/);

  const a = await apply(id, '現地 一郎', 'onsite1@example.com');
  assert.equal(a.status, 303);
  assert.match(a.headers.get('Location'), /^\/r\//, 'Stripe の支払い画面には行かない');
  assert.equal(stripe.created.length, before, 'Checkout Session を作らない');
  const r = await regByEmail('onsite1@example.com');
  assert.deepEqual([r.status, r.pay_state, r.hold_until, r.approval], ['confirmed', null, null, null]);
  const rp = await (await req(`/r/${r.manage_token}`)).text();
  assert.match(rp, /参加確定/);
  assert.match(rp, /500円<br><span class="muted">当日、会場でお支払いください<\/span>/);
  assert.doesNotMatch(rp, /キャンセル規定/);
  assert.doesNotMatch(rp, /\/pay"/);
  assert.match(await (await req(`/r/${r.manage_token}/cancel`)).text(), /現地払いのため、キャンセル料はかかりません/);

  // 主催者画面と CSV
  const admin = await (await req(`/admin/events/${id}`, { headers: { Cookie: cookie } })).text();
  assert.match(admin, /現地払い（当日、会場で受け取り）/);
  assert.match(await (await req(`/admin/events/${id}/registrations.csv`, { headers: { Cookie: cookie } })).text(), /onsite1@example\.com.*,現地払い,,/);

  // 申込みがあるあいだは、支払い方法を変えられない
  const ch = await adminPost(`/admin/events/${id}`, {
    title: '現地払いの試打会', date: '2099-01-17', start_time: '13:00', end_time: '15:00', location: 'テストコート',
    capacity: '2', fee_yen: '500', status: 'open', waitlist_present: '1', waitlist: '1', payment_method: 'card',
  });
  assert.equal(ch.status, 400);
  assert.match(await ch.text(), /支払い方法は変えられません/);
  assert.equal((await DB.prepare('SELECT payment_method FROM events WHERE id = ?').bind(id).first()).payment_method, 'onsite');

  // 本人が取り消しても返金の手続きはない
  assert.equal((await post(`/r/${r.manage_token}/cancel`, {})).status, 303);
  assert.equal((await regByEmail('onsite1@example.com')).status, 'cancelled');
  assert.equal(stripe.refunds.filter((x) => x.metadata?.registration_id === r.id).length, 0);
});

test('現地払い＋承認制：カードなしで承認待ち、承認したら参加確定', async () => {
  const before = stripe.created.length;
  const capturedBefore = stripe.captured.length;
  const id = await createEvent({ title: '承認制の現地払い', fee_yen: '300', payment_method: 'onsite', approval: '1' });
  const page = await (await req(`/e/${id}`)).text();
  assert.match(page, /当日、会場でお支払いください/);
  assert.doesNotMatch(page, /仮押さえ/);
  assert.match(await (await req(`/e/${id}/apply`)).text(), />この内容で申し込む</);
  await apply(id, '承認 花子', 'onsite-ap@example.com');
  const r = await regByEmail('onsite-ap@example.com');
  assert.deepEqual([r.status, r.approval, r.pay_state], ['confirmed', 'pending', null]);
  assert.equal(stripe.created.length, before);
  assert.equal((await adminPost(`/admin/registrations/${r.id}/approve`, {})).status, 303);
  const after = await regByEmail('onsite-ap@example.com');
  assert.deepEqual([after.approval, after.pay_state], ['approved', null]);
  assert.equal(stripe.captured.length, capturedBefore, 'カードの引き落としはしない');
});

test('現地払いのメールと特商法の表記', async () => {
  const { buildMail } = await import('../src/mail.js');
  const e = { id: 'x', title: '試打会', starts_at: '2099-01-17T16:00', ends_at: null, venue_name: 'アリーナ', fee_yen: 500, payment_method: 'onsite' };
  for (const kind of ['confirmed', 'pending', 'approved', 'waitlisted', 'promoted']) {
    const m = buildMail(kind, e, { name: 'A', status: 'confirmed' }, 'https://x/r/t');
    assert.match(m.text, /参加費：500円（当日、会場でお支払いください）/, kind);
    assert.doesNotMatch(m.text, /キャンセル規定|カード/, kind);
    assert.match(m.html, /当日、会場でお支払いください/, kind);
  }
  const t = await (await req('/tokushoho')).text();
  assert.match(t, /クレジットカード（Stripe）、または現地払い/);
  assert.match(t, /現地払いのイベントは、開催当日に会場でお支払いいただきます/);
});

test('カード払い（既定）のイベントは、これまでどおり Stripe へ', async () => {
  const id = await createEvent({ title: 'カード払いの会', payment_method: 'card' });
  assert.equal((await DB.prepare('SELECT payment_method FROM events WHERE id = ?').bind(id).first()).payment_method, 'card');
  const a = await apply(id, 'カード 太郎', 'card-default@example.com');
  assert.match(a.headers.get('Location'), /^https:\/\/checkout\.stripe\.com\//);
});
