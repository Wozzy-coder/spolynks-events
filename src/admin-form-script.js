// イベント作成画面の小さな動き（場所を入れると地図を出す、状態の色を変える、参加費を変えようとしたら Stripe の案内を出す）。JS がなくても送信はできる。
import { ONSITE_MAX_EXTRA } from './stripe.js';

/** 中身から作る短い印。画面は /admin-form.js?v=この印 で読み込むので、中身が変わればブラウザに残った古いものは使われない */
const hash = (s) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
};

export const ADMIN_FORM_JS = `(() => {
  const numOf = (el) => Number(String(el.value).replace(/[^0-9]/g, '')) || 0;
  const f = document.getElementById('event-form');
  if (!f) return;
  const q = (s) => f.querySelector(s);
  // 入力の順番は自由。欄で Enter を押しても送信しない（スマホのキーボードの「開く」「改行」も）。キーボードを閉じるだけ
  f.addEventListener('keydown', (ev) => {
    const el = ev.target;
    // 日本語入力の「確定」の Enter は除く（ここでキーボードを閉じると、確定の文字がもう一度入って「11」になる）
    if (ev.isComposing || ev.keyCode === 229) return;
    if (ev.key === 'Enter' && el.tagName === 'INPUT' && !['submit', 'button', 'checkbox', 'radio', 'file'].includes(el.type) && !ev.defaultPrevented) { ev.preventDefault(); el.blur(); }
  });
  // 保存のとき、足りない必須の欄をまとめて赤くして知らせる（ブラウザが1つずつ止めるのはやめる。サーバーでも確かめる）
  f.noValidate = true;
  const err = q('[data-form-err]');
  const rowOf = (el) => el.closest('.opt, .loc, .val, .ef-tt, .fld') || el;
  const nameOf = (el) => el.getAttribute('aria-label') || el.name;
  f.addEventListener('submit', (ev) => {
    const bad = [...f.querySelectorAll('input, select, textarea')].filter((el) => !el.disabled && el.type !== 'hidden' && el.offsetParent !== null && !el.validity.valid);
    f.querySelectorAll('.missing').forEach((r) => r.classList.remove('missing'));
    if (!bad.length) { if (err) err.hidden = true; return; }
    ev.preventDefault();
    bad.forEach((el) => rowOf(el).classList.add('missing'));
    if (err) { err.textContent = '赤い欄を入れてください：' + [...new Set(bad.map(nameOf))].join('・'); err.hidden = false; }
    rowOf(bad[0]).scrollIntoView({ behavior: 'smooth', block: 'center' });
    bad[0].focus({ preventScroll: true });
  });
  // 数字の欄（定員・参加費）：半角の数字だけ。全角の数字やほかの文字は入らない（取りのぞいて、半角で入れるよう知らせる）。
  // 日本語入力の変換中は触らない。確定が終わってから（次の順番で）取りのぞく
  const isNum = (el) => el && el.matches && el.matches('[data-num]');
  const note = (el, on) => {
    const row = el.closest('.opt');
    let m = row && row.nextElementSibling && row.nextElementSibling.matches('[data-num-msg]') ? row.nextElementSibling : null;
    if (on && !m && row) { m = document.createElement('p'); m.className = 'num-msg'; m.setAttribute('data-num-msg', ''); m.textContent = '数字は半角で入れてください'; row.after(m); }
    if (m) m.hidden = !on;
  };
  const onlyHalf = (el) => {
    const v = el.value.replace(/[^0-9]/g, '');
    if (v === el.value) return false;
    el.value = v;
    note(el, true);
    return true;
  };
  let composing = false;
  f.addEventListener('compositionstart', (ev) => { if (isNum(ev.target)) composing = true; });
  f.addEventListener('compositionend', (ev) => {
    const el = ev.target;
    if (!isNum(el)) return;
    setTimeout(() => { composing = false; if (onlyHalf(el)) el.dispatchEvent(new Event('input', { bubbles: true })); }, 0);
  });
  f.addEventListener('input', (ev) => {
    const el = ev.target;
    if (!isNum(el) || ev.isComposing || composing) return;
    if (!onlyHalf(el) && /^[0-9]+$/.test(el.value)) note(el, false);
  }, true);
  f.addEventListener('submit', () => f.querySelectorAll('[data-num]').forEach(onlyHalf), true);
  f.addEventListener('input', (ev) => { if (ev.target.validity && ev.target.validity.valid) rowOf(ev.target).classList.remove('missing'); });
  f.addEventListener('change', (ev) => { if (ev.target.validity && ev.target.validity.valid) rowOf(ev.target).classList.remove('missing'); });
  // 参加者が作るイベント：参加費は無料だけ。0円から金額を入れた瞬間に Stripe の案内を出し、0円に戻す
  const lock = q('[data-fee-lock]');
  if (lock) {
    const fee = q('[data-fee-input]');
    fee.addEventListener('input', () => {
      if (numOf(fee) > 0) { lock.classList.add('show'); fee.value = '0'; }
    });
    lock.querySelectorAll('[data-stripe]').forEach((b) => b.addEventListener('click', () => { q('[data-stripe-msg]').hidden = false; }));
  }
  const loc = q('[data-location]'), map = q('[data-map]'), frame = q('[data-map-frame]');
  const g = q('[data-map-google]'), a = q('[data-map-apple]');
  const addr = q('[data-location-addr]'), addrText = q('[data-location-addr-text]'), list = q('[data-location-list]');
  let t;
  const update = () => {
    const v = [loc.value.trim(), addr.value.trim()].filter(Boolean).join(' ');
    if (!v) { map.classList.remove('on'); return; }
    const e = encodeURIComponent(v);
    frame.src = 'https://www.google.com/maps?q=' + e + '&output=embed';
    g.href = 'https://www.google.com/maps/search/?api=1&query=' + e;
    a.href = 'https://maps.apple.com/?q=' + e;
    map.classList.add('on');
  };
  const setAddr = (a) => { addr.value = a; addrText.textContent = a; };
  loc.addEventListener('input', () => { setAddr(''); clearTimeout(t); t = setTimeout(update, 700); });
  loc.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && list.hidden) { ev.preventDefault(); clearTimeout(t); update(); } });

  // Google の施設候補（GOOGLE_MAPS_API_KEY があるときだけ）
  const key = loc.dataset.mapsKey;
  if (key) {
    let lib = null, token = null, seq = 0, items = [], active = -1;
    const load = () => lib || (lib = new Promise((resolve, reject) => {
      window.__spolynksMaps = () => google.maps.importLibrary('places').then(resolve, reject);
      const sc = document.createElement('script');
      sc.src = 'https://maps.googleapis.com/maps/api/js?key=' + encodeURIComponent(key) + '&loading=async&language=ja&region=JP&callback=__spolynksMaps';
      sc.async = true; sc.onerror = reject;
      document.head.appendChild(sc);
    }));
    const close = () => { list.hidden = true; list.textContent = ''; items = []; active = -1; loc.setAttribute('aria-expanded', 'false'); };
    const mark = () => [...list.querySelectorAll('button')].forEach((b, i) => b.setAttribute('aria-selected', String(i === active)));
    const choose = async (i) => {
      const p = items[i]; if (!p) return;
      close();
      loc.value = p.mainText ? p.mainText.toString() : p.text.toString();
      setAddr(p.secondaryText ? p.secondaryText.toString() : '');
      try {
        const place = p.toPlace();
        await place.fetchFields({ fields: ['displayName', 'formattedAddress'] });
        if (place.displayName) loc.value = place.displayName;
        if (place.formattedAddress) setAddr(place.formattedAddress.replace(/^日本、\\s*/, ''));
      } catch (e) {}
      token = null; // 選んだら1回の検索が終わり
      clearTimeout(t); update();
    };
    let st;
    loc.addEventListener('input', () => {
      clearTimeout(st);
      const v = loc.value.trim();
      if (v.length < 2) { close(); return; }
      st = setTimeout(async () => {
        const my = ++seq;
        try {
          const { AutocompleteSuggestion, AutocompleteSessionToken } = await load();
          token = token || new AutocompleteSessionToken();
          const { suggestions } = await AutocompleteSuggestion.fetchAutocompleteSuggestions({ input: v, sessionToken: token, language: 'ja', region: 'jp', includedRegionCodes: ['jp'] });
          if (my !== seq) return;
          items = suggestions.map((x) => x.placePrediction).filter(Boolean).slice(0, 5);
          list.textContent = '';
          items.forEach((p, i) => {
            const b = document.createElement('button');
            b.type = 'button'; b.setAttribute('role', 'option');
            const m = document.createElement('b'); m.textContent = (p.mainText || p.text).toString();
            const sm = document.createElement('small'); sm.textContent = p.secondaryText ? p.secondaryText.toString() : '';
            b.append(m, sm);
            b.addEventListener('mousedown', (ev) => ev.preventDefault());
            b.addEventListener('click', () => choose(i));
            list.appendChild(b);
          });
          if (items.length) {
            const by = document.createElement('div'); by.className = 'by'; by.textContent = 'Powered by Google';
            list.appendChild(by);
            list.hidden = false; loc.setAttribute('aria-expanded', 'true'); active = -1;
          } else close();
        } catch (e) { close(); }
      }, 250);
    });
    loc.addEventListener('keydown', (ev) => {
      if (list.hidden) return;
      if (ev.key === 'ArrowDown') { ev.preventDefault(); active = Math.min(active + 1, items.length - 1); mark(); }
      else if (ev.key === 'ArrowUp') { ev.preventDefault(); active = Math.max(active - 1, 0); mark(); }
      else if (ev.key === 'Enter') { ev.preventDefault(); choose(active < 0 ? 0 : active); }
      else if (ev.key === 'Escape') close();
    });
    loc.addEventListener('blur', () => setTimeout(close, 150));
  }
  // 送信中：押したボタンをゆっくり点滅させ、二重に押せないようにする（戻るで戻ったときは元に戻す）
  f.addEventListener('submit', (ev) => {
    if (ev.defaultPrevented) return; // 必須の欄が足りないときは送らない
    f.classList.add('sending');
    if (ev.submitter) ev.submitter.classList.add('busy');
  });
  window.addEventListener('pageshow', () => { f.classList.remove('sending'); f.querySelectorAll('.busy').forEach((b) => b.classList.remove('busy')); });
  // タイトルを内容に合わせて伸ばす（field-sizing が使えないブラウザ向け）
  const ta = q('[data-autogrow]');
  const grow = () => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; };
  ta.addEventListener('input', grow); grow(); window.addEventListener('load', grow); window.addEventListener('resize', grow); if (document.fonts) document.fonts.ready.then(grow);
  ta.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') ev.preventDefault(); });
  // 写真：選んだら画面で正方形に切り抜いて縮小（1200px・JPEG）してから送る。D1 に入る大きさにするため。
  const cover = q('[data-cover]'), cin = q('[data-cover-input]'), cimg = q('[data-cover-img]'), rmFlag = q('[data-cover-remove-flag]');
  const shrink = (file) => new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const im = new Image();
    im.onload = () => {
      // 正方形に中央で切り抜き、1辺1200pxまでに縮小
      const w = im.naturalWidth, h = im.naturalHeight, side = Math.min(w, h), out = Math.min(1200, side);
      const c = document.createElement('canvas');
      c.width = out; c.height = out;
      const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, out, out);
      ctx.drawImage(im, (w - side) / 2, (h - side) / 2, side, side, 0, 0, out, out);
      URL.revokeObjectURL(url);
      c.toBlob((b) => resolve(b ? new File([b], 'cover.jpg', { type: 'image/jpeg' }) : file), 'image/jpeg', 0.85);
    };
    im.onerror = () => { URL.revokeObjectURL(url); resolve(file); };
    im.src = url;
  });
  cin.addEventListener('change', async () => {
    const file = cin.files && cin.files[0];
    if (!file) return;
    const small = await shrink(file);
    try { const dt = new DataTransfer(); dt.items.add(small); cin.files = dt.files; } catch (e) {}
    cimg.src = URL.createObjectURL(cin.files[0]);
    cover.classList.add('has'); rmFlag.value = '0';
  });
  // 写真はドラッグで入れてもよい（写真の枠の上に落とす）
  const drop = cover.querySelector('.cover-drop');
  const hasFile = (ev) => ev.dataTransfer && [...ev.dataTransfer.types].includes('Files');
  ['dragenter', 'dragover'].forEach((t) => drop.addEventListener(t, (ev) => {
    if (!hasFile(ev)) return;
    ev.preventDefault(); ev.dataTransfer.dropEffect = 'copy'; cover.classList.add('drag');
  }));
  drop.addEventListener('dragleave', (ev) => { if (!drop.contains(ev.relatedTarget)) cover.classList.remove('drag'); });
  drop.addEventListener('drop', (ev) => {
    if (!hasFile(ev)) return;
    ev.preventDefault(); cover.classList.remove('drag');
    const file = [...ev.dataTransfer.files].find((x) => ['image/jpeg', 'image/png', 'image/webp'].includes(x.type));
    if (!file) { alert('JPEG・PNG・WebP の写真を入れてください。'); return; }
    try { const dt = new DataTransfer(); dt.items.add(file); cin.files = dt.files; } catch (e) { return; }
    cin.dispatchEvent(new Event('change', { bubbles: true }));
  });
  // 写真の枠の外に落としても、ブラウザが写真を開いて画面が切りかわらないようにする
  window.addEventListener('dragover', (ev) => { if (hasFile(ev)) ev.preventDefault(); });
  window.addEventListener('drop', (ev) => { if (hasFile(ev) && !drop.contains(ev.target)) ev.preventDefault(); });
  q('[data-cover-change]').addEventListener('click', () => cin.click());
  q('[data-cover-remove]').addEventListener('click', () => {
    cin.value = ''; cimg.removeAttribute('src'); cover.classList.remove('has'); rmFlag.value = '1';
  });
  // 参加費：0円なら無料（支払い方法と現地払いの欄は CSS で隠す）。金額を変えたら、現地払いの選択肢を
  // 「同じ金額〜${ONSITE_MAX_EXTRA}円高いまで」で作り直す（上乗せの額はそのまま引き継ぐ）。この外の金額は選べない
  const fee = q('[data-fee]'), onsiteSel = q('[data-onsite-select]');
  if (fee && onsiteSel) {
    const box = fee.closest('.box');
    const yen = (n) => n.toLocaleString('ja-JP') + '円';
    const rebuild = () => {
      const f = Math.max(0, Math.floor(numOf(fee)));
      box.toggleAttribute('data-free', !(f > 0));
      const base = Number(onsiteSel.dataset.base) || 0;
      const extra = Math.min(Math.max((Number(onsiteSel.value) || base) - base, 0), ${ONSITE_MAX_EXTRA});
      onsiteSel.textContent = '';
      for (let d = 0; d <= ${ONSITE_MAX_EXTRA}; d += 100) onsiteSel.add(new Option(yen(f + d) + (d ? '（+' + d + '円）' : '（同額）'), String(f + d)));
      onsiteSel.value = String(f + Math.round(extra / 100) * 100);
      onsiteSel.dataset.base = String(f);
    };
    fee.addEventListener('input', rebuild);
  }
  // 内容のテンプレート：会場（「予約する」の施設）・対象・持ち物を選ぶと、日時・定員・参加費はこのページの欄から入れて文にする
  const tpl = q('[data-tpl]');
  if (tpl) {
    const fac = JSON.parse(tpl.dataset.facilities || '[]');
    const desc = q('[data-desc]'), venue = tpl.querySelector('[data-tpl-venue]'), vinfo = tpl.querySelector('[data-tpl-venue-info]');
    const level = tpl.querySelector('[data-tpl-level]'), out = tpl.querySelector('[data-tpl-out]');
    const WD = ['日', '月', '火', '水', '木', '金', '土'];
    const val = (sel) => { const el = q(sel); return el ? el.value.trim() : ''; };
    const when = () => {
      const d = val('[name=date]');
      const m = /^(\\d{4})-(\\d{2})-(\\d{2})$/.exec(d);
      const day = m ? m[1] + '年' + Number(m[2]) + '月' + Number(m[3]) + '日（' + WD[new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay()] + '）' : '○○○○年○月○日（○）';
      const st = val('[name=start_time]'), en = val('[name=end_time]');
      return day + (st || '○○:○○') + '〜' + en;
    };
    const feeText = () => {
      const fee = q('[name=fee_yen]') ? numOf(q('[name=fee_yen]')) : 0;
      if (!(fee > 0)) return '無料';
      const both = val('[name=pay_mode]') === 'both' && Number(val('[name=onsite_fee_yen]')) > fee;
      return fee.toLocaleString('ja-JP') + '円' + (both ? '〜' : '');
    };
    const build = () => {
      const f = fac[venue.value];
      const name = f ? f.name : val('[name=location]');
      const addr = f ? f.address : val('[name=location_address]');
      const station = f ? f.station : '';
      const cap = q('[name=capacity]') ? numOf(q('[name=capacity]')) : 0;
      const items = [...tpl.querySelectorAll('[data-tpl-item]:checked')].map((x) => '・' + x.value);
      const lines = ['■ 開催概要', '日時：' + when(), '会場：' + (name || '○○')];
      if (addr) lines.push('住所：' + addr);
      if (station) lines.push('最寄駅：' + station);
      if (level.value) lines.push('対象：' + level.value);
      lines.push('定員：' + (cap > 0 ? cap : '○') + '名', '参加費：' + feeText());
      if (items.length) lines.push('', '■ 持ち物', ...items);
      lines.push('', '■ キャンセルについて', tpl.dataset.cancel);
      return lines.join('\\n');
    };
    const refresh = () => {
      const f = fac[venue.value];
      vinfo.hidden = !f;
      if (f) vinfo.textContent = [f.address && '住所：' + f.address, f.station && '最寄駅：' + f.station].filter(Boolean).join('\\n') || '住所・最寄駅は登録されていません';
      out.value = build();
    };
    tpl.addEventListener('change', refresh);
    q('[data-tpl-open]').addEventListener('click', () => {
      // 場所の欄が登録した施設と同じ名前なら、その施設を選んでおく。対象は「対象レベル」の欄にそろえる
      const i = fac.findIndex((x) => x.name === val('[name=location]'));
      if (i >= 0) venue.value = String(i);
      level.value = val('[name=level]');
      refresh();
      tpl.showModal();
    });
    tpl.querySelectorAll('[data-tpl-close]').forEach((b) => b.addEventListener('click', () => tpl.close()));
    tpl.addEventListener('click', (ev) => { if (ev.target === tpl) tpl.close(); });
    tpl.querySelector('[data-tpl-apply]').addEventListener('click', () => {
      const text = build();
      if (desc.value.trim() && desc.value.trim() !== text && !confirm('今の内容をテンプレートの文で置きかえますか？')) return;
      desc.value = text;
      desc.dispatchEvent(new Event('input', { bubbles: true }));
      const lv = q('[name=level]');
      if (lv && level.value) { lv.value = level.value; lv.dispatchEvent(new Event('change', { bubbles: true })); }
      tpl.close();
    });
  }
  const pill = q('[data-pill]');
  if (pill) pill.addEventListener('change', () => { pill.className = 'pill st-' + pill.value; });
  const st = q('[name=start_time]'), en = q('[name=end_time]');
  st.addEventListener('change', () => {
    if (!st.value) return;
    if (!en.value || en.value <= st.value) {
      // 2時間後にする（日をまたぐときは 23:45）。時刻は15分ごとの選択肢から選ぶ
      const [h, m] = st.value.split(':').map(Number);
      en.value = h + 2 > 23 ? '23:45' : String(h + 2).padStart(2, '0') + ':' + String(m - (m % 15)).padStart(2, '0');
    }
  });
})();`;

export const ADMIN_FORM_VERSION = hash(ADMIN_FORM_JS);
