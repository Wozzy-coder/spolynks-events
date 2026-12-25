import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jpHolidays, dayKind, labelFits, parsePrice, calcCourt } from '../src/court-price.js';

const GINZA = 'Oneコート\n平日（6:00-18:00）7,000円\n平日（18:00-23:00）8,000円\n土日祝（6:00-23:00）10,000円\nFunコート（縦3/4）\n平日（6:00-18:00）5,000円\n平日（18:00-23:00）6,000円\n土日祝（6:00-23:00）8,000円';

test('祝日：振替休日と国民の休日も入る', () => {
  const h27 = jpHolidays(2027);
  for (const d of ['2027-01-01', '2027-01-11', '2027-02-11', '2027-02-23', '2027-03-21', '2027-03-22', '2027-04-29', '2027-05-03', '2027-05-04', '2027-05-05', '2027-07-19', '2027-08-11', '2027-09-20', '2027-09-23', '2027-10-11', '2027-11-03', '2027-11-23']) assert.ok(h27.has(d), d);
  assert.ok(jpHolidays(2026).has('2026-09-22')); // 敬老の日と秋分の日にはさまれた日
  assert.ok(jpHolidays(2026).has('2026-05-06')); // 5/3（日）の振替
  assert.equal(dayKind('2027-01-16', h27), 'sat');
  assert.equal(dayKind('2027-01-11', h27), 'holiday');
  assert.equal(dayKind('2027-01-12', h27), 'weekday');
});

test('料金の見出し：平日・土日祝・見出しなし', () => {
  assert.ok(labelFits('平日', 'weekday') && !labelFits('平日', 'sat') && !labelFits('平日', 'holiday'));
  assert.ok(labelFits('土日祝', 'sat') && labelFits('土日祝', 'sun') && labelFits('土日祝', 'holiday') && !labelFits('土日祝', 'weekday'));
  assert.ok(labelFits('', 'weekday') && labelFits('全日', 'holiday'));
});

test('料金の文を読む：コートの種類ごと', () => {
  const g = parsePrice(GINZA);
  assert.deepEqual(g.map((x) => x.type), ['Oneコート', 'Funコート（縦3/4）']);
  assert.deepEqual(g[0].bands[1], { label: '平日', from: 18 * 60, to: 23 * 60, yen: 8000 });
  assert.equal(parsePrice('平日（9:00-17:00）4,400円')[0].type, '');
});

test('金額：時間帯をまたぐ・面数・土日祝・祝日・時間帯の外', () => {
  // 平日 17:00〜19:00 = 7,000 + 8,000
  let r = calcCourt(GINZA, { date: '2027-01-15', start: '17:00', end: '19:00', type: 'Oneコート', courts: 1 });
  assert.equal(r.amount, 15000);
  assert.deepEqual(r.parts.map((p) => [p.label, p.from, p.to, p.yen]), [['平日', 1020, 1080, 7000], ['平日', 1080, 1140, 8000]]);
  // 土曜・Funコート・2面・1時間半
  r = calcCourt(GINZA, { date: '2027-01-16', start: '13:00', end: '14:30', type: 'Funコート（縦3/4）', courts: 2 });
  assert.equal(r.amount, 8000 * 1.5 * 2);
  assert.equal(r.kind, 'sat');
  // 祝日（成人の日）は土日祝の料金
  assert.equal(calcCourt(GINZA, { date: '2027-01-11', start: '10:00', end: '12:00', type: 'Oneコート' }).amount, 20000);
  // 時間帯の外・終わり未定・料金なし
  assert.match(calcCourt(GINZA, { date: '2027-01-15', start: '05:00', end: '07:00' }).error, /5:00 の料金がわかりません/);
  assert.match(calcCourt(GINZA, { date: '2027-01-15', start: '13:00', end: '' }).error, /終わりの時間/);
  assert.match(calcCourt('', { date: '2027-01-15', start: '13:00', end: '15:00' }).error, /計算できません/);
  // 東京タワー：8,400円の1時間15分 = 10,500円
  assert.equal(calcCourt('平日（10:00-18:00）8,400円', { date: '2027-01-15', start: '10:00', end: '11:15' }).amount, 10500);
});

test('イベントの場所から施設を選ぶ：名前が少し違っても近いものを選ぶ。似ていなければ選ばない', async () => {
  const { matchFacility } = await import('../src/court-price.js');
  const F = ['ピックルボールワン銀座新橋', 'PICKLEBALL PARK TOYOSU', 'Pickle Parks Court 大手町', 'pickle9 ピックルコート 青山パークナイン店', 'Sansanピックルボールコート池袋', '東京タワーピックルボールコート', 'ネオンピックルボールコート渋谷'].map((name) => ({ name }));
  assert.equal(matchFacility('東京タワーフットタウン', F)?.name, '東京タワーピックルボールコート');
  assert.equal(matchFacility('pickle9(ピックルナイン)インドアピックルボール専用コート', F)?.name, 'pickle9 ピックルコート 青山パークナイン店');
  assert.equal(matchFacility('ネオンピックルボールコート渋谷', F)?.name, 'ネオンピックルボールコート渋谷');
  assert.equal(matchFacility('有明URBAN SPORTS PARK', F), null);
  assert.equal(matchFacility('どこかのピックルボールコート', F), null);
  assert.equal(matchFacility('', F), null);
});

test('画面のスクリプト：公開のときに足される __name があっても動く（埋めこんだ関数が使えなくならない）', async () => {
  const { RESERVE_JS } = await import('../src/reserve-script.js');
  assert.match(RESERVE_JS, /var __name = \(fn\) => fn;[\s\S]*function calcCourt/);
});
