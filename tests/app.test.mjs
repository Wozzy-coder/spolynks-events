// Workers の実行環境（miniflare）と D1 で動かすテスト
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Miniflare } from 'miniflare';

const root = fileURLToPath(new URL('..', import.meta.url));
let mf, DB, cookie;
const BASE = 'https://events.test';

async function start(bindings = {}) {
  const m = new Miniflare({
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
    bindings: { ADMIN_PASSWORD: 'secret-pass', HOST_EVENTS_ENABLED: 'true', ...bindings },
  });
  const db = await m.getD1Database('DB');
  for (const name of readdirSync(`${root}migrations`).filter((n) => n.endsWith('.sql')).sort()) {
    const sql = readFileSync(`${root}migrations/${name}`, 'utf8').replace(/--[^\n]*/g, '');
    for (const stmt of sql.split(';').map((s) => s.trim()).filter(Boolean)) await db.prepare(stmt).run();
  }
  return { m, db };
}

before(async () => {
  ({ m: mf, db: DB } = await start());
});
after(() => mf?.dispose());

const req = (path, init = {}) => mf.dispatchFetch(BASE + path, { redirect: 'manual', ...init });
const form = (obj) => new URLSearchParams(obj);
const post = (path, obj, headers = {}) => req(path, { method: 'POST', body: form(obj), headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers } });
const adminPost = (path, obj) => post(path, obj, { Cookie: cookie });
// FormData を multipart の本文に直して送る（miniflare に Content-Type を確実に渡すため）
async function postMultipart(path, fd) {
  const r = new Response(fd);
  const body = new Uint8Array(await r.arrayBuffer());
  return req(path, { method: 'POST', body, headers: { Cookie: cookie, 'Content-Type': r.headers.get('Content-Type') } });
}

const EVENT = {
  title: '初心者〜中級者 レベル別プレー会',
  starts_at: '2099-01-17T13:00',
  ends_at: '2099-01-17T15:00',
  apply_deadline: '',
  venue_name: 'テストコート',
  venue_address: '東京都',
  venue_url: '',
  level: '初心者〜中級者',
  capacity: '2',
  fee_yen: '3000',
  description: '動きやすい服装で',
  status: 'open',
  waitlist_enabled: '1',
};
let eventId;

test('主催者画面はログインが要る', async () => {
  const r = await req('/admin');
  assert.equal(r.status, 303);
  assert.equal(r.headers.get('Location'), '/admin/login');
  const bad = await post('/admin/login', { password: 'wrong' });
  assert.equal(bad.status, 401);
});

test('ログインしてイベントを作る', async () => {
  const r = await post('/admin/login', { password: 'secret-pass' });
  assert.equal(r.status, 303);
  cookie = r.headers.get('Set-Cookie').split(';')[0];
  assert.match(r.headers.get('Set-Cookie'), /HttpOnly/);
  const bad = await adminPost('/admin/events', { ...EVENT, title: '' });
  assert.equal(bad.status, 400);
  const c = await adminPost('/admin/events', EVENT);
  assert.equal(c.status, 303);
  eventId = c.headers.get('Location').match(/\/admin\/events\/([a-z0-9]+)/)[1];
  const list = await (await req('/')).text();
  assert.match(list, /レベル別プレー会/);
  assert.match(list, /残り2枠/);
});

test('下書きは公開されない', async () => {
  const c = await adminPost('/admin/events', { ...EVENT, title: '下書きイベント', status: 'draft' });
  const id = c.headers.get('Location').match(/\/admin\/events\/([a-z0-9]+)/)[1];
  assert.equal((await req(`/e/${id}`)).status, 404);
  assert.doesNotMatch(await (await req('/')).text(), /下書きイベント/);
});

const apply = (name, email, extra = {}) => post(`/e/${eventId}/apply`, { name, email, phone: '090-1234-5678', level: '初級', note: '', website: '', ...extra });
const tokenOf = (r) => r.headers.get('Location').match(/\/r\/([a-z0-9]+)/)[1];
let t1, t3;

test('申込み：定員までは確定、超えたらキャンセル待ち', async () => {
  const r1 = await apply('山田 太郎', 'Taro@example.com');
  assert.equal(r1.status, 303);
  t1 = tokenOf(r1);
  const page1 = await (await req(`/r/${t1}?done=apply`)).text();
  assert.match(page1, /参加が確定しました/);

  const dup = await apply('山田 太郎', 'taro@example.com');
  assert.equal(dup.status, 409);
  assert.match(await dup.text(), /すでに申し込まれています/);

  await apply('佐藤 花子', 'hanako@example.com');
  const r3 = await apply('鈴木 一郎', 'ichiro@example.com');
  t3 = tokenOf(r3);
  const page3 = await (await req(`/r/${t3}?done=apply`)).text();
  assert.match(page3, /キャンセル待ち（1番目）/);
  assert.match(await (await req(`/e/${eventId}`)).text(), /キャンセル待ち受付中/);
});

test('入力の誤りとボット対策', async () => {
  assert.equal((await apply('', 'x@example.com')).status, 400);
  assert.equal((await apply('名前', 'not-an-email')).status, 400);
  assert.equal((await apply('ボット', 'bot@example.com', { website: 'http://spam' })).status, 400);
});

test('別サイトからの送信は受けない', async () => {
  const r = await post(`/e/${eventId}/apply`, { name: 'x', email: 'x@example.com' }, { Origin: 'https://evil.example' });
  assert.equal(r.status, 403);
});

test('申込み後のページには取り消しボタンを出さず、メールのリンクから開く確認ページで取り消す', async () => {
  const page = await (await req(`/r/${t1}`)).text();
  assert.doesNotMatch(page, /\/cancel/);
  assert.match(page, /確認メールの「キャンセルする」から/);
  // リンクを開いただけでは取り消さない（メールソフトの先読み対策）
  const confirmPage = await req(`/r/${t1}/cancel`);
  assert.equal(confirmPage.status, 200);
  assert.match(await confirmPage.text(), new RegExp(`申込みを取り消しますか？[\\s\\S]*action="/r/${t1}/cancel"`));
  assert.match(await (await req(`/r/${t1}`)).text(), /参加確定/);
});

test('参加者を手動で追加する：連絡先なしでも追加でき、備考が残る。メールアドレスが同じなら断る', async () => {
  const c = await adminPost('/admin/events', { ...EVENT, title: '手動追加テスト', capacity: '1', fee_yen: '0' });
  const id = c.headers.get('Location').match(/\/admin\/events\/([a-z0-9]+)/)[1];
  const page = await (await req(`/admin/events/${id}`, { headers: { Cookie: cookie } })).text();
  assert.match(page, new RegExp(`<a class="btn small" href="/admin/events/${id}/edit">編集する</a> <a class="btn small" href="/admin/events/${id}/registrations/new">手動で追加する</a> <a class="btn small" href="/admin/events/${id}/registrations.csv">`));
  const form = await (await req(`/admin/events/${id}/registrations/new`, { headers: { Cookie: cookie } })).text();
  assert.match(form, /<input name="name" required/);
  assert.match(form, /<input name="email" type="email" maxlength="120"/);
  assert.doesNotMatch(form, /name="email"[^>]*required|name="phone"[^>]*required/);
  assert.match(form, /<textarea name="note"/);
  assert.match(form, /value="confirmed" checked> 参加確定</);
  assert.doesNotMatch(form, /name="pay"/); // 無料のイベントは払い方を出さない
  assert.equal((await adminPost(`/admin/events/${id}/registrations/new`, { name: '' })).status, 400);
  // 連絡先なし・2人（メールアドレスが空でも重複にならない）
  let r = await adminPost(`/admin/events/${id}/registrations/new`, { name: 'DMの人', email: '', phone: '', note: 'Instagram から', status: 'confirmed' });
  assert.equal(r.headers.get('Location'), `/admin/events/${id}?flash=added`);
  r = await adminPost(`/admin/events/${id}/registrations/new`, { name: '友だち', status: 'waitlisted' });
  assert.equal(r.status, 303);
  const rows = (await DB.prepare('SELECT name, email, note, status, source, pay_method FROM registrations WHERE event_id = ? ORDER BY seq').bind(id).all()).results;
  assert.deepEqual(rows.map((x) => [x.name, x.email, x.note, x.status, x.source, x.pay_method]), [['DMの人', '', 'Instagram から', 'confirmed', 'manual', null], ['友だち', '', '', 'waitlisted', 'manual', null]]);
  const after = await (await req(`/admin/events/${id}?flash=added`, { headers: { Cookie: cookie } })).text();
  assert.match(after, /参加者を追加しました。/);
  assert.match(after, /DMの人<br><span class="muted"[^>]*>手動で追加<\/span><\/td><td class="c-contact"><\/td>.*<td class="desc c-note memo">Instagram から<\/td>/);
  // 定員を超えるときは、初めからキャンセル待ちを選ぶ
  assert.match(await (await req(`/admin/events/${id}/registrations/new`, { headers: { Cookie: cookie } })).text(), /value="confirmed"> 参加確定（定員を超えます）[\s\S]*value="waitlisted" checked>/);
  // メールアドレスが同じ申込みは断る
  await adminPost(`/admin/events/${id}/registrations/new`, { name: 'A', email: 'Same@example.com', status: 'waitlisted' });
  r = await adminPost(`/admin/events/${id}/registrations/new`, { name: 'B', email: 'same@example.com' });
  assert.equal(r.status, 409);
  assert.match(await r.text(), /すでにあります/);
  // 取り消せる（メールアドレスがなくても）。取り消すとキャンセル待ちが繰り上がる
  const dm = await DB.prepare("SELECT id FROM registrations WHERE event_id = ? AND name = 'DMの人'").bind(id).first();
  assert.equal((await adminPost(`/admin/registrations/${dm.id}/cancel`, {})).status, 303);
  assert.equal((await DB.prepare("SELECT status FROM registrations WHERE event_id = ? AND name = '友だち'").bind(id).first()).status, 'confirmed');
  const csv = await (await req(`/admin/events/${id}/registrations.csv`, { headers: { Cookie: cookie } })).text();
  assert.match(csv, /連絡事項・備考.*,追加\r\n/);
  assert.match(csv, /友だち,,,,,.*,手動\r\n/);
  // 有料のイベントは払い方を選べる（現地払いなら金額を残す）
  const p = await adminPost('/admin/events', { ...EVENT, title: '手動追加・有料' });
  const pid = p.headers.get('Location').match(/\/admin\/events\/([a-z0-9]+)/)[1];
  assert.match(await (await req(`/admin/events/${pid}/registrations/new`, { headers: { Cookie: cookie } })).text(), /value="onsite" checked> 現地払い 3,000円/);
  const pf = await (await req(`/admin/events/${pid}/registrations/new`, { headers: { Cookie: cookie } })).text();
  assert.match(pf, /value="onsite" checked> 現地払い 3,000円<\/label><label class="bk-radio"><input type="radio" name="pay" value="paid"> 支払い済み 3,000円<\/label><label class="bk-radio"><input type="radio" name="pay" value="none"> 支払いなし<\/label>/);
  await adminPost(`/admin/events/${pid}/registrations/new`, { name: 'C', pay: 'onsite' });
  await adminPost(`/admin/events/${pid}/registrations/new`, { name: 'D', pay: 'none' });
  await adminPost(`/admin/events/${pid}/registrations/new`, { name: 'E', pay: 'paid' });
  const pr = (await DB.prepare('SELECT name, pay_method, pay_state, amount_yen FROM registrations WHERE event_id = ? ORDER BY seq').bind(pid).all()).results;
  assert.deepEqual(pr.map((x) => [x.name, x.pay_method, x.pay_state, x.amount_yen]), [['C', 'onsite', null, 3000], ['D', null, null, 0], ['E', null, 'paid', 3000]]);
  assert.match(await (await req(`/admin/events/${pid}`, { headers: { Cookie: cookie } })).text(), /支払い済 3,000円/);
  // 支払い済みの人も取り消せる（カードではないので返金の手続きはしない）
  const eid = (await DB.prepare("SELECT id FROM registrations WHERE event_id = ? AND name = 'E'").bind(pid).first()).id;
  assert.equal((await adminPost(`/admin/registrations/${eid}/cancel`, {})).status, 303);
  assert.equal((await DB.prepare('SELECT status FROM registrations WHERE id = ?').bind(eid).first()).status, 'cancelled');
});

