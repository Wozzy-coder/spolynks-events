// イベント作成画面の小さな動き（場所を入れると地図を出す、状態の色を変える、参加費を変えようとしたら Stripe の案内を出す）。JS がなくても送信はできる。
import { ONSITE_MAX_EXTRA } from './stripe.js';

export const ADMIN_FORM_JS = `(() => {
  const f = document.getElementById('event-form');
  if (!f) return;
  const q = (s) => f.querySelector(s);
  // 参加者が作るイベント：参加費は無料だけ。変えようとしたら Stripe の案内を出したままにする
  const lock = q('[data-fee-lock]');
  if (lock) {
    const fee = q('[data-fee-input]');
    const show = () => lock.classList.add('show');
    ['focus', 'click', 'keydown', 'input', 'wheel'].forEach((t) => fee.addEventListener(t, show));
    fee.addEventListener('input', () => { fee.value = '0'; });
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
  const form = q('#event-form');
  if (form) {
    form.addEventListener('submit', (ev) => { form.classList.add('sending'); if (ev.submitter) ev.submitter.classList.add('busy'); });
    window.addEventListener('pageshow', () => { form.classList.remove('sending'); form.querySelectorAll('.busy').forEach((b) => b.classList.remove('busy')); });
  }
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
  q('[data-cover-change]').addEventListener('click', () => cin.click());
  q('[data-cover-remove]').addEventListener('click', () => {
    cin.value = ''; cimg.removeAttribute('src'); cover.classList.remove('has'); rmFlag.value = '1';
  });
  // 支払い方法：選んだ方法の金額の欄だけを CSS で出す。出てきた欄が空（0）なら、もう一方の金額を入れておく
  const mode = q('[data-paymode]'), fee = q('[name=fee_yen]'), onsiteFee = q('[name=onsite_fee_yen]');
  if (mode && fee && onsiteFee) mode.addEventListener('change', () => {
    if (mode.value !== 'online' && empty(onsiteFee) && !empty(fee)) onsiteFee.value = fee.value;
    if (mode.value !== 'onsite' && empty(fee) && !empty(onsiteFee)) fee.value = onsiteFee.value;
    clamp();
  });
  // 「オンライン決済と現地払い」：現地払いはオンライン決済と同じ〜ONSITE_MAX_EXTRA 円高いまで（サーバーでも確かめる）
  const clamp = () => {
    if (!mode || mode.value !== 'both' || empty(fee) || onsiteFee.value === '') return;
    const f = Number(fee.value), o = Number(onsiteFee.value);
    if (o < f) onsiteFee.value = f;
    else if (o > f + ${ONSITE_MAX_EXTRA}) onsiteFee.value = f + ${ONSITE_MAX_EXTRA};
  };
  const empty = (el) => !(Number(el.value) > 0);
  if (mode && fee && onsiteFee) { fee.addEventListener('change', clamp); onsiteFee.addEventListener('change', clamp); }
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
