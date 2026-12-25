// 「予約する」の画面の小さな動き：住所を押したら地図アプリを選ぶシートを出す。施設の追加で Google から施設名・住所・最寄駅を入れる。
// JS がなくても使える（住所は Googleマップを開くリンク、施設は手で入れる）。

import { jpHolidays, dayKind, labelFits, parsePrice, calcCourt, matchFacility } from './court-price.js';

/** 近くを探すときの距離（km） */
export const NEAR_KM = 10;

/** 中身から作る短い印。/reserve.js?v=この印 で読み込むので、中身が変われば古いものは使われない */
const hash = (s) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
};

export const RESERVE_JS = `(() => {
  // ---- Google の読み込み（キーがあるときだけ。1回だけ読む） ----
  let lib = null;
  const load = (key) => lib || (lib = new Promise((resolve, reject) => {
    window.__spolynksMaps = () => google.maps.importLibrary('places').then(resolve, reject);
    const sc = document.createElement('script');
    sc.src = 'https://maps.googleapis.com/maps/api/js?key=' + encodeURIComponent(key) + '&loading=async&language=ja&region=JP&callback=__spolynksMaps';
    sc.async = true; sc.onerror = reject;
    document.head.appendChild(sc);
  }));
  const STATION_TYPES = ['train_station', 'subway_station', 'light_rail_station'];
  // 入れると Google の候補を出す欄。選んだら onChoose(候補) を呼ぶ
  const autocomplete = (input, list, key, { types, onChoose }) => {
    let token = null, seq = 0, items = [], active = -1, st;
    const close = () => { list.hidden = true; list.textContent = ''; items = []; active = -1; input.setAttribute('aria-expanded', 'false'); };
    const mark = () => [...list.querySelectorAll('button')].forEach((b, i) => b.setAttribute('aria-selected', String(i === active)));
    const choose = (i) => { const p = items[i]; if (!p) return false; close(); token = null; onChoose(p); return true; };
    input.addEventListener('input', () => {
      clearTimeout(st);
      const v = input.value.trim();
      if (v.length < 2) { close(); return; }
      st = setTimeout(async () => {
        const my = ++seq;
        try {
          const { AutocompleteSuggestion, AutocompleteSessionToken } = await load(key);
          token = token || new AutocompleteSessionToken();
          const req = { input: v, sessionToken: token, language: 'ja', region: 'jp', includedRegionCodes: ['jp'] };
          if (types) req.includedPrimaryTypes = types;
          const { suggestions } = await AutocompleteSuggestion.fetchAutocompleteSuggestions(req);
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
            list.hidden = false; input.setAttribute('aria-expanded', 'true'); active = -1;
          } else close();
        } catch (e) { close(); }
      }, 250);
    });
    input.addEventListener('keydown', (ev) => {
      if (list.hidden) return;
      if (ev.key === 'ArrowDown') { ev.preventDefault(); active = Math.min(active + 1, items.length - 1); mark(); }
      else if (ev.key === 'ArrowUp') { ev.preventDefault(); active = Math.max(active - 1, 0); mark(); }
      else if (ev.key === 'Enter') { ev.preventDefault(); ev.stopPropagation(); choose(active < 0 ? 0 : active); }
      else if (ev.key === 'Escape') close();
    });
    input.addEventListener('blur', () => setTimeout(close, 150));
    return { first: () => choose(0), open: () => !list.hidden && items.length > 0 };
  };
  const latOf = (l) => (typeof l.lat === 'function' ? l.lat() : l.lat);
  const lngOf = (l) => (typeof l.lng === 'function' ? l.lng() : l.lng);
  // まっすぐの距離から徒歩の分数を見積もる（道なりは少し長いので 1.25 倍、分速 80m）
  const walkMin = (a, b) => {
    const r = (x) => x * Math.PI / 180, R = 6371000;
    const dLat = r(latOf(b) - latOf(a)), dLng = r(lngOf(b) - lngOf(a));
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(latOf(a))) * Math.cos(r(latOf(b))) * Math.sin(dLng / 2) ** 2;
    return Math.max(1, Math.round(2 * R * Math.asin(Math.sqrt(h)) * 1.25 / 80));
  };
  const stationText = (name, from, at) => { name = String(name || '').trim(); return (name.endsWith('駅') ? name : name + '駅') + (from && at ? ' 徒歩約' + walkMin(from, at) + '分' : ''); };
  // 文字から位置を1つ探す（施設名・住所・地名）
  const findPlace = async (key, text) => {
    const { Place } = await load(key);
    const { places } = await Place.searchByText({ textQuery: text, fields: ['location', 'displayName'], language: 'ja', region: 'jp', maxResultCount: 1 });
    return places && places[0] && places[0].location ? places[0] : null;
  };

  // ---- 住所 → 下から出るシート（選ぶかキャンセルするまで、ほかは操作できない） ----
  document.querySelectorAll('[data-sheet]').forEach((a) => {
    const d = document.getElementById(a.dataset.sheet);
    if (!d || !d.showModal) return;
    a.addEventListener('click', (ev) => { ev.preventDefault(); d.showModal(); });
    d.addEventListener('click', (ev) => { if (ev.target === d) d.close(); });
    d.querySelectorAll('a').forEach((l) => l.addEventListener('click', () => setTimeout(() => d.close(), 0)));
  });

  // ---- 一覧：1つの欄で探す。登録した施設名の候補と、Google の駅名・地名の候補を出す。
  //      施設を選んだらその施設、駅名・地名を選んだら近く（10km）。現在地からも ----
  const rf = document.getElementById('rv-form');
  if (rf) {
    const box = rf.querySelector('[data-where]'), wl = rf.querySelector('[data-where-list]');
    const lat = rf.querySelector('[data-lat]'), lng = rf.querySelector('[data-lng]');
    const key = box.dataset.mapsKey, names = JSON.parse(box.dataset.names || '[]');
    const norm = (x) => String(x || '').normalize('NFKC').toLowerCase();
    const mine = (v) => { const w = norm(v).split(/\\s+/).filter(Boolean); return names.filter((n) => w.every((x) => norm(n).includes(x))); };
    const go = (la, ln, label) => { lat.value = la.toFixed(5); lng.value = ln.toFixed(5); if (label) box.value = label; rf.submit(); };
    const asText = (label) => { if (label != null) box.value = label; lat.value = ''; lng.value = ''; rf.submit(); };
    let items = [], active = -1, seq = 0, token = null, st;
    const close = () => { wl.hidden = true; wl.textContent = ''; items = []; active = -1; box.setAttribute('aria-expanded', 'false'); };
    const mark = () => [...wl.querySelectorAll('button')].forEach((b, i) => b.setAttribute('aria-selected', String(i === active)));
    const pick = async (it) => {
      close();
      if (it.name) return asText(it.name);
      const label = (it.p.mainText || it.p.text).toString();
      box.value = label;
      try { const place = it.p.toPlace(); await place.fetchFields({ fields: ['location'] }); if (place.location) return go(latOf(place.location), lngOf(place.location), label); } catch (e) {}
      asText();
    };
    const render = () => {
      wl.textContent = '';
      items.forEach((it, i) => {
        const b = document.createElement('button');
        b.type = 'button'; b.setAttribute('role', 'option');
        if (it.name) b.className = 'mine';
        const m = document.createElement('b'); m.textContent = it.name || (it.p.mainText || it.p.text).toString();
        const sm = document.createElement('small'); sm.textContent = it.name ? '登録済みの施設' : (it.p.secondaryText ? it.p.secondaryText.toString() + '　から近く${NEAR_KM}km' : '近く${NEAR_KM}km');
        b.append(m, sm);
        b.addEventListener('mousedown', (ev) => ev.preventDefault());
        b.addEventListener('click', () => pick(items[i]));
        wl.appendChild(b);
      });
      if (items.some((it) => it.p)) { const by = document.createElement('div'); by.className = 'by'; by.textContent = 'Powered by Google'; wl.appendChild(by); }
      wl.hidden = !items.length; box.setAttribute('aria-expanded', String(items.length > 0)); active = -1;
    };
    box.addEventListener('input', () => {
      lat.value = ''; lng.value = '';
      clearTimeout(st);
      const v = box.value.trim();
      if (!v) { close(); return; }
      const local = mine(v).slice(0, 3).map((name) => ({ name }));
      items = local; render();
      if (!key || v.length < 2) return;
      st = setTimeout(async () => {
        const my = ++seq;
        try {
          const { AutocompleteSuggestion, AutocompleteSessionToken } = await load(key);
          token = token || new AutocompleteSessionToken();
          const { suggestions } = await AutocompleteSuggestion.fetchAutocompleteSuggestions({ input: v, sessionToken: token, language: 'ja', region: 'jp', includedRegionCodes: ['jp'] });
          if (my !== seq) return;
          items = local.concat(suggestions.map((x) => x.placePrediction).filter(Boolean).slice(0, 5 - local.length).map((p) => ({ p })));
          render();
        } catch (e) {}
      }, 250);
    });
    box.addEventListener('keydown', (ev) => {
      if (wl.hidden) return;
      if (ev.key === 'ArrowDown') { ev.preventDefault(); active = Math.min(active + 1, items.length - 1); mark(); }
      else if (ev.key === 'ArrowUp') { ev.preventDefault(); active = Math.max(active - 1, 0); mark(); }
      else if (ev.key === 'Enter' && active >= 0) { ev.preventDefault(); pick(items[active]); }
      else if (ev.key === 'Escape') close();
    });
    box.addEventListener('blur', () => setTimeout(close, 150));
    // 候補を選ばずに検索：登録した施設に当たる文字ならそのまま。当たらなければ Google で場所を探して近く（10km）
    rf.addEventListener('submit', async (ev) => {
      const v = box.value.trim();
      if (!key || !v || lat.value || mine(v).length) return;
      ev.preventDefault();
      close();
      try { const p = await findPlace(key, v); if (p) return go(latOf(p.location), lngOf(p.location)); } catch (e) {}
      rf.submit();
    });
    const here = rf.querySelector('[data-here]');
    if (!navigator.geolocation) here.hidden = true;
    else here.addEventListener('click', () => {
      here.textContent = '取得中…';
      navigator.geolocation.getCurrentPosition(
        (pos) => go(pos.coords.latitude, pos.coords.longitude, '現在地'),
        () => { here.textContent = '現在地'; alert('現在地を取得できませんでした。位置情報の利用を許可してください。'); },
        { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 },
      );
    });
  }

  // ---- 施設の一覧：位置が未設定の施設を Google からまとめて設定 ----
  const bulk = document.querySelector('[data-geo-bulk]');
  if (bulk) {
    const run = bulk.querySelector('[data-geo-run]'), msg = bulk.querySelector('[data-geo-msg]');
    run.addEventListener('click', async () => {
      run.disabled = true;
      const items = JSON.parse(bulk.dataset.items || '[]'), body = new URLSearchParams(), miss = [];
      for (const [i, it] of items.entries()) {
        msg.textContent = '探しています… ' + (i + 1) + '/' + items.length;
        try {
          const p = await findPlace(bulk.dataset.mapsKey, it.q);
          if (p) { body.append('id', it.id); body.append('lat', latOf(p.location)); body.append('lng', lngOf(p.location)); } else miss.push(it.q);
        } catch (e) { miss.push(it.q); }
      }
      try {
        const r = await fetch('/admin/facilities/locations', { method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
        const j = await r.json();
        msg.textContent = j.updated + '件の位置を設定しました。' + (miss.length ? '見つからなかった施設：' + miss.join('、') : '');
        if (!miss.length) setTimeout(() => location.reload(), 1200);
      } catch (e) { msg.textContent = '保存できませんでした。もう一度お試しください。'; }
      run.disabled = false;
    });
  }

  // ---- コートの予約の記録：使うイベントを選ぶと日付・時間・施設を入れる。金額は施設の料金と時間・面数から計算して入れる ----
  // 下の関数はサーバーの関数の中身をそのまま埋めこむ。公開のときの組み立て（wrangler）が関数に __name(...) を足すので、ここで何もしないものを用意する
  var __name = (fn) => fn;
  ${jpHolidays.toString()}
  ${dayKind.toString()}
  ${labelFits.toString()}
  ${parsePrice.toString()}
  ${calcCourt.toString()}
  ${matchFacility.toString()}
  const bf = document.getElementById('booking-form');
  if (bf) {
    const fac = JSON.parse(bf.dataset.facilities || '[]');
    const $ = (n) => bf.querySelector('[name=' + n + ']');
    const amount = $('amount_yen'), hint = bf.querySelector('[data-calc]'), use = bf.querySelector('[data-calc-use]');
    const typeSel = $('court_type'), typeRow = typeSel.closest('.fld');
    const KIND = { weekday: '平日', sat: '土曜', sun: '日曜', holiday: '祝日' };
    const hhmm = (n) => Math.floor(n / 60) + ':' + String(n % 60).padStart(2, '0');
    const yen = (n) => n.toLocaleString('ja-JP') + '円';
    const hours = (m) => (Math.round((m / 60) * 100) / 100) + '時間';
    let last = null, manual = false;
    const curFac = () => fac.find((f) => f.id === $('facility').value);
    const fillTypes = () => {
      const f = curFac();
      const types = f ? parsePrice(f.price).map((g) => g.type) : [];
      const keep = typeSel.value;
      typeSel.textContent = '';
      types.forEach((t) => typeSel.add(new Option(t || 'ふつう', t)));
      if (types.includes(keep)) typeSel.value = keep;
      typeRow.hidden = types.length < 2;
    };
    const setSel = (sel, v) => {
      if (![...sel.options].some((o) => o.value === v)) sel.add(new Option(v, v));
      sel.value = v;
    };
    const show = () => {
      use.hidden = true;
      if (!last) { hint.hidden = false; hint.classList.remove('err'); hint.textContent = $('facility').value === 'other' ? '登録にない施設は、金額を入れてください' : '施設を選ぶと金額を計算します'; return; }
      hint.hidden = false;
      hint.classList.toggle('err', !!last.error);
      // 計算できないとき、自動で入れた金額は消す（前の計算のままにしない）
      if (last.error) { hint.textContent = last.error; if (!manual) amount.value = ''; return; }
      const d = $('date').value;
      const lines = last.parts.map((p) => p.label + '（' + hhmm(p.from) + '〜' + hhmm(p.to) + '）' + yen(p.yen) + ' × ' + hours(p.to - p.from));
      hint.textContent = Number(d.slice(5, 7)) + '月' + Number(d.slice(8, 10)) + '日は' + KIND[last.kind] + (last.type ? '・' + last.type : '') + '\\n' + lines.join('\\n') + (last.courts > 1 ? '\\n× ' + last.courts + '面' : '') + '\\n＝ ' + yen(last.amount);
      if (!manual) amount.value = String(last.amount);
      else if (Number(amount.value) !== last.amount) { use.textContent = yen(last.amount) + 'にする'; use.hidden = false; }
    };
    const calc = () => {
      const f = curFac();
      last = f ? calcCourt(f.price, { date: $('date').value, start: $('start_time').value, end: $('end_time').value, type: typeSel.value, courts: $('courts').value }) : null;
      show();
    };
    amount.addEventListener('input', () => { manual = amount.value.trim() !== ''; show(); });
    use.addEventListener('click', () => { manual = false; show(); });
    ['facility', 'date', 'start_time', 'end_time', 'court_type', 'courts'].forEach((n) => $(n).addEventListener('change', () => { if (n === 'facility') fillTypes(); calc(); }));
    $('event_id').addEventListener('change', () => {
      const o = $('event_id').selectedOptions[0];
      if (!o || !o.value) return;
      if (o.dataset.date) $('date').value = o.dataset.date;
      if (o.dataset.start) setSel($('start_time'), o.dataset.start);
      setSel($('end_time'), o.dataset.end || '');
      const f = matchFacility(o.dataset.venue, fac);
      if (f) { $('facility').value = f.id; fillTypes(); }
      calc();
    });
    // 開いたとき：金額が空なら計算して入れる。入っていて計算と違うなら、手で入れた金額として残す
    fillTypes();
    const f0 = curFac();
    last = f0 ? calcCourt(f0.price, { date: $('date').value, start: $('start_time').value, end: $('end_time').value, type: typeSel.value, courts: $('courts').value }) : null;
    manual = amount.value.trim() !== '' && !(last && !last.error && Number(amount.value) === last.amount);
    show();
  }

  // ---- 施設の追加・編集 ----
  const f = document.getElementById('facility-form');
  if (!f) return;
  const q = (s) => f.querySelector(s);
  // 欄で Enter を押しても送信しない（入れる順番は自由）
  f.addEventListener('keydown', (ev) => {
    const el = ev.target;
    if (ev.key === 'Enter' && el.tagName === 'INPUT' && !['submit', 'button', 'checkbox', 'radio'].includes(el.type) && !ev.defaultPrevented) { ev.preventDefault(); el.blur(); }
  });
  // 保存のとき、足りない必須の欄をまとめて赤くして知らせる（サーバーでも確かめる）
  const err = q('[data-form-err]'), sportsBox = q('[data-sports]');
  const rowOf = (el) => el.closest('.fld, .box') || el;
  const hasSport = () => [...f.querySelectorAll('[name=sports]')].some((c) => c.checked) || q('[name=sport_other]').value.trim() !== '';
  f.addEventListener('submit', (ev) => {
    f.querySelectorAll('.missing').forEach((r) => r.classList.remove('missing'));
    const bad = [...f.querySelectorAll('[required]')].filter((el) => !el.validity.valid);
    const names = bad.map((el) => el.getAttribute('aria-label'));
    if (!hasSport()) names.push('対象スポーツ');
    if (!names.length) { err.hidden = true; return; }
    ev.preventDefault();
    bad.forEach((el) => rowOf(el).classList.add('missing'));
    if (!hasSport()) sportsBox.classList.add('missing');
    const urlBad = bad.some((el) => el.name === 'url' && el.value.trim());
    err.textContent = urlBad && names.length === 1 ? '予約ページの URL は https:// から始まる形で入れてください。' : '赤い欄を入れてください：' + names.join('・');
    err.hidden = false;
    (bad[0] ? rowOf(bad[0]) : sportsBox).scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  f.addEventListener('input', (ev) => { if (ev.target.validity && ev.target.validity.valid) rowOf(ev.target).classList.remove('missing'); if (hasSport()) sportsBox.classList.remove('missing'); });
  f.addEventListener('change', () => { if (hasSport()) sportsBox.classList.remove('missing'); });

  const key = f.dataset.mapsKey;
  if (!key) return;
  const name = q('[name=name]'), addr = q('[name=address]'), station = q('[name=station]');
  const lat = q('[data-lat]'), lng = q('[data-lng]'), geo = q('[data-geo]'), msg = q('[data-fmsg]');
  const say = (t) => { msg.textContent = t; msg.hidden = !t; };
  let stale = false; // 住所を手で直した（位置を探し直す）
  const setPos = (l) => {
    lat.value = latOf(l); lng.value = lngOf(l); stale = false;
    geo.textContent = '位置：設定済み（駅名や地名で近くを探したときに出ます）'; geo.classList.add('ok');
  };
  const here = () => (lat.value && lng.value ? { lat: Number(lat.value), lng: Number(lng.value) } : null);
  const cleanAddr = (s) => String(s || '').replace(/^日本、\\s*/, '').replace(/^〒?\\d{3}-?\\d{4}\\s*/, '');
  const nearestStation = async (at) => {
    const { Place, SearchNearbyRankPreference } = await load(key);
    const { places: found } = await Place.searchNearby({
      fields: ['displayName', 'location'], locationRestriction: { center: at, radius: 2000 },
      includedPrimaryTypes: STATION_TYPES, maxResultCount: 5, rankPreference: SearchNearbyRankPreference.DISTANCE, language: 'ja', region: 'jp',
    });
    const s = found && found[0];
    return s && s.location ? stationText(s.displayName, at, s.location) : '';
  };
  // 施設名・住所の候補を選んだら：正式名称・住所・位置・最寄駅を入れる
  const fromPlace = async (p, { setName }) => {
    say('読み込み中…');
    try {
      const place = p.toPlace();
      await place.fetchFields({ fields: ['displayName', 'formattedAddress', 'location'] });
      if (setName && place.displayName) name.value = place.displayName;
      if (place.formattedAddress) addr.value = cleanAddr(place.formattedAddress);
      let st = '';
      if (place.location) { setPos(place.location); try { st = await nearestStation(place.location); } catch (e) {} }
      if (st) station.value = st;
      rowOf(name).classList.remove('missing');
      say((setName ? '施設名・' : '') + '住所' + (st ? '・最寄駅' : '') + 'を Google から入れました。違うところは直せます。' + (st ? '徒歩の分数は目安です。' : '近くの駅は見つからなかったので、最寄駅は手で入れてください。'));
    } catch (e) { say('Google から読み込めませんでした。手で入れてください。'); }
  };
  autocomplete(name, q('[data-ac-list=name]'), key, { onChoose: (p) => { name.value = (p.mainText || p.text).toString(); fromPlace(p, { setName: true }); } });
  autocomplete(addr, q('[data-ac-list=address]'), key, { onChoose: (p) => { addr.value = p.text.toString(); fromPlace(p, { setName: false }); } });
  autocomplete(station, q('[data-ac-list=station]'), key, {
    types: STATION_TYPES,
    onChoose: async (p) => {
      station.value = stationText((p.mainText || p.text).toString());
      try {
        const place = p.toPlace(); await place.fetchFields({ fields: ['displayName', 'location'] });
        station.value = stationText(place.displayName || (p.mainText || p.text).toString(), here(), place.location);
      } catch (e) {}
    },
  });
  addr.addEventListener('input', () => { stale = true; });
  // 住所を手で入れた・直したときは、保存の前に位置を探し直す
  f.addEventListener('submit', async (ev) => {
    if (ev.defaultPrevented || !addr.value.trim() || (!stale && lat.value)) return;
    ev.preventDefault();
    say('位置を探しています…');
    try { const p = await findPlace(key, [name.value, addr.value].filter(Boolean).join(' ')); if (p) setPos(p.location); else { lat.value = ''; lng.value = ''; } } catch (e) {}
    HTMLFormElement.prototype.submit.call(f);
  });
})();`;

export const RESERVE_VERSION = hash(RESERVE_JS);