test('参加者を編集する：名前・連絡先・連絡事項を直せる。手動で追加した人は払い方も。申し込んだ人はメールアドレスが必須', async () => {
  const c = await adminPost('/admin/events', { ...EVENT, title: '編集テスト', capacity: '5' });
  const id = c.headers.get('Location').match(/\/admin\/events\/([a-z0-9]+)/)[1];
  await post(`/e/${id}/apply`, { name: '申込 花子', email: 'hanako-edit@example.com', phone: '090-1111-2222', level: '', note: 'よろしく', website: '' });
  await adminPost(`/admin/events/${id}/registrations/new`, { name: '手動 次郎', pay: 'onsite', note: 'DM' });
  const web = await DB.prepare("SELECT * FROM registrations WHERE event_id = ? AND name = '申込 花子'").bind(id).first();
  const man = await DB.prepare("SELECT * FROM registrations WHERE event_id = ? AND name = '手動 次郎'").bind(id).first();
  const page = await (await req(`/admin/events/${id}`, { headers: { Cookie: cookie } })).text();
  assert.match(page, new RegExp(`<span class="acts"><a class="btn small" href="/admin/registrations/${web.id}/edit">編集</a><form class="inline" method="post" action="/admin/registrations/${web.id}/cancel">`));
  // 申し込んだ人：払い方は出さない。メールアドレスは必須
  const wf = await (await req(`/admin/registrations/${web.id}/edit`, { headers: { Cookie: cookie } })).text();
  assert.match(wf, /<h1[^>]*>参加者を編集する<\/h1>/);
  assert.match(wf, /value="申込 花子"/);
  assert.match(wf, /name="email" type="email"[^>]*required value="hanako-edit@example.com"/);
  assert.match(wf, /連絡事項・備考<\/span><textarea name="note"[^>]*>よろしく<\/textarea>/);
  assert.doesNotMatch(wf, /name="pay"|name="status"/);
  assert.equal((await adminPost(`/admin/registrations/${web.id}/edit`, { name: '申込 花子', email: '' })).status, 400);
  let r = await adminPost(`/admin/registrations/${web.id}/edit`, { name: '申込 花子（ハナ）', email: 'hanako-edit@example.com', phone: '090-3333-4444', note: 'よろしく／10分遅れ' });
  assert.equal(r.headers.get('Location'), `/admin/events/${id}?flash=edited`);
  let row = await DB.prepare('SELECT name, phone, note, pay_state FROM registrations WHERE id = ?').bind(web.id).first();
  assert.deepEqual([row.name, row.phone, row.note], ['申込 花子（ハナ）', '090-3333-4444', 'よろしく／10分遅れ']);
  // 手動で追加した人：払い方を変えられる。メールアドレスは任意
  const mf = await (await req(`/admin/registrations/${man.id}/edit`, { headers: { Cookie: cookie } })).text();
  assert.match(mf, /value="onsite" checked> 現地払い/);
  assert.doesNotMatch(mf, /name="status"/);
  r = await adminPost(`/admin/registrations/${man.id}/edit`, { name: '手動 次郎', email: '', phone: '', note: '振込で受け取り', pay: 'paid' });
  assert.equal(r.status, 303);
  row = await DB.prepare('SELECT note, pay_method, pay_state, amount_yen, paid_at FROM registrations WHERE id = ?').bind(man.id).first();
  assert.deepEqual([row.note, row.pay_method, row.pay_state, row.amount_yen], ['振込で受け取り', null, 'paid', 3000]);
  assert.ok(row.paid_at);
  // メールアドレスが同じ申込みにはできない
  r = await adminPost(`/admin/registrations/${man.id}/edit`, { name: '手動 次郎', email: 'hanako-edit@example.com', pay: 'paid' });
  assert.equal(r.status, 409);
  assert.match(await (await req(`/admin/events/${id}?flash=edited`, { headers: { Cookie: cookie } })).text(), /参加者を直しました。/);
  // 取り消した人は編集しない
  await adminPost(`/admin/registrations/${man.id}/cancel`, {});
  assert.equal((await req(`/admin/registrations/${man.id}/edit`, { headers: { Cookie: cookie } })).status, 404);
});

test('主催者が取り消すとキャンセル待ちが繰り上がる', async () => {
  const { id } = await DB.prepare('SELECT id FROM registrations WHERE manage_token = ?').bind(t1).first();
  const r = await adminPost(`/admin/registrations/${id}/cancel`, {});
  assert.equal(r.status, 303);
  assert.match(await (await req(`/r/${t1}`)).text(), /取り消し済み/);
  assert.match(await (await req(`/r/${t3}`)).text(), /参加確定/);
  const again = await apply('山田 太郎', 'taro@example.com');
  assert.equal(again.status, 303, '取り消した人は申し込み直せる');
});

test('同時に申し込んでも定員を超えない', async () => {
  const c = await adminPost('/admin/events', { ...EVENT, title: '同時テスト', capacity: '3', waitlist_enabled: '0' });
  const id = c.headers.get('Location').match(/\/admin\/events\/([a-z0-9]+)/)[1];
  const rs = await Promise.all(
    Array.from({ length: 8 }, (_, i) => post(`/e/${id}/apply`, { name: `人${i}`, email: `p${i}@example.com`, phone: '090-0000-0000', website: '' })),
  );
  assert.equal(rs.filter((r) => r.status === 303).length, 3);
  const n = await DB.prepare(`SELECT COUNT(*) AS n FROM registrations WHERE event_id = ? AND status = 'confirmed'`).bind(id).first();
  assert.equal(n.n, 3);
  assert.match(await (await req(`/e/${id}`)).text(), /満員のため受付を終了しました/);
});

test('締切を過ぎたら受け付けない', async () => {
  const c = await adminPost('/admin/events', { ...EVENT, title: '過去' });
  const id = c.headers.get('Location').match(/\/admin\/events\/([a-z0-9]+)/)[1];
  await DB.prepare(`UPDATE events SET starts_at = '2020-01-01T10:00', ends_at = NULL WHERE id = ?`).bind(id).run();
  const r = await post(`/e/${id}/apply`, { name: 'x', email: 'late@example.com', phone: '090-0000-0000', website: '' });
  assert.equal(r.status, 409);
});

test('主催者：参加者一覧・CSV・取り消し・定員の変更で繰り上げ', async () => {
  const pageHtml = await (await req(`/admin/events/${eventId}`, { headers: { Cookie: cookie } })).text();
  assert.match(pageHtml, /佐藤 花子/);
  const bytes = new Uint8Array(await (await req(`/admin/events/${eventId}/registrations.csv`, { headers: { Cookie: cookie } })).arrayBuffer());
  assert.deepEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf], 'Excel で文字化けしないよう BOM を付ける');
  const csv = new TextDecoder().decode(bytes);
  assert.match(csv, /^申込み順,状態,名前/);
  assert.match(csv, /hanako@example.com/);

  // 今は確定2（花子・一郎）、キャンセル待ち1（太郎の再申込み）
  const w = await DB.prepare(`SELECT id FROM registrations WHERE event_id = ? AND status = 'waitlisted'`).bind(eventId).all();
  assert.equal(w.results.length, 1);
  const s = await adminPost(`/admin/events/${eventId}`, { ...EVENT, capacity: '3' });
  assert.equal(s.status, 303);
  const after = await DB.prepare('SELECT status FROM registrations WHERE id = ?').bind(w.results[0].id).first();
  assert.equal(after.status, 'confirmed');

  const h = await DB.prepare(`SELECT id FROM registrations WHERE event_id = ? AND email = 'hanako@example.com'`).bind(eventId).first();
  const c = await adminPost(`/admin/registrations/${h.id}/cancel`, {});
  assert.equal(c.status, 303);
  const row = await DB.prepare('SELECT status, cancelled_by FROM registrations WHERE id = ?').bind(h.id).first();
  assert.deepEqual({ ...row }, { status: 'cancelled', cancelled_by: 'organizer' });
});

test('HTML に入れる値はエスケープする', async () => {
  const c = await adminPost('/admin/events', { ...EVENT, title: '<script>alert(1)</script>' });
  const id = c.headers.get('Location').match(/\/admin\/events\/([a-z0-9]+)/)[1];
  const body = await (await req(`/e/${id}`)).text();
  assert.doesNotMatch(body, /<script>alert/);
  assert.match(body, /&lt;script&gt;/);
});

test('支払い方法は「準備中」と出す', async () => {
  const body = await (await req(`/e/${eventId}`)).text();
  assert.match(body, /お支払い方法は準備中です/);
  assert.doesNotMatch(body, /PayPay|現金/);
});

test('ロゴ・アイコンを Worker から配る', async () => {
  const svg = await req('/logo-on-navy.svg');
  assert.equal(svg.status, 200);
  assert.equal(svg.headers.get('Content-Type'), 'image/svg+xml');
  assert.equal(await svg.text(), readFileSync(`${root}public/logo-on-navy.svg`, 'utf8'));
  const png = await req('/apple-touch-icon.png');
  assert.equal(png.status, 200);
  assert.equal(png.headers.get('Content-Type'), 'image/png');
  assert.deepEqual(Buffer.from(await png.arrayBuffer()), readFileSync(`${root}public/apple-touch-icon.png`));
  assert.equal((await req('/favicon.svg')).status, 200);
});

