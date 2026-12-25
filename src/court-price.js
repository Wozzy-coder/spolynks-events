// コートの料金の計算：施設の料金（「平日（6:00-18:00）7,000円」の行。1時間・1面あたり）から、
// 日付・時間・面数で金額を出す。画面（reserve.js）でも同じ関数を使う（関数の中身をそのまま埋めこむので、
// どの関数も外の変数を使わず、互いを名前で呼ぶだけにする）

/** その年の祝日（振替休日・国民の休日を含む）。'YYYY-MM-DD' の Set */
export function jpHolidays(y) {
  const p = (m, d) => y + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0');
  const nthMon = (m, n) => 1 + ((8 - new Date(Date.UTC(y, m - 1, 1)).getUTCDay()) % 7) + (n - 1) * 7;
  const spring = Math.floor(20.8431 + 0.242194 * (y - 1980) - Math.floor((y - 1980) / 4));
  const autumn = Math.floor(23.2488 + 0.242194 * (y - 1980) - Math.floor((y - 1980) / 4));
  const list = [p(1, 1), p(1, nthMon(1, 2)), p(2, 11), p(2, 23), p(3, spring), p(4, 29), p(5, 3), p(5, 4), p(5, 5), p(7, nthMon(7, 3)), p(8, 11), p(9, nthMon(9, 3)), p(9, autumn), p(10, nthMon(10, 2)), p(11, 3), p(11, 23)];
  const set = new Set(list);
  const add = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const dow = (s) => new Date(s + 'T00:00:00Z').getUTCDay();
  // 国民の休日：祝日にはさまれた平日
  for (const h of list) if (set.has(add(h, 2)) && !set.has(add(h, 1)) && dow(add(h, 1)) !== 0) set.add(add(h, 1));
  // 振替休日：日曜の祝日のあとの、いちばん近い祝日でない日
  for (const h of [...set].sort()) {
    if (dow(h) !== 0) continue;
    let d = add(h, 1);
    while (set.has(d)) d = add(d, 1);
    set.add(d);
  }
  return set;
}

/** 日付の種類：weekday（平日）／sat／sun／holiday（祝日） */
export function dayKind(date, holidays) {
  if (holidays.has(date)) return 'holiday';
  const d = new Date(date + 'T00:00:00Z').getUTCDay();
  return d === 6 ? 'sat' : d === 0 ? 'sun' : 'weekday';
}

/** 料金の行の見出し（「平日」「土日祝」など）がその日に当てはまるか。見出しに曜日がなければ毎日 */
export function labelFits(label, kind) {
  const l = String(label || '');
  if (/全日|毎日|終日/.test(l)) return true;
  const rest = l.replace(/平日|休日|祝日/g, '');
  const wk = /平日/.test(l), hol = /祝|休日/.test(l), sat = /土/.test(rest), sun = /日/.test(rest);
  if (!wk && !hol && !sat && !sun) return true;
  return kind === 'weekday' ? wk : kind === 'sat' ? sat || /休日/.test(l) : kind === 'sun' ? sun || /休日/.test(l) : hol;
}

/** 料金の文を読む。金額のない行はコートの種類の見出し。[{ type, bands: [{ label, from, to, yen }] }]（from・to は0時からの分） */
export function parsePrice(text) {
  const groups = [];
  let cur = { type: '', bands: [] };
  for (const raw of String(text || '').split('\n')) {
    const line = raw.normalize('NFKC').trim();
    if (!line) continue;
    const m = /^(.*?)\(\s*(\d{1,2}):(\d{2})\s*[-~〜ー–]\s*(\d{1,2}):(\d{2})\s*\)\s*([\d,]+)\s*円/.exec(line);
    if (m) {
      cur.bands.push({ label: m[1].trim(), from: Number(m[2]) * 60 + Number(m[3]), to: Number(m[4]) * 60 + Number(m[5]), yen: Number(m[6].replace(/,/g, '')) });
    } else if (!/\d\s*円/.test(line)) {
      if (cur.bands.length) groups.push(cur);
      cur = { type: raw.trim(), bands: [] };
    }
  }
  if (cur.bands.length) groups.push(cur);
  return groups;
}

/** 金額を出す。{ amount, kind, type, courts, parts: [{ label, from, to, yen }] } か { error } */
export function calcCourt(price, { date, start, end, type, courts }) {
  const groups = parsePrice(price);
  if (!groups.length) return { error: 'この施設の料金が時間帯ごとに登録されていないので、計算できません' };
  const g = groups.find((x) => x.type === type) || groups[0];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return { error: '日付を入れると金額を計算します' };
  if (!/^\d{2}:\d{2}$/.test(String(start || '')) || !/^\d{2}:\d{2}$/.test(String(end || ''))) return { error: '終わりの時間を入れると金額を計算します' };
  const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const hhmm = (n) => Math.floor(n / 60) + ':' + String(n % 60).padStart(2, '0');
  const s = toMin(start), e = toMin(end);
  if (e <= s) return { error: '終わりの時間は、始まりより後にしてください' };
  const kind = dayKind(date, jpHolidays(Number(date.slice(0, 4))));
  const pick = (t, k) => g.bands.find((b) => labelFits(b.label, k) && b.from <= t && t < b.to);
  const parts = [];
  let total = 0;
  for (let t = s; t < e; t += 5) {
    const b = pick(t, kind) || (kind === 'holiday' ? pick(t, 'sun') : null);
    if (!b) return { error: hhmm(t) + ' の料金がわかりません（施設の料金の時間帯の外です）。金額を入れてください' };
    total += b.yen / 12;
    const last = parts[parts.length - 1];
    if (last && last.band === b) last.to = t + 5;
    else parts.push({ band: b, from: t, to: t + 5 });
  }
  const n = Math.min(20, Math.max(1, Math.floor(Number(courts) || 1)));
  return { amount: Math.round(total) * n, kind, type: g.type, courts: n, parts: parts.map((x) => ({ label: x.band.label, from: x.from, to: x.to, yen: x.band.yen })) };
}

/** イベントの場所の名前に近い施設を選ぶ。よくある言葉（ピックルボール・コートなど）を除いて、
    5文字以上同じ部分がつづく施設のうち、いちばん長く同じものを1つ（同じ長さが2つ以上なら選ばない） */
export function matchFacility(venue, facilities) {
  const norm = (s) => String(s || '').normalize('NFKC').toLowerCase()
    .replace(/pickleball|ピックルボール|インドア|アウトドア|専用|コート|court|[\s()（）・\-‐.,、。]/g, '');
  const common = (a, b) => {
    let best = 0;
    for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length; j++) {
      let k = 0;
      while (i + k < a.length && j + k < b.length && a[i + k] === b[j + k]) k++;
      if (k > best) best = k;
    }
    return best;
  };
  const v = norm(venue);
  if (!v) return null;
  const exact = facilities.find((f) => f.name === venue);
  if (exact) return exact;
  let best = null, len = 0, tie = false;
  for (const f of facilities) {
    const n = common(v, norm(f.name));
    if (n > len) { best = f; len = n; tie = false; } else if (n === len) tie = true;
  }
  return len >= 5 && !tie ? best : null;
}
