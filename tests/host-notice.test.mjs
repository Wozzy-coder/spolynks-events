// 主催者への申込み・キャンセルのお知らせ。EMAIL は送ったメールを D1 にためる小さな worker にして、中身を確かめる
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Miniflare } from 'miniflare';
import { buildMail } from '../src/mail.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const BASE = 'https://events.test';
let mf, OUT, cookie;

before(async () => {
  mf = new Miniflare({
    workers: [
      {
        name: 'main',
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
        bindings: { ADMIN_PASSWORD: 'secret-pass', MAIL_ENABLED: 'true', MAIL_FROM: 'Spolynk Spot <noreply@example.com>', CONTACT_EMAIL: 'host@example.com' },
        serviceBindings: { EMAIL: { name: 'catcher', entrypoint: 'Mail' } },
      },
      {
        name: 'catcher',
        modules: true,
        compatibilityDate: '2026-05-15',
        d1Databases: ['OUT'],
        script: `import { WorkerEntrypoint } from 'cloudflare:workers';
export class Mail extends WorkerEntrypoint {
  async send(msg) { await this.env.OUT.prepare('INSERT INTO m (j) VALUES (?)').bind(JSON.stringify(msg)).run(); }
}
export default { fetch() { return new Response(''); } };`,
      },
    ],
  });
  const db = await mf.getD1Database('DB', 'main');
  for (const name of readdirSync(`${root}migrations`).filter((n) => n.endsWith('.sql')).sort()) {
    const sql = readFileSync(`${root}migrations/${name}`, 'utf8').replace(/--[^\n]*/g, '');
    for (const stmt of sql.split(';').map((s) => s.trim()).filter(Boolean)) await db.prepare(stmt).run();
  }
  OUT = await mf.getD1Database('OUT', 'catcher');
  await OUT.prepare('CREATE TABLE m (n INTEGER PRIMARY KEY AUTOINCREMENT, j TEXT)').run();
});
after(() => mf?.dispose());

const req = (path, init = {}) => mf.dispatchFetch(BASE + path, { redirect: 'manual', ...init });
const post = (path, obj, headers = {}) => req(path, { method: 'POST', body: new URLSearchParams(obj), headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers } });
// 送ったメール（ctx.waitUntil で送るので、少し待つ）
async function mails(n) {
  for (let i = 0; i < 50; i++) {
    const { results } = await OUT.prepare('SELECT j FROM m ORDER BY n').all();
    if (results.length >= n) return results.map((r) => JSON.parse(r.j));
    await new Promise((ok) => setTimeout(ok, 50));
  }
  throw new Error('メールが届かない');
}
const toHost = (list) => list.filter((x) => x.to === 'host@example.com');

test('申込みとキャンセルを主催者に知らせる（キャンセル待ち・繰り上がりも）', async () => {
  cookie = (await post('/admin/login', { password: 'secret-pass' })).headers.get('Set-Cookie').split(';')[0];
  const c = await post('/admin/events', { title: 'お知らせテスト会', starts_at: '2099-01-17T13:00', ends_at: '2099-01-17T15:00', apply_deadline: '', venue_name: 'テストコート', venue_address: '東京都', venue_url: '', level: '初心者', capacity: '1', fee_yen: '0', description: '', status: 'open', waitlist_enabled: '1' }, { Cookie: cookie });
  const id = c.headers.get('Location').match(/\/admin\/events\/([a-z0-9]+)/)[1];
  const apply = (name, email, note = '') => post(`/e/${id}/apply`, { name, email, phone: '090-1234-5678', level: '初級', note, website: '' });

  const r1 = await apply('山田 太郎', 'taro@example.com', '少し遅れます');
  let host = toHost(await mails(2));
  assert.equal(host.length, 1);
  assert.equal(host[0].subject, '【Spolynk Spot】申込みがありました：お知らせテスト会');
  assert.match(host[0].text, /申込者：山田 太郎\n/);
  assert.match(host[0].text, /レベル：初級/);
  assert.match(host[0].text, /払い方：無料/);
  assert.match(host[0].text, /参加者：参加確定 1人／定員 1人\n/);
  assert.match(host[0].text, /連絡事項：少し遅れます/);
  assert.match(host[0].text, new RegExp(`${BASE}/admin/events/${id}`));
  assert.doesNotMatch(host[0].text, /taro@example\.com|キャンセルはこちら/);

  await apply('佐藤 花子', 'hanako@example.com');
  host = toHost(await mails(4));
  assert.equal(host[1].subject, '【Spolynk Spot】キャンセル待ちの申込みがありました：お知らせテスト会');
  assert.match(host[1].text, /申込者：佐藤 花子（キャンセル待ち 1番目）/);
  assert.match(host[1].text, /参加者：参加確定 1人／定員 1人（キャンセル待ち 1人）/);

  const t1 = r1.headers.get('Location').match(/\/r\/([a-z0-9]+)/)[1];
  assert.equal((await post(`/r/${t1}/cancel`, {})).status, 303);
  // 本人へのキャンセル・繰り上がった人へ・主催者へ
  host = toHost(await mails(7));
  assert.equal(host.length, 3);
  assert.equal(host[2].subject, '【Spolynk Spot】キャンセルがありました：お知らせテスト会');
  assert.match(host[2].text, /申込者：山田 太郎\n/);
  assert.match(host[2].text, /繰り上がり：佐藤 花子/);
  assert.match(host[2].text, /参加者：参加確定 1人／定員 1人\n/);
});

test('主催者へのお知らせの払い方：現地払い・カード払い済み・返金', () => {
  const e = { id: 'x', title: '会', starts_at: '2099-01-17T13:00', ends_at: null, venue_name: 'コート', fee_yen: 3000, capacity: 8 };
  const onsite = buildMail('host_new', e, { name: '主催者', applicant: { name: 'A', status: 'confirmed', pay_method: 'onsite', amount_yen: 3500 }, confirmed: 3, waitlisted: 0 }, 'https://x/admin/events/x');
  assert.match(onsite.text, /払い方：現地払い（現金） 3,500円/);
  assert.match(onsite.text, /参加者：参加確定 3人／定員 8人\n/);
  assert.doesNotMatch(onsite.text, /参加費：/);
  const paid = buildMail('host_new', e, { name: '主催者', applicant: { name: 'B', status: 'confirmed', pay_method: 'card', pay_state: 'paid', amount_yen: 3000 }, confirmed: 4, waitlisted: 0 }, 'https://x/admin/events/x');
  assert.match(paid.text, /払い方：カード払い済み 3,000円/);
  const cancel = buildMail('host_cancel', e, { name: '主催者', applicant: { name: 'B', status: 'cancelled', pay_method: 'card', pay_state: 'refunded', amount_yen: 3000, refund_yen: 2892 }, confirmed: 3, waitlisted: 0, promoted: [] }, 'https://x/admin/events/x');
  assert.match(cancel.text, /返金：2,892円/);
  assert.doesNotMatch(cancel.text, /繰り上がり/);
  assert.match(cancel.html, /イベントを管理する/);
});