test('非公開中（SITE_HIDDEN）は主催者だけが参加者向けのページを見られる', async () => {
  const { m } = await start({ SITE_HIDDEN: 'true' });
  try {
    const get = (path, headers = {}) => m.dispatchFetch(BASE + path, { redirect: 'manual', headers });
    for (const path of ['/', '/e/abcd1234']) {
      const r = await get(path);
      assert.equal(r.status, 503, path);
      assert.match(r.headers.get('X-Robots-Tag'), /noindex/);
      assert.match(await r.text(), /まだ公開していません/);
    }
    const apply = await m.dispatchFetch(`${BASE}/e/abcd1234/apply`, { method: 'POST', body: form({ name: 'x' }), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    assert.equal(apply.status, 503);
    assert.match(await (await get('/robots.txt')).text(), /Disallow: \//);
    assert.equal((await get('/logo-on-navy.svg')).status, 200);
    assert.equal((await get('/admin/login')).status, 200);
    // 申込み後のページはメールのリンクから本人が開くので、非公開中でも見せる（無い URL は 404）
    assert.equal((await get('/r/abcdefghijklmnopqrstu')).status, 404);

    const login = await m.dispatchFetch(`${BASE}/admin/login`, { method: 'POST', redirect: 'manual', body: form({ password: 'secret-pass' }), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    const c = login.headers.get('Set-Cookie').split(';')[0];
    const top = await get('/', { Cookie: c });
    assert.equal(top.status, 200);
    assert.match(await top.text(), /開催予定のイベント/);

    // 主催者が試しに申し込んだあと、メールのリンク（ログインしていないブラウザ）から申込み後のページを開ける
    const mk = await m.dispatchFetch(`${BASE}/admin/events`, { method: 'POST', redirect: 'manual', body: form({ title: '非公開テスト', date: '2099-06-01', start_time: '10:00', end_time: '12:00', location: 'テストコート', capacity: '8', fee_yen: '0', status: 'open', waitlist_present: '1' }), headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: c } });
    const eid = mk.headers.get('Location').match(/\/admin\/events\/([a-z0-9]+)/)[1];
    const ap = await m.dispatchFetch(`${BASE}/e/${eid}/apply`, { method: 'POST', redirect: 'manual', body: form({ name: '試し', email: 'try@example.com', phone: '090-1234-5678', website: '' }), headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: c } });
    const rpath = new URL(ap.headers.get('Location'), BASE).pathname;
    const mine = await get(rpath);
    assert.equal(mine.status, 200);
    assert.match(await mine.text(), /申込み内容/);
    assert.equal((await get(`${rpath}/cancel`)).status, 200, 'メールの「キャンセルする」も開ける');
    assert.equal((await get(`/e/${eid}`)).status, 503, 'イベントのページは非公開のまま');
  } finally {
    await m.dispose();
  }
});

test('SITE_HIDDEN が無ければ誰でも見られる', async () => {
  const r = await req('/');
  assert.equal(r.status, 200);
  assert.equal((await req('/robots.txt')).status, 404);
});

test('新しい作成画面：日付＋時刻、場所1つ、キャンセル待ちのスイッチ', async () => {
  const page = await (await req('/admin/events/new', { headers: { Cookie: cookie } })).text();
  assert.match(page, /name="location"/);
  assert.match(page, /場所を入力/);
  const c = await adminPost('/admin/events', {
    title: '新フォーム', date: '2099-02-01', start_time: '10:00', end_time: '12:00',
    location: 'pickle9 南青山', capacity: '8', fee_yen: '2500', status: 'open', waitlist_present: '1',
  });
  assert.equal(c.status, 303);
  const id = c.headers.get('Location').match(/\/admin\/events\/([a-z0-9]+)/)[1];
  const row = await DB.prepare('SELECT starts_at, ends_at, venue_name, waitlist_enabled FROM events WHERE id = ?').bind(id).first();
  assert.deepEqual({ ...row }, { starts_at: '2099-02-01T10:00', ends_at: '2099-02-01T12:00', venue_name: 'pickle9 南青山', waitlist_enabled: 0 });
  const pub = await (await req(`/e/${id}`)).text();
  assert.match(pub, /maps\.apple\.com\/\?daddr=pickle9%20%E5%8D%97%E9%9D%92%E5%B1%B1/);
  assert.match(pub, /google\.com\/maps\/dir\/\?api=1&amp;destination=pickle9/);
  const bad = await adminPost('/admin/events', { title: 'x', date: '2099-02-01', start_time: '12:00', end_time: '10:00', location: 'a', capacity: '8', waitlist_present: '1' });
  assert.equal(bad.status, 400);
});

test('作成画面のスクリプトは中身ごとの印つきで読み込み、足りない欄はサーバーでもまとめて知らせる', async () => {
  const page = await (await req('/admin/events/new', { headers: { Cookie: cookie } })).text();
  const v = page.match(/<script src="\/admin-form\.js\?v=([a-z0-9]+)" defer><\/script>/)[1];
  const now = await req(`/admin-form.js?v=${v}`);
  assert.equal(now.headers.get('Cache-Control'), 'public, max-age=31536000, immutable');
  assert.match(await now.text(), /noValidate/);
  assert.equal((await req('/admin-form.js?v=old')).headers.get('Cache-Control'), 'no-cache');
  assert.equal((await req('/admin-form.js')).headers.get('Cache-Control'), 'no-cache');
  const bad = await adminPost('/admin/events', { fee_yen: '3000', start_time: '10:00', waitlist_present: '1' });
  assert.equal(bad.status, 400);
  assert.match(await bad.text(), /次の欄を入れてください：イベント名・日付・場所・定員/);
});

test('作成画面：対象レベルと時刻は選択式（15分ごと）、下のボタンで下書き／受付中を決める', async () => {
  const page = await (await req('/admin/events/new', { headers: { Cookie: cookie } })).text();
  assert.match(page, /<select name="level"[^>]*><option value="" selected>指定なし<\/option><option>初めての方<\/option><option>初心者〜中級者<\/option><option>中級者以上<\/option><option>どなたでも<\/option><\/select>/);
  assert.match(page, /<select name="start_time"[^>]*>.*<option>13:15<\/option>/);
  assert.doesNotMatch(page, /<option>13:05<\/option>/);
  assert.match(page, /name="save_as" value="draft">下書きに保存/);
  assert.match(page, /name="save_as" value="open">イベントを作成/);
  assert.doesNotMatch(page, /name="status"/); // 作成画面では右上の状態は出さない
  const base = { date: '2099-02-02', start_time: '10:15', end_time: '12:45', location: 'x', capacity: '8', fee_yen: '0', waitlist_present: '1', level: '中級者以上' };
  const ids = {};
  for (const saveAs of ['draft', 'open']) {
    const c = await adminPost('/admin/events', { ...base, title: `ボタン${saveAs}`, save_as: saveAs });
    assert.equal(c.status, 303);
    ids[saveAs] = c.headers.get('Location').match(/\/admin\/events\/([a-z0-9]+)/)[1];
    const row = await DB.prepare('SELECT status, level, starts_at, ends_at FROM events WHERE id = ?').bind(ids[saveAs]).first();
    assert.deepEqual({ ...row }, { status: saveAs, level: '中級者以上', starts_at: '2099-02-02T10:15', ends_at: '2099-02-02T12:45' });
  }
  // 編集画面は右上の状態で決める。前に自由入力したレベルや5分刻みの時刻も選択肢に残す
  await DB.prepare(`UPDATE events SET level = '上級者', starts_at = '2099-02-02T10:05' WHERE id = ?`).bind(ids.draft).run();
  const edit = await (await req(`/admin/events/${ids.draft}/edit`, { headers: { Cookie: cookie } })).text();
  assert.match(edit, /<select class="pill st-draft" name="status"/);
  assert.match(edit, /<option selected>上級者<\/option>/);
  assert.match(edit, /<option selected>10:05<\/option>/);
  assert.match(edit, />保存する</);
});

test('写真：登録・表示・差し替え・削除、画像でないものは断る', async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 1, 2, 3]);
  const fd = (extra = {}) => {
    const f = new FormData();
    for (const [k, v] of Object.entries({ title: '写真つき', date: '2099-03-01', start_time: '10:00', end_time: '12:00', location: 'テストコート', capacity: '8', fee_yen: '0', status: 'open', waitlist_present: '1', waitlist: '1', ...extra })) f.append(k, v);
    return f;
  };
  const send = (path, body) => postMultipart(path, body);

  const f1 = fd(); f1.append('image', new Blob([png], { type: 'image/png' }), 'a.png');
  const c = await send('/admin/events', f1);
  assert.equal(c.status, 303);
  const id = c.headers.get('Location').match(/\/admin\/events\/([a-z0-9]+)/)[1];
  const pub = await (await req(`/e/${id}`)).text();
  const src = pub.match(/class="cover" src="([^"]+)"/)[1].replace(/&amp;/g, '&');
  const img = await req(src);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('Content-Type'), 'image/png');
  assert.match(img.headers.get('Cache-Control'), /immutable/);
  assert.deepEqual([...new Uint8Array(await img.arrayBuffer())], [...png]);
  assert.match(pub, /og:image" content="https:\/\/events\.test\/img\//);
  assert.match(await (await req('/')).text(), /class="ev-img"><img src="\/img\//);

  // 画像でないものは断る（拡張子や種類の申告は信用しない）
  const f2 = fd({ title: '偽物' }); f2.append('image', new Blob(['<svg onload=alert(1)>'], { type: 'image/png' }), 'x.png');
  const bad = await send(`/admin/events/${id}`, f2);
  assert.equal(bad.status, 400);
  assert.match(await bad.text(), /JPEG・PNG・WebP/);

  // 写真を送らずに保存しても消えない
  assert.equal((await send(`/admin/events/${id}`, fd())).status, 303);
  assert.ok(await DB.prepare('SELECT 1 FROM event_images WHERE event_id = ?').bind(id).first());

  // 削除
  assert.equal((await send(`/admin/events/${id}`, fd({ image_remove: '1' }))).status, 303);
  assert.equal(await DB.prepare('SELECT 1 FROM event_images WHERE event_id = ?').bind(id).first(), null);
  assert.equal((await req(`/img/${id}`)).status, 404);
});

test('下書きのイベントの写真は外から見えない', async () => {
  const f = new FormData();
  for (const [k, v] of Object.entries({ title: '下書き写真', date: '2099-03-02', start_time: '10:00', location: 'x', capacity: '8', status: 'draft', waitlist_present: '1' })) f.append(k, v);
  f.append('image', new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2])], { type: 'image/jpeg' }), 'a.jpg');
  const c = await postMultipart('/admin/events', f);
  const id = c.headers.get('Location').match(/\/admin\/events\/([a-z0-9]+)/)[1];
  assert.equal((await req(`/img/${id}`)).status, 404);
  assert.equal((await req(`/img/${id}`, { headers: { Cookie: cookie } })).status, 200);
});

test('Google の候補で選んだ住所を保存し、地図の検索に使う', async () => {
  const c = await adminPost('/admin/events', {
    title: '住所つき', date: '2099-04-01', start_time: '10:00', end_time: '12:00',
    location: 'pickle9', location_address: '東京都港区南青山1-1-1', capacity: '8', status: 'open', waitlist_present: '1',
  });
  const id = c.headers.get('Location').match(/\/admin\/events\/([a-z0-9]+)/)[1];
  const row = await DB.prepare('SELECT venue_name, venue_address FROM events WHERE id = ?').bind(id).first();
  assert.deepEqual({ ...row }, { venue_name: 'pickle9', venue_address: '東京都港区南青山1-1-1' });
  const pub = await (await req(`/e/${id}`)).text();
  assert.match(pub, /destination=pickle9%20%E6%9D%B1%E4%BA%AC/);
  // キーがなければ候補の仕組みは出さない
  assert.doesNotMatch(await (await req('/admin/events/new', { headers: { Cookie: cookie } })).text(), /data-maps-key/);
});

test('GOOGLE_MAPS_API_KEY があれば作成画面で候補を使う', async () => {
  const { m } = await start({ GOOGLE_MAPS_API_KEY: 'test-key' });
  try {
    const login = await m.dispatchFetch(`${BASE}/admin/login`, { method: 'POST', body: new URLSearchParams({ password: 'secret-pass' }), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, redirect: 'manual' });
    const ck = login.headers.get('Set-Cookie').split(';')[0];
    const r = await m.dispatchFetch(`${BASE}/admin/events/new`, { headers: { Cookie: ck } });
    assert.match(await r.text(), /data-maps-key="test-key"/);
    assert.match(r.headers.get('Content-Security-Policy'), /maps\.googleapis\.com/);
  } finally {
    await m.dispose();
  }
});

test('「申し込む」を押してから入力画面に進む。電話番号は必須、全角数字も受け付ける', async () => {
  const c = await adminPost('/admin/events', { title: '2段階', date: '2099-05-01', start_time: '10:00', location: 'x', capacity: '5', status: 'open', waitlist_present: '1' });
  const id = c.headers.get('Location').match(/\/admin\/events\/([a-z0-9]+)/)[1];
  const ev = await (await req(`/e/${id}`)).text();
  assert.match(ev, new RegExp(`href="/e/${id}/apply">申し込む</a>`));
  assert.doesNotMatch(ev, /name="email"/);
  const form = await (await req(`/e/${id}/apply`)).text();
  assert.match(form, /name="phone" type="tel" required/);
  assert.doesNotMatch(form, /ピックルボールの経験/);
  const noPhone = await post(`/e/${id}/apply`, { name: 'a', email: 'np@example.com', website: '' });
  assert.equal(noPhone.status, 400);
  assert.match(await noPhone.text(), /電話番号を入れてください/);
  const zen = await post(`/e/${id}/apply`, { name: 'a', email: 'zen@example.com', phone: '０９０－１２３４－５６７８', website: '' });
  assert.equal(zen.status, 303);
  const row = await DB.prepare('SELECT phone FROM registrations WHERE email = ?').bind('zen@example.com').first();
  assert.equal(row.phone, '090-1234-5678');
});

test('主催者：イベントの削除（参加者がいるあいだは消さない）', async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 1, 2, 3]);
  const f = new FormData();
  for (const [k, val] of Object.entries({ title: '削除テスト', date: '2099-04-01', start_time: '10:00', end_time: '12:00', location: 'テストコート', capacity: '8', fee_yen: '0', status: 'open', waitlist_present: '1', waitlist: '1' })) f.append(k, val);
  f.append('image', new Blob([png], { type: 'image/png' }), 'a.png');
  const c = await postMultipart('/admin/events', f);
  const id = c.headers.get('Location').match(/\/admin\/events\/([a-z0-9]+)/)[1];

  // 編集画面の「削除する」は確認ページを開くだけ。新規作成の画面には出ない
  const edit = await (await req(`/admin/events/${id}/edit`, { headers: { Cookie: cookie } })).text();
  assert.match(edit, new RegExp(`method="get" action="/admin/events/${id}/delete"`));
  const conf = await req(`/admin/events/${id}/delete`, { headers: { Cookie: cookie } });
  assert.equal(conf.status, 200);
  const confHtml = await conf.text();
  assert.match(confHtml, /このイベントを削除しますか？/);
  assert.match(confHtml, /削除テスト/);
  assert.match(confHtml, /name="confirm" value="yes"/);
  // 確認なしの POST では消さず、確認ページを出す
  const noConfirm = await adminPost(`/admin/events/${id}/delete`, {});
  assert.equal(noConfirm.status, 200);
  assert.match(await noConfirm.text(), /このイベントを削除しますか？/);
  assert.ok(await DB.prepare('SELECT 1 FROM events WHERE id = ?').bind(id).first());
  assert.doesNotMatch(await (await req('/admin/events/new', { headers: { Cookie: cookie } })).text(), /\/delete"/);

  // ログインしていなければ消せない
  assert.equal((await post(`/admin/events/${id}/delete`, { confirm: 'yes' })).status, 303);
  assert.ok(await DB.prepare('SELECT 1 FROM events WHERE id = ?').bind(id).first());

  // 参加者がいるあいだは消さない
  const a = await post(`/e/${id}/apply`, { name: '削除 太郎', email: 'del@example.com', phone: '090-1234-5678', level: '初級', note: '', website: '' });
  assert.equal(a.status, 303);
  const blockedPage = await (await req(`/admin/events/${id}/delete`, { headers: { Cookie: cookie } })).text();
  assert.match(blockedPage, /参加者（キャンセル待ちを含む）がいるイベントは削除できません/);
  assert.doesNotMatch(blockedPage, /name="confirm"/);
  const blocked = await adminPost(`/admin/events/${id}/delete`, { confirm: 'yes' });
  assert.equal(blocked.status, 409);
  assert.match(await blocked.text(), /参加者（キャンセル待ちを含む）がいるイベントは削除できません/);
  assert.ok(await DB.prepare('SELECT 1 FROM events WHERE id = ?').bind(id).first());

  // 取り消したあとなら、写真・申込みといっしょに消える
  const { id: rid } = await DB.prepare('SELECT id FROM registrations WHERE event_id = ?').bind(id).first();
  await adminPost(`/admin/registrations/${rid}/cancel`, {});
  const d = await adminPost(`/admin/events/${id}/delete`, { confirm: 'yes' });
  assert.equal(d.status, 303);
  assert.equal(d.headers.get('Location'), '/admin?flash=deleted');
  assert.match(await (await req('/admin?flash=deleted', { headers: { Cookie: cookie } })).text(), /イベントを削除しました/);
  for (const t of ['events WHERE id', 'registrations WHERE event_id', 'event_images WHERE event_id'])
    assert.equal(await DB.prepare(`SELECT 1 FROM ${t} = ?`).bind(id).first(), null, t);
  assert.equal((await req(`/e/${id}`)).status, 404);
});

test('確認メール：帯つきの見た目、値はエスケープ、取り消し・中止ではリンクを出さない', async () => {
  const { buildMail } = await import('../src/mail.js');
  const ev = { title: '<b>テスト</b>', starts_at: '2099-12-25T13:00', ends_at: '2099-12-25T15:00', venue_name: '東京都世田谷区', venue_address: '', fee_yen: 3000 };
  const reg = { name: '山田 "太郎"' };
  const m = buildMail('confirmed', ev, reg, 'https://spot.spolynks.com/r/abc', 'https://spot.spolynks.com');
  assert.equal(m.subject, '【Spolynk Spot】参加が確定しました：<b>テスト</b>');
  assert.match(m.html, />Spolynk Spot<\/span>/);
  assert.doesNotMatch(m.html, /logo-on-navy/);
  assert.match(m.html, /background:#D2FA00[^>]*>参加が確定しました</);
  assert.match(m.html, /href="https:\/\/spot\.spolynks\.com\/r\/abc"[^>]*>申込み内容を見る</);
  assert.match(m.html, /&lt;b&gt;テスト&lt;\/b&gt;/);
  assert.doesNotMatch(m.html, /<b>テスト/);
  assert.match(m.html, /山田 &quot;太郎&quot; 様/);
  assert.match(m.text, /申込み内容の確認はこちら：\nhttps:\/\/spot\.spolynks\.com\/r\/abc/);
  assert.match(m.html, /href="https:\/\/spot\.spolynks\.com\/r\/abc\/cancel"[^>]*>キャンセルする</);
  assert.match(m.text, /キャンセルはこちら：\nhttps:\/\/spot\.spolynks\.com\/r\/abc\/cancel/);
  for (const kind of ['cancelled', 'event_cancelled']) {
    const c = buildMail(kind, ev, reg, 'https://spot.spolynks.com/r/abc', 'https://spot.spolynks.com');
    assert.doesNotMatch(c.html, /\/r\/abc/);
    assert.doesNotMatch(c.text, /\/r\/abc/);
  }
  assert.equal((await req('/logo-on-navy.png')).headers.get('Content-Type'), 'image/png');
});

test('メールの「キャンセルする」から取り消すと、キャンセル待ちが繰り上がる', async () => {
  const c = await adminPost('/admin/events', { ...EVENT, title: '本人取り消し', capacity: '1' });
  const id = c.headers.get('Location').match(/\/admin\/events\/([a-z0-9]+)/)[1];
  const ap = (name, email) => post(`/e/${id}/apply`, { name, email, phone: '090-1234-5678', level: '初級', note: '', website: '' });
  const a = tokenOf(await ap('一番', 'first@example.com'));
  const b = tokenOf(await ap('二番', 'second@example.com'));
  assert.match(await (await req(`/r/${b}`)).text(), /キャンセル待ち/);
  const r = await post(`/r/${a}/cancel`, {});
  assert.equal(r.status, 303);
  assert.equal(r.headers.get('Location'), `/r/${a}?done=cancel`);
  const after = await (await req(`/r/${a}?done=cancel`)).text();
  assert.match(after, /申込みを取り消しました/);
  assert.match(after, /取り消し済み/);
  assert.match(await (await req(`/r/${b}`)).text(), /参加確定/);
  // 2回目は取り消し済みと出す
  assert.equal((await post(`/r/${a}/cancel`, {})).status, 409);
  assert.match(await (await req(`/r/${a}/cancel`)).text(), /取り消し済み/);
  // 別サイトからの送信は受けない
  assert.equal((await post(`/r/${b}/cancel`, {}, { Origin: 'https://evil.example' })).status, 403);
  assert.match(await (await req(`/r/${b}`)).text(), /参加確定/);
});

test('開始時刻を過ぎたらメールからは取り消せない', async () => {
  const c = await adminPost('/admin/events', { ...EVENT, title: '開始後' });
  const id = c.headers.get('Location').match(/\/admin\/events\/([a-z0-9]+)/)[1];
  const t = tokenOf(await post(`/e/${id}/apply`, { name: 'x', email: 'started@example.com', phone: '090-1234-5678', level: '初級', note: '', website: '' }));
  await DB.prepare(`UPDATE events SET starts_at = '2020-01-01T10:00', ends_at = NULL WHERE id = ?`).bind(id).run();
  assert.match(await (await req(`/r/${t}/cancel`)).text(), /開始時刻を過ぎたため/);
  assert.equal((await post(`/r/${t}/cancel`, {})).status, 409);
  assert.match(await (await req(`/r/${t}`)).text(), /参加確定/);
});

test('申込み・キャンセルのページは、同じサイトへの送信で送信元（Origin）が null にならないリファラー設定にする', async () => {
  const c = await adminPost('/admin/events', { ...EVENT, title: 'リファラー' });
  const id = c.headers.get('Location').match(/\/admin\/events\/([a-z0-9]+)/)[1];
  const t = tokenOf(await post(`/e/${id}/apply`, { name: 'x', email: 'ref@example.com', phone: '090-1234-5678', level: '初級', note: '', website: '' }));
  for (const path of [`/r/${t}`, `/r/${t}/cancel`]) {
    const page = await (await req(path)).text();
    assert.doesNotMatch(page, /content="no-referrer"/, path);
    assert.match(page, /<meta name="referrer" content="same-origin">/, path);
  }
});

const HOST_EVENT = { title: 'みんなで練習会', date: '2099-07-01', start_time: '10:00', end_time: '12:00', location: '世田谷公園', capacity: '6', fee_yen: '5000', status: 'open', waitlist_present: '1', waitlist: '1', host_name: '佐藤 花子', host_email: 'Host@Example.com', website: '' };

test('参加者がイベントを作る：参加費は無料だけ、Stripe の案内と準備中のボタンを出す', async () => {
  const top = await (await req('/')).text();
  assert.match(top, /<a href="\/new">イベントを作る<\/a>/);
  const form = await (await req('/new')).text();
  assert.match(form, /action="\/new"/);
  assert.match(form, /name="fee_yen" type="text" inputmode="numeric" pattern="\[0-9\]\*" maxlength="7" autocomplete="off" value="0" data-num aria-describedby="stripe-note" data-fee-input>/);
  assert.match(form, /参加費を受け取るには、Stripe アカウントが必要です/);
  assert.match(form, /Stripe アカウントをつなぐと、参加費をオンラインで受け取れるようになります。売上は、あなたの銀行口座に自動で振り込まれます。/);
  assert.match(form, /data-stripe>Stripe アカウントを作成<\/button><button type="button" data-stripe>既存のアカウントと接続<\/button>/);
  assert.match(form, /name="host_email"/);
  assert.doesNotMatch(form, /\/delete"/);

  // 入力の誤り・ボット対策
  assert.equal((await post('/new', { ...HOST_EVENT, host_email: 'x' })).status, 400);
  assert.equal((await post('/new', { ...HOST_EVENT, host_name: '' })).status, 400);
  assert.equal((await post('/new', { ...HOST_EVENT, website: 'http://spam' })).status, 400);
  assert.equal((await post('/new', HOST_EVENT, { Origin: 'https://evil.example' })).status, 403);

  // 参加費を送ってきても無料で作る
  const c = await post('/new', HOST_EVENT);
  assert.equal(c.status, 303);
  const loc = c.headers.get('Location');
  assert.match(loc, /^\/m\/[a-z0-9]{24}\?flash=created&mail=0$/);
  const token = loc.match(/\/m\/([a-z0-9]+)/)[1];
  const row = await DB.prepare('SELECT * FROM events WHERE host_token = ?').bind(token).first();
  assert.equal(row.fee_yen, 0);
  assert.equal(row.created_by, 'host');
  assert.equal(row.host_name, '佐藤 花子');
  assert.equal(row.host_email, 'host@example.com');
  assert.equal(row.status, 'open');

  const manage = await req(loc);
  assert.equal(manage.status, 200);
  assert.match(manage.headers.get('X-Robots-Tag'), /noindex/);
  const mt = await manage.text();
  assert.match(mt, /このページの URL が管理用のリンクです/);
  assert.match(mt, new RegExp(`href="/m/${token}/edit"`));
  assert.doesNotMatch(mt, /\/admin\//);
  // すぐ公開される
  assert.match(await (await req('/')).text(), /みんなで練習会/);
  // 主催者画面には作成者が出る
  assert.match(await (await req(`/admin/events/${row.id}`, { headers: { Cookie: cookie } })).text(), /佐藤 花子[\s\S]*host@example\.com（参加者が作成）/);
});

test('参加者が作ったイベントの管理：編集（無料のまま）・参加者の取り消し・CSV・削除', async () => {
  const c = await post('/new', { ...HOST_EVENT, title: '管理テスト', host_email: 'h2@example.com' });
  const token = c.headers.get('Location').match(/\/m\/([a-z0-9]+)/)[1];
  const { id } = await DB.prepare('SELECT id FROM events WHERE host_token = ?').bind(token).first();
  assert.equal((await req('/m/abcdefghijklmnopqrstuvwx')).status, 404);

  const edit = await (await req(`/m/${token}/edit`)).text();
  assert.match(edit, new RegExp(`action="/m/${token}" id="event-form"`));
  assert.match(edit, new RegExp(`method="get" action="/m/${token}/delete"`));
  assert.match(await (await req(`/m/${token}/delete`)).text(), /このイベントを削除しますか？/);
  assert.equal((await post(`/m/${token}/delete`, {})).status, 200);
  assert.ok(await DB.prepare('SELECT 1 FROM events WHERE id = ?').bind(id).first());
  assert.match(edit, /name="fee_yen" type="text" inputmode="numeric" pattern="\[0-9\]\*" maxlength="7" autocomplete="off" value="0" data-num aria-describedby="stripe-note" data-fee-input>/);
  assert.doesNotMatch(edit, /name="host_email"/);
  const s = await post(`/m/${token}`, { ...HOST_EVENT, title: '管理テスト（改）', fee_yen: '3000' });
  assert.equal(s.status, 303);
  const after = await DB.prepare('SELECT title, fee_yen FROM events WHERE id = ?').bind(id).first();
  assert.deepEqual({ ...after }, { title: '管理テスト（改）', fee_yen: 0 });

  // 参加者が申し込む → 作った人の画面に出る → 取り消せる
  const t = tokenOf(await post(`/e/${id}/apply`, { name: '参加 一郎', email: 'p1@example.com', phone: '090-1234-5678', level: '初級', note: '', website: '' }));
  assert.match(await (await req(`/m/${token}`)).text(), /参加 一郎/);
  const csv = await req(`/m/${token}/registrations.csv`);
  assert.equal(csv.status, 200);
  assert.match(await csv.text(), /参加 一郎/);
  const { id: rid } = await DB.prepare('SELECT id FROM registrations WHERE manage_token = ?').bind(t).first();
  // 別のイベントの申込みは取り消せない
  const other = await DB.prepare(`SELECT id FROM registrations WHERE event_id <> ? AND status <> 'cancelled' LIMIT 1`).bind(id).first();
  assert.equal((await post(`/m/${token}/registrations/${other.id}/cancel`, {})).status, 404);
  // 参加者がいるあいだは消せない
  assert.equal((await post(`/m/${token}/delete`, { confirm: 'yes' })).status, 409);
  const cx = await post(`/m/${token}/registrations/${rid}/cancel`, {});
  assert.equal(cx.headers.get('Location'), `/m/${token}?flash=cancelled`);
  assert.match(await (await req(`/r/${t}`)).text(), /取り消し済み/);

  const d = await post(`/m/${token}/delete`, { confirm: 'yes' });
  assert.equal(d.status, 200);
  assert.match(await d.text(), /イベントを削除しました/);
  assert.equal((await req(`/m/${token}`)).status, 404);
  assert.equal(await DB.prepare('SELECT 1 FROM events WHERE id = ?').bind(id).first(), null);
});

test('非公開中：イベントを作る画面は主催者だけ、作った人の管理画面はメールのリンクから開ける', async () => {
  const { m, db: d } = await start({ SITE_HIDDEN: 'true' });
  try {
    const get = (path) => m.dispatchFetch(BASE + path, { redirect: 'manual' });
    assert.equal((await get('/new')).status, 503);
    const send = await m.dispatchFetch(`${BASE}/new`, { method: 'POST', redirect: 'manual', body: form(HOST_EVENT), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    assert.equal(send.status, 503);
    const { id } = { id: 'hidden01' };
    await d.prepare(`INSERT INTO events (id, title, starts_at, capacity, status, created_by, host_name, host_email, host_token) VALUES (?, 'x', '2099-01-01T10:00', 5, 'open', 'host', 'a', 'a@example.com', 'abcdefghijklmnopqrstuvwx')`).bind(id).run();
    assert.equal((await get('/m/abcdefghijklmnopqrstuvwx')).status, 200);
    assert.equal((await get('/m/abcdefghijklmnopqrstuvwx/edit')).status, 200);
  } finally {
    await m.dispose();
  }
});

test('作った人へのメール：「イベントを管理する」だけを出す', async () => {
  const { buildMail } = await import('../src/mail.js');
  const ev = { title: '練習会', starts_at: '2099-07-01T10:00', ends_at: '2099-07-01T12:00', venue_name: '世田谷公園', venue_address: '', fee_yen: 0 };
  const mm = buildMail('event_created', ev, { name: '佐藤 花子' }, 'https://spot.spolynks.com/m/tok', 'https://spot.spolynks.com');
  assert.equal(mm.subject, '【Spolynk Spot】イベントを作成しました：練習会');
  assert.match(mm.html, /href="https:\/\/spot\.spolynks\.com\/m\/tok"[^>]*>イベントを管理する</);
  assert.doesNotMatch(mm.html, /キャンセルする/);
  assert.match(mm.text, /イベントの管理はこちら：\nhttps:\/\/spot\.spolynks\.com\/m\/tok/);
});

test('新しく作るときは、開始日時が過ぎていたら止める（主催者画面・参加者の作成とも）', async () => {
  const past = { ...HOST_EVENT, date: '2020-01-01' };
  const h = await post('/new', past);
  assert.equal(h.status, 400);
  assert.match(await h.text(), /開始日時が過ぎています/);
  const a = await adminPost('/admin/events', { ...EVENT, starts_at: '2020-01-01T10:00', ends_at: '' });
  assert.equal(a.status, 400);
  assert.match(await a.text(), /開始日時が過ぎています/);
});

test('自分が作ったイベントには管理画面への入口を出す（管理用リンクを開いたブラウザだけ）、主催者には主催者画面への入口', async () => {
  const c = await post('/new', { ...HOST_EVENT, title: '自分のイベント', host_email: 'mine@example.com' });
  const loc = c.headers.get('Location');
  const token = loc.match(/\/m\/([a-z0-9]+)/)[1];
  const { id } = await DB.prepare('SELECT id FROM events WHERE host_token = ?').bind(token).first();

  // 管理用リンクを開くとブラウザに覚える
  const mg = await req(loc);
  const setCookie = mg.headers.get('Set-Cookie');
  assert.match(setCookie, new RegExp(`^se_hosts=${token}; Path=/; HttpOnly; SameSite=Lax`));
  const hc = setCookie.split(';')[0];

  // 覚えたブラウザ：詳細に「管理画面を開く」、一覧に「あなたのイベント」
  const ev = await (await req(`/e/${id}`, { headers: { Cookie: hc } })).text();
  assert.match(ev, new RegExp(`あなたが作ったイベントです。</span><a class="btn small" href="/m/${token}">管理画面を開く</a>`));
  const list = await (await req('/', { headers: { Cookie: hc } })).text();
  assert.match(list, /あなたのイベント<\/span>[\s\S]*?自分のイベント/);

  // ほかの人には出さない（トークンも出さない）
  const other = await (await req(`/e/${id}`)).text();
  assert.doesNotMatch(other, /管理画面を開く/);
  assert.doesNotMatch(other, new RegExp(token));
  assert.doesNotMatch(await (await req('/')).text(), /あなたのイベント/);
  assert.doesNotMatch(await (await req('/')).text(), new RegExp(token));
  // 別のイベントのトークンを持っていても出さない
  assert.doesNotMatch(await (await req(`/e/${eventId}`, { headers: { Cookie: hc } })).text(), /管理画面を開く/);

  // 主催者（ログイン中）には主催者画面への入口
  const adm = await (await req(`/e/${id}`, { headers: { Cookie: cookie } })).text();
  assert.match(adm, new RegExp(`href="/admin/events/${id}">主催者画面で開く</a>`));

  // 2つ目を開くと両方覚える
  const c2 = await post('/new', { ...HOST_EVENT, title: '自分のイベント2', host_email: 'mine2@example.com' });
  const t2 = c2.headers.get('Location').match(/\/m\/([a-z0-9]+)/)[1];
  const sc2 = (await req(`/m/${t2}`, { headers: { Cookie: hc } })).headers.get('Set-Cookie');
  assert.match(sc2, new RegExp(`^se_hosts=${t2}\\.${token};`));
});

test('管理ページ：終了したイベントには「一覧には出ていません」と出す', async () => {
  const c = await post('/new', { ...HOST_EVENT, title: '終わった会', host_email: 'ended@example.com' });
  const token = c.headers.get('Location').match(/\/m\/([a-z0-9]+)/)[1];
  await DB.prepare(`UPDATE events SET starts_at = '2020-01-01T10:00', ends_at = '2020-01-01T12:00' WHERE host_token = ?`).bind(token).run();
  assert.match(await (await req(`/m/${token}`)).text(), /終了したイベントのため、一覧には出ていません/);
});

test('公開範囲：限定公開は一覧に出ず、URL を知っている人だけが開ける（検索にも載せない）', async () => {
  // 作成画面には公開範囲があり、初めは公開
  for (const f of [await (await req('/new')).text(), await (await req('/admin/events/new', { headers: { Cookie: cookie } })).text()]) {
    assert.match(f, /<select name="visibility" aria-label="公開範囲" data-vis><option value="public" selected>公開<\/option><option value="private">限定公開<\/option><\/select>/);
    assert.match(f, /Spolynk Spot のイベント一覧に載ります/);
  }

  // 主催者画面で限定公開を作る
  const c = await adminPost('/admin/events', { ...EVENT, title: '内輪の練習会', visibility: 'private' });
  const id = c.headers.get('Location').match(/\/admin\/events\/([a-z0-9]+)/)[1];
  assert.equal((await DB.prepare('SELECT visibility FROM events WHERE id = ?').bind(id).first()).visibility, 'private');
  assert.doesNotMatch(await (await req('/')).text(), /内輪の練習会/);
  const ev = await req(`/e/${id}`);
  assert.equal(ev.status, 200);
  assert.match(ev.headers.get('X-Robots-Tag'), /noindex/);
  const evt = await ev.text();
  assert.match(evt, /<meta name="robots" content="noindex,nofollow">/);
  assert.match(evt, /内輪の練習会/);
  // URL を知っていれば申し込める
  assert.equal((await post(`/e/${id}/apply`, { name: '内輪 一郎', email: 'naiwa@example.com', phone: '090-1234-5678', level: '初級', note: '', website: '' })).status, 303);
  // 主催者画面：一覧に印、詳細に公開範囲と共有用URL
  assert.match(await (await req('/admin', { headers: { Cookie: cookie } })).text(), /<span class="badge">限定公開<\/span><\/div><div class="t">内輪の練習会/);
  const adm = await (await req(`/admin/events/${id}`, { headers: { Cookie: cookie } })).text();
  assert.match(adm, /<dt>公開範囲<\/dt><dd>限定公開/);
  assert.match(adm, /<dt>共有用URL<\/dt>/);

  // 公開に切り替えると一覧に載る（検索も止めない）
  assert.equal((await adminPost(`/admin/events/${id}`, { ...EVENT, title: '内輪の練習会', visibility: 'public' })).status, 303);
  assert.match(await (await req('/')).text(), /内輪の練習会/);
  const pub = await req(`/e/${id}`);
  assert.equal(pub.headers.get('X-Robots-Tag'), null);
  assert.match(await pub.text(), /<meta name="robots" content="index,follow">/);
});

test('公開範囲：参加者が作るイベントでも限定公開を選べる', async () => {
  const c = await post('/new', { ...HOST_EVENT, title: '友だちだけの会', host_email: 'friends@example.com', visibility: 'private' });
  assert.equal(c.status, 303);
  const token = c.headers.get('Location').match(/\/m\/([a-z0-9]+)/)[1];
  const { id, visibility } = await DB.prepare('SELECT id, visibility FROM events WHERE host_token = ?').bind(token).first();
  assert.equal(visibility, 'private');
  assert.doesNotMatch(await (await req('/')).text(), /友だちだけの会/);
  assert.equal((await req(`/e/${id}`)).status, 200);
  const mg = await (await req(`/m/${token}`)).text();
  assert.match(mg, /<dt>公開範囲<\/dt><dd>限定公開/);
  assert.match(await (await req(`/m/${token}/edit`)).text(), /<option value="private" selected>限定公開<\/option>/);
});

test('特定商取引法に基づく表記：どのページからもたどれる。問い合わせ先は変数から', async () => {
  assert.match(await (await req('/')).text(), /href="\/tokushoho"/);
  const t = await (await req('/tokushoho')).text();
  assert.match(t, /<dt>販売事業者<\/dt><dd>Wozzy<\/dd>/);
  assert.match(t, /請求があった場合には、遅滞なく開示します/);
  assert.match(t, /<dt>メールアドレス<\/dt><dd>準備中<\/dd>/);
  const { m } = await start({ CONTACT_EMAIL: 'help@example.com' });
  try {
    assert.match(await (await m.dispatchFetch(`${BASE}/tokushoho`)).text(), /mailto:help@example\.com/);
  } finally {
    await m.dispose();
  }
});

test('参加者がイベントを作る機能は、HOST_EVENTS_ENABLED が "true" でないあいだ準備中（作ったイベントの管理は使える）', async () => {
  const { m, db } = await start({ HOST_EVENTS_ENABLED: 'false' });
  try {
    const r = (path, init = {}) => m.dispatchFetch(BASE + path, { redirect: 'manual', ...init });
    const g = await r('/new');
    assert.equal(g.status, 200);
    const body = await g.text();
    assert.match(body, /イベントを作る機能は準備中です/);
    assert.doesNotMatch(body, /name="host_email"/);
    const p = await r('/new', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ title: 'x', date: '2099-01-01', start_time: '10:00', location: 'y', capacity: '4', status: 'open', host_name: 'a', host_email: 'a@example.com' }),
    });
    assert.equal(p.status, 503);
    assert.equal((await db.prepare('SELECT COUNT(*) n FROM events').first()).n, 0);
    // すでに作られたイベントの管理用リンクは開ける
    await db.prepare(`INSERT INTO events (id, title, starts_at, venue_name, capacity, status, created_by, host_name, host_email, host_token) VALUES ('hostev1', '前からの会', '2099-01-01T10:00', 'コート', 4, 'open', 'host', '幹事', 'h@example.com', 'tok0123456789abcdefghijk')`).run();
    assert.equal((await r('/m/tok0123456789abcdefghijk')).status, 200);
  } finally {
    await m.dispose();
  }
});

test('前のアドレス（REDIRECT_HOSTS）で開いたら、今のアドレスの同じページへ転送する。POST はそのまま受ける', async () => {
  const { m } = await start({ PUBLIC_ORIGIN: 'https://spot.spolynks.com', REDIRECT_HOSTS: 'events.spolynks.com' });
  try {
    const r = await m.dispatchFetch('https://events.spolynks.com/r/abcdefghijklmnopqrstuvwx?paid=1&session_id=cs_1', { redirect: 'manual' });
    assert.equal(r.status, 301);
    assert.equal(r.headers.get('Location'), 'https://spot.spolynks.com/r/abcdefghijklmnopqrstuvwx?paid=1&session_id=cs_1');
    assert.equal((await m.dispatchFetch('https://events.spolynks.com/', { redirect: 'manual' })).headers.get('Location'), 'https://spot.spolynks.com/');
    // 今のアドレスはそのまま
    assert.equal((await m.dispatchFetch('https://spot.spolynks.com/', { redirect: 'manual' })).status, 200);
    // POST（Stripe の Webhook など）は転送しない
    const w = await m.dispatchFetch('https://events.spolynks.com/stripe/webhook', { method: 'POST', body: '{}', redirect: 'manual' });
    assert.notEqual(w.status, 301);
  } finally {
    await m.dispose();
  }
});

// ---- 予約する（コートを予約できる施設） ----
const FACILITY = {
  name: '東京タワー ピックルボールコート',
  url: 'https://reserva.example/tokyotower',
  address: '東京都港区芝公園4-2-8',
  station: '赤羽橋駅 徒歩約5分',
  price: '1面1時間 4,400円〜',
  place: 'outdoor',
  rental: 'paid',
  rental_fee: '1本 500円',
};
const facilityForm = (obj, sports = ['ピックルボール']) => {
  const p = new URLSearchParams(obj);
  for (const s of sports) p.append('sports', s);
  return p;
};
const postFacility = (path, obj, sports) => req(path, { method: 'POST', body: facilityForm(obj, sports), headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie } });

test('予約する：主催者のヘッダーに「予約する」。施設の画面はログインしないと開けない', async () => {
  const top = await (await req('/admin', { headers: { Cookie: cookie } })).text();
  assert.match(top, /<a href="\/admin\/events\/new">イベントを作る<\/a><a href="\/admin\/reserve">予約する<\/a>/);
  for (const p of ['/admin/reserve', '/admin/facilities', '/admin/facilities/new']) {
    const r = await req(p);
    assert.equal(r.status, 303, p);
    assert.equal(r.headers.get('Location'), '/admin/login');
  }
  assert.equal((await req('/admin/facilities', { method: 'POST', body: facilityForm(FACILITY), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } })).status, 303);
  assert.equal((await DB.prepare('SELECT COUNT(*) AS n FROM facilities').first()).n, 0);
});

test('予約する：施設を追加すると一覧に名前・最寄駅・住所・料金・ラケット・屋内屋外・予約ボタンが出る', async () => {
  const r = await postFacility('/admin/facilities', FACILITY, ['ピックルボール', 'テニス']);
  assert.equal(r.status, 303);
  assert.equal(r.headers.get('Location'), '/admin/facilities?flash=created');
  const h = await (await req('/admin/reserve', { headers: { Cookie: cookie } })).text();
  assert.match(h, /東京タワー ピックルボールコート/);
  assert.match(h, /<a class="btn primary" href="https:\/\/reserva\.example\/tokyotower" target="_blank" rel="noopener">予約する/);
  assert.match(h, /赤羽橋駅 徒歩約5分/);
  assert.match(h, /1面1時間 4,400円〜/);
  assert.match(h, /<span class="badge paid">有料 1本 500円<\/span>/);
  assert.match(h, /<span class="badge pl-outdoor">屋外<\/span>/);
  assert.match(h, /<span class="badge">テニス<\/span>/);
  // 住所：押すと地図アプリを選ぶシート（Googleマップ・Appleマップ・キャンセル）。JS がないときは Googleマップを開く
  const id = (await DB.prepare('SELECT id FROM facilities').first()).id;
  assert.match(h, new RegExp(`<a class="addr" href="https://www\\.google\\.com/maps/search/\\?api=1&amp;query=[^"]+" target="_blank" rel="noopener" data-sheet="map-${id}">東京都港区芝公園4-2-8</a>`));
  assert.match(h, new RegExp(`<dialog id="map-${id}" class="sheet"`));
  assert.match(h, /Googleマップで開く<\/a><a class="sheet-b" href="https:\/\/maps\.apple\.com\/\?q=[^"]+" target="_blank" rel="noopener">Appleマップで開く/);
  assert.match(h, /<button class="sheet-c" type="submit">キャンセル<\/button>/);
  assert.match(h, /<script src="\/reserve\.js\?v=[a-z0-9]+" defer><\/script>/);
  await DB.prepare('DELETE FROM facilities').run();
});

test('予約する：必須（施設名・URL・対象スポーツ）が足りないとまとめて知らせる。URL は http(s) だけ', async () => {
  let r = await postFacility('/admin/facilities', { name: '', url: '' }, []);
  assert.equal(r.status, 400);
  assert.match(await r.text(), /次の欄を入れてください：施設名・予約ページの URL・対象スポーツ/);
  r = await postFacility('/admin/facilities', { ...FACILITY, url: 'javascript:alert(1)' });
  assert.equal(r.status, 400);
  assert.match(await r.text(), /予約ページの URL は https:\/\/ から始まる形で入れてください。/);
  // ほかのスポーツは自由に入れられる（「、」で区切る）
  r = await postFacility('/admin/facilities', { ...FACILITY, sport_other: 'スカッシュ、ラケットボール' }, []);
  assert.equal(r.status, 303);
  const row = await DB.prepare('SELECT sports, rental_fee FROM facilities').first();
  assert.deepEqual(JSON.parse(row.sports), ['スカッシュ', 'ラケットボール']);
  // 有料でないときは貸し出しの料金を残さない
  const id = (await DB.prepare('SELECT id FROM facilities').first()).id;
  r = await postFacility(`/admin/facilities/${id}`, { ...FACILITY, rental: 'free' });
  assert.equal(r.status, 303);
  assert.equal((await DB.prepare('SELECT rental, rental_fee FROM facilities').first()).rental_fee, '');
  await DB.prepare('DELETE FROM facilities').run();
});

test('予約する：スポーツ・屋内／屋外・ラケット貸し出しあり・文字で絞り込める', async () => {
  await postFacility('/admin/facilities', { ...FACILITY, name: 'A 屋内コート', station: '銀座駅 徒歩約2分', place: 'indoor', rental: 'free' });
  await postFacility('/admin/facilities', { ...FACILITY, name: 'B 屋外コート', station: '豊洲駅 徒歩約7分', place: 'outdoor', rental: 'none' }, ['テニス']);
  await postFacility('/admin/facilities', { ...FACILITY, name: 'C 両方あるコート', station: '渋谷駅 徒歩約6分', place: 'both', rental: '' });
  const names = async (qs) => [...(await (await req(`/admin/reserve${qs}`, { headers: { Cookie: cookie } })).text()).matchAll(/<h2 class="rv-name">([^<]+)<\/h2>/g)].map((m) => m[1]);
  assert.deepEqual(await names(''), ['A 屋内コート', 'B 屋外コート', 'C 両方あるコート']);
  assert.deepEqual(await names('?place=indoor'), ['A 屋内コート', 'C 両方あるコート']);
  assert.deepEqual(await names('?place=outdoor'), ['B 屋外コート', 'C 両方あるコート']);
  assert.deepEqual(await names(`?sport=${encodeURIComponent('テニス')}`), ['B 屋外コート']);
  assert.deepEqual(await names('?racket=1'), ['A 屋内コート']);
  assert.deepEqual(await names(`?q=${encodeURIComponent('豊洲')}`), ['B 屋外コート']);
  assert.deepEqual(await names(`?q=${encodeURIComponent('ｃ')}`), ['C 両方あるコート']); // 全角・大文字も同じに扱う
  const h = await (await req('/admin/reserve?place=indoor', { headers: { Cookie: cookie } })).text();
  assert.match(h, /<a class="rv-chip" href="\/admin\/reserve" aria-current="true">屋内<\/a>/); // もう一度押すと外れる
  assert.match(h, /2件（全3件）/);
  assert.match(h, /<span class="none">未確認<\/span>/); // ラケットを選んでいない施設
  await DB.prepare('DELETE FROM facilities').run();
});

test('予約する：施設を編集・削除できる（削除は確かめてから）', async () => {
  await postFacility('/admin/facilities', FACILITY);
  const id = (await DB.prepare('SELECT id FROM facilities').first()).id;
  const edit = await (await req(`/admin/facilities/${id}`, { headers: { Cookie: cookie } })).text();
  assert.match(edit, /施設を編集/);
  assert.match(edit, /value="東京タワー ピックルボールコート"/);
  assert.match(edit, /<input type="radio" name="place" value="outdoor" checked>/);
  assert.match(edit, /<input type="checkbox" name="sports" value="ピックルボール" checked>/);
  let r = await req(`/admin/facilities/${id}/delete`, { headers: { Cookie: cookie } });
  assert.match(await r.text(), /施設を削除しますか？/);
  r = await adminPost(`/admin/facilities/${id}/delete`, {});
  assert.equal(r.status, 200); // 確かめる前は消さない
  assert.equal((await DB.prepare('SELECT COUNT(*) AS n FROM facilities').first()).n, 1);
  r = await adminPost(`/admin/facilities/${id}/delete`, { confirm: 'yes' });
  assert.equal(r.headers.get('Location'), '/admin/facilities?flash=deleted');
  assert.equal((await DB.prepare('SELECT COUNT(*) AS n FROM facilities').first()).n, 0);
});

test('予約する：Google の候補（施設名・住所・最寄駅・場所）は GOOGLE_MAPS_API_KEY があるときだけ。スクリプトは印つきで配る', async () => {
  const noKey = await (await req('/admin/facilities/new', { headers: { Cookie: cookie } })).text();
  assert.doesNotMatch(noKey, /data-ac=/);
  assert.match(noKey, /<form class="ef" id="facility-form" method="post" action="\/admin\/facilities" novalidate>/);
  const v = noKey.match(/\/reserve\.js\?v=([a-z0-9]+)/)[1];
  assert.equal((await req(`/reserve.js?v=${v}`)).headers.get('Cache-Control'), 'public, max-age=31536000, immutable');
  assert.equal((await req('/reserve.js')).headers.get('Cache-Control'), 'no-cache');
  const { m: m2 } = await start({ GOOGLE_MAPS_API_KEY: 'test-key' });
  try {
    const login = await m2.dispatchFetch(BASE + '/admin/login', { method: 'POST', body: form({ password: 'secret-pass' }), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, redirect: 'manual' });
    const c = login.headers.get('Set-Cookie').split(';')[0];
    const h = await (await m2.dispatchFetch(BASE + '/admin/facilities/new', { headers: { Cookie: c } })).text();
    assert.match(h, /<form class="ef" id="facility-form" method="post" action="\/admin\/facilities" novalidate data-maps-key="test-key">/);
    for (const k of ['name', 'address', 'station']) assert.match(h, new RegExp(`name="${k}"[^>]* data-ac="${k}"`));
    await m2.dispatchFetch(BASE + '/admin/facilities', { method: 'POST', body: facilityForm(FACILITY), headers: { Cookie: c, 'Content-Type': 'application/x-www-form-urlencoded' }, redirect: 'manual' });
    const list = await (await m2.dispatchFetch(BASE + '/admin/reserve', { headers: { Cookie: c } })).text();
    assert.match(list, /data-where data-names="[^"]*" data-maps-key="test-key"/);
    const adm = await (await m2.dispatchFetch(BASE + '/admin/facilities', { headers: { Cookie: c } })).text();
    assert.match(adm, /位置が未設定の施設が1件あります/);
    assert.match(adm, /data-geo-run>Google から位置をまとめて設定/);
  } finally {
    await m2.dispose();
  }
});

test('予約する：駅名・地名の位置から 10km 以内を近い順に出す（位置が未設定の施設は出ない）', async () => {
  // 東京駅 35.6812,139.7671 から：銀座（約1km）・豊洲（約4km）・横浜（約28km）
  await postFacility('/admin/facilities', { ...FACILITY, name: '豊洲コート', lat: '35.6550', lng: '139.7960' });
  await postFacility('/admin/facilities', { ...FACILITY, name: '銀座コート', lat: '35.6717', lng: '139.7650' });
  await postFacility('/admin/facilities', { ...FACILITY, name: '横浜コート', lat: '35.4658', lng: '139.6223' });
  await postFacility('/admin/facilities', { ...FACILITY, name: '位置なしコート' });
  const page = async (qs) => (await req(`/admin/reserve${qs}`, { headers: { Cookie: cookie } })).text();
  const names = (h) => [...h.matchAll(/<h2 class="rv-name">([^<]+)<\/h2>/g)].map((m) => m[1]);
  let h = await page(`?q=${encodeURIComponent('東京駅')}&lat=35.6812&lng=139.7671`);
  assert.deepEqual(names(h), ['銀座コート', '豊洲コート']);
  assert.match(h, /<b>「東京駅」<\/b>から10km 以内・近い順　2件/);
  assert.match(h, /位置が未設定の施設（1件）は出ていません/);
  assert.match(h, /<span class="badge dist">約1\.1km<\/span>/);
  // 絞り込みのボタンも場所を引き継ぐ
  assert.match(h, /href="\/admin\/reserve\?q=%E6%9D%B1%E4%BA%AC%E9%A7%85&amp;lat=35\.68120&amp;lng=139\.76710&amp;place=indoor"/);
  // 位置がない（施設名を選んだ・JS がない・Google がない）ときは文字で、施設名・駅・住所を探す
  await DB.prepare("UPDATE facilities SET station = '豊洲駅 徒歩約5分' WHERE name = '豊洲コート'").run();
  h = await page(`?q=${encodeURIComponent('豊洲')}`);
  assert.deepEqual(names(h), ['豊洲コート']);
  h = await page(`?q=${encodeURIComponent('銀座コート')}`);
  assert.deepEqual(names(h), ['銀座コート']);
  // 検索の欄は1つだけ（施設名・駅名・地名）
  assert.equal([...h.matchAll(/<input type="search"/g)].length, 1);
  // 位置は保存のたびに受け取る。おかしな値は入れない
  const id = (await DB.prepare("SELECT id FROM facilities WHERE name = '横浜コート'").first()).id;
  await postFacility(`/admin/facilities/${id}`, { ...FACILITY, name: '横浜コート', lat: '999', lng: '139' });
  assert.equal((await DB.prepare('SELECT lat FROM facilities WHERE id = ?').bind(id).first()).lat, null);
  await DB.prepare('DELETE FROM facilities').run();
});

test('予約する：位置をまとめて設定できる（主催者だけ）', async () => {
  await postFacility('/admin/facilities', FACILITY);
  const id = (await DB.prepare('SELECT id FROM facilities').first()).id;
  const body = new URLSearchParams([['id', id], ['lat', '35.6586'], ['lng', '139.7454'], ['id', 'nosuchid'], ['lat', 'x'], ['lng', '1']]);
  let r = await req('/admin/facilities/locations', { method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  assert.equal(r.status, 303); // ログインしていない
  r = await req('/admin/facilities/locations', { method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie } });
  assert.deepEqual(await r.json(), { updated: 1 });
  const row = await DB.prepare('SELECT lat, lng FROM facilities WHERE id = ?').bind(id).first();
  assert.deepEqual([row.lat, row.lng], [35.6586, 139.7454]);
  await DB.prepare('DELETE FROM facilities').run();
});

test('予約する：料金は時間帯ごとに1行ずつ出す（金額のない行は小見出し）', async () => {
  await postFacility('/admin/facilities', { ...FACILITY, price: 'Oneコート\r\n平日（6:00-18:00）7,000円\r\n\r\n土日祝（6:00-23:00）10,000円' });
  assert.equal((await DB.prepare('SELECT price FROM facilities').first()).price, 'Oneコート\n平日（6:00-18:00）7,000円\n土日祝（6:00-23:00）10,000円');
  const h = await (await req('/admin/reserve', { headers: { Cookie: cookie } })).text();
  assert.match(h, /<span class="price"><span class="ph">Oneコート<\/span><span>平日（6:00-18:00）7,000円<\/span><span>土日祝（6:00-23:00）10,000円<\/span><\/span>/);
  const edit = await (await req(`/admin/facilities/${(await DB.prepare('SELECT id FROM facilities').first()).id}`, { headers: { Cookie: cookie } })).text();
  assert.match(edit, /<textarea name="price"[^>]*>Oneコート\n平日/);
  await DB.prepare('DELETE FROM facilities').run();
});

test('定員・参加費：半角の数字だけ受け取る（全角は入れない）。欄は日本語入力で二重にならない文字の欄', async () => {
  const r = await adminPost('/admin/events', { ...EVENT, title: '全角テスト', capacity: ' 7 ', fee_yen: '3000' });
  assert.equal(r.status, 303);
  const id = r.headers.get('Location').match(/\/admin\/events\/([a-z0-9]+)/)[1];
  const row = await DB.prepare('SELECT capacity, fee_yen FROM events WHERE id = ?').bind(id).first();
  assert.deepEqual([row.capacity, row.fee_yen], [7, 3000]);
  const edit = await (await req(`/admin/events/${id}/edit`, { headers: { Cookie: cookie } })).text();
  assert.match(edit, /name="capacity"[^>]* type="text"[^>]* inputmode="numeric" pattern="\[0-9\]\*"[^>]* data-num value="7"/);
  assert.doesNotMatch(edit, /type="number"/);
  assert.match(await (await adminPost('/admin/events', { ...EVENT, title: '全角テスト2', capacity: '７' })).text(), /定員は1〜500の半角の数字で入れてください/);
  assert.match(await (await adminPost('/admin/events', { ...EVENT, title: '全角テスト3', fee_yen: '３０００' })).text(), /参加費は半角の数字で入れてください/);
  assert.equal((await DB.prepare("SELECT COUNT(*) AS n FROM events WHERE title LIKE '全角テスト%'").first()).n, 1);
  await DB.prepare("DELETE FROM events WHERE title LIKE '全角テスト%'").run();
});

test('内容のテンプレート：主催者の作成画面だけ。会場は「予約する」の施設から選べ、持ち物とキャンセルの文がある', async () => {
  await postFacility('/admin/facilities', { ...FACILITY, name: 'テンプレ会場', address: '東京都港区1-1', station: '浜松町駅 徒歩約3分' });
  const h = await (await req('/admin/events/new', { headers: { Cookie: cookie } })).text();
  assert.match(h, /data-tpl-open>テンプレートから作る</);
  const fac = JSON.parse(h.match(/data-facilities="([^"]*)"/)[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
  assert.deepEqual(fac.find((f) => f.name === 'テンプレ会場'), { name: 'テンプレ会場', address: '東京都港区1-1', station: '浜松町駅 徒歩約3分' });
  for (const t of ['動きやすい服装', '室内用シューズ', '飲み物、タオル', 'パドル（レンタル有料）', 'パドル（レンタル無料）']) assert.match(h, new RegExp(`value="${t.replace(/[()（）]/g, '.')}" data-tpl-item`));
  assert.match(h, /InstagramのDM（@spolynks）までお願いします。/);
  assert.doesNotMatch(h, /株式会社/);
  await DB.prepare('DELETE FROM facilities').run();
});

test('コートの予約の記録：施設・日時・金額を記録して一覧で見られる。イベントの画面にも出る（主催者だけ）', async () => {
  await postFacility('/admin/facilities', { ...FACILITY, name: '記録テストコート' });
  const fid = (await DB.prepare("SELECT id FROM facilities WHERE name = '記録テストコート'").first()).id;
  assert.equal((await req('/admin/bookings')).status, 303); // ログインしていない
  // 「予約する」のカードから施設を選んだ状態で開ける
  assert.doesNotMatch(await (await req('/admin/reserve', { headers: { Cookie: cookie } })).text(), /予約したら記録する|料金や貸し出しは変わることがあります/);
  assert.match(await (await req(`/admin/bookings/new?facility=${fid}`, { headers: { Cookie: cookie } })).text(), new RegExp(`<option value="${fid}" selected>記録テストコート`));
  // 足りない・全角はだめ
  let r = await adminPost('/admin/bookings', { facility: fid, date: '2099-01-17', start_time: '13:00', end_time: '15:00', amount_yen: '' });
  assert.match(await r.text(), /次の欄を入れてください：金額/);
  r = await adminPost('/admin/bookings', { facility: fid, date: '2099-01-17', start_time: '13:00', end_time: '15:00', amount_yen: '８０００' });
  assert.match(await r.text(), /金額は半角の数字で入れてください/);
  r = await adminPost('/admin/bookings', { facility: fid, date: '2099-01-17', start_time: '15:00', end_time: '13:00', amount_yen: '8000' });
  assert.match(await r.text(), /終わりの時間は、始まりより後にしてください/);
  // イベントにつないで記録
  const ev = await adminPost('/admin/events', { ...EVENT, title: 'コート記録テスト' });
  const eid = ev.headers.get('Location').match(/\/admin\/events\/([a-z0-9]+)/)[1];
  r = await adminPost('/admin/bookings', { facility: fid, date: '2099-01-17', start_time: '13:00', end_time: '15:00', amount_yen: '8000', event_id: eid, note: '2面' });
  assert.equal(r.status, 303);
  await adminPost('/admin/bookings', { facility: 'other', facility_name: 'よその体育館', date: '2000-01-01', start_time: '09:00', end_time: '', amount_yen: '1200' });
  const list = await (await req('/admin/bookings', { headers: { Cookie: cookie } })).text();
  assert.match(list, /これから（1件）[\s\S]*1月17日\(土\) 13:00〜15:00<\/span><span class="bk-amt">8,000円[\s\S]*記録テストコート[\s\S]*イベント：コート記録テスト　2面　記録：/);
  assert.match(list, /これまで（1件）[\s\S]*09:00〜<\/span><span class="bk-amt">1,200円[\s\S]*よその体育館/);
  assert.match(list, /これからの予約<\/small><b>8,000円/);
  const evPage = await (await req(`/admin/events/${eid}`, { headers: { Cookie: cookie } })).text();
  assert.match(evPage, /<dt>コート<\/dt><dd><a href="\/admin\/bookings\/[a-z0-9]+">1月17日\(土\) 13:00〜15:00　記録テストコート　8,000円<\/a>/);
  // 直す・消す
  const bid = (await DB.prepare("SELECT id FROM court_bookings WHERE facility_name = '記録テストコート'").first()).id;
  r = await adminPost(`/admin/bookings/${bid}`, { facility: fid, date: '2099-01-17', start_time: '13:00', end_time: '16:00', amount_yen: '12000' });
  assert.equal(r.status, 303);
  assert.equal((await DB.prepare('SELECT amount_yen FROM court_bookings WHERE id = ?').bind(bid).first()).amount_yen, 12000);
  r = await adminPost(`/admin/bookings/${bid}/delete`, { confirm: 'yes' });
  assert.equal(r.status, 303);
  assert.equal(await DB.prepare('SELECT id FROM court_bookings WHERE id = ?').bind(bid).first(), null);
  await DB.prepare('DELETE FROM court_bookings').run();
  await DB.prepare('DELETE FROM facilities').run();
});

test('コートの予約の記録：コートの種類と面数を残す。使うイベントは先に選べ、イベントの日時・場所が画面に渡る', async () => {
  await postFacility('/admin/facilities', { ...FACILITY, name: '種類テストコート', price: 'Aコート\n平日（6:00-18:00）7,000円\nBコート\n平日（6:00-18:00）5,000円' });
  const fid = (await DB.prepare("SELECT id FROM facilities WHERE name = '種類テストコート'").first()).id;
  const ev = await adminPost('/admin/events', { ...EVENT, title: '種類テスト', venue_name: '種類テストコート' });
  const eid = ev.headers.get('Location').match(/\/admin\/events\/([a-z0-9]+)/)[1];
  const form = await (await req(`/admin/bookings/new?event=${eid}`, { headers: { Cookie: cookie } })).text();
  assert.ok(form.indexOf('name="event_id"') < form.indexOf('name="facility"'), '使うイベントが先');
  assert.match(form, new RegExp(`<option value="${eid}" data-date="2099-01-17" data-start="13:00" data-end="15:00" data-venue="種類テストコート" selected>`));
  assert.match(form, new RegExp(`<option value="${fid}" selected>種類テストコート`));
  assert.match(form, /<label class="fld bk-type"><span>コートの種類<\/span><select name="court_type"[^>]*><option value="Aコート">Aコート<\/option><option value="Bコート">Bコート/);
  assert.match(form, /data-facilities="[^"]*平日（6:00-18:00）7,000円/);
  let r = await adminPost('/admin/bookings', { event_id: eid, facility: fid, court_type: 'Bコート', courts: '2', date: '2099-01-17', start_time: '13:00', end_time: '15:00', amount_yen: '20000' });
  assert.equal(r.status, 303);
  let row = await DB.prepare("SELECT court_type, courts FROM court_bookings WHERE facility_id = ?").bind(fid).first();
  assert.deepEqual([row.court_type, row.courts], ['Bコート', 2]);
  assert.match(await (await req('/admin/bookings', { headers: { Cookie: cookie } })).text(), /<small>Bコート 2面　イベント：種類テスト/);
  // ない種類は残さない
  await DB.prepare('DELETE FROM court_bookings').run();
  await adminPost('/admin/bookings', { facility: fid, court_type: 'Zコート', courts: '99', date: '2099-01-17', start_time: '13:00', end_time: '15:00', amount_yen: '1' });
  row = await DB.prepare("SELECT court_type, courts FROM court_bookings WHERE facility_id = ?").bind(fid).first();
  assert.deepEqual([row.court_type, row.courts], ['', 20]);
  await DB.prepare('DELETE FROM court_bookings').run();
  await DB.prepare('DELETE FROM facilities').run();
});
