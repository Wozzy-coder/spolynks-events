// 「予約する」の画面の小さな動き：住所を押したら地図アプリを選ぶシートを出す。施設の追加で Google から施設名・住所・最寄駅を入れる。
// JS がなくても使える（住所は Googleマップを開くリンク、施設は手で入れる）。

/** 中身から作る短い印。/reserve.js?v=この印 で読み込むので、中身が変われば古いものは使われない */
const hash = (s) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
};

export const RESERVE_JS = `(() => {
  // 住所 → 下から出るシート（選ぶかキャンセルするまで、ほかは操作できない）
  document.querySelectorAll('[data-sheet]').forEach((a) => {
    const d = document.getElementById(a.dataset.sheet);
    if (!d || !d.showModal) return;
    a.addEventListener('click', (ev) => { ev.preventDefault(); d.showModal(); });
    d.addEventListener('click', (ev) => { if (ev.target === d) d.close(); });
    d.querySelectorAll('a').forEach((l) => l.addEventListener('click', () => setTimeout(() => d.close(), 0)));
  });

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

  // Google で施設を探す（GOOGLE_MAPS_API_KEY があるときだけ）
  const loc = q('[data-fsearch]'), list = q('[data-flist]'), msg = q('[data-fmsg]');
  if (!loc) return;
  const key = loc.dataset.mapsKey;
  let lib = null, token = null, seq = 0, items = [], active = -1, st;
  const load = () => lib || (lib = new Promise((resolve, reject) => {
    window.__spolynksMaps = () => google.maps.importLibrary('places').then(resolve, reject);
    const sc = document.createElement('script');
    sc.src = 'https://maps.googleapis.com/maps/api/js?key=' + encodeURIComponent(key) + '&loading=async&language=ja&region=JP&callback=__spolynksMaps';
    sc.async = true; sc.onerror = reject;
    document.head.appendChild(sc);
  }));
  const say = (t) => { msg.textContent = t; msg.hidden = !t; };
  const close = () => { list.hidden = true; list.textContent = ''; items = []; active = -1; loc.setAttribute('aria-expanded', 'false'); };
  const mark = () => [...list.querySelectorAll('button')].forEach((b, i) => b.setAttribute('aria-selected', String(i === active)));
  // 住所の頭の「日本、」と郵便番号は省く
  const cleanAddr = (s) => String(s || '').replace(/^日本、\\s*/, '').replace(/^〒?\\d{3}-?\\d{4}\\s*/, '');
  // まっすぐの距離から徒歩の分数を見積もる（道なりは少し長いので 1.25 倍、分速 80m）
  const walkMin = (a, b) => {
    const r = (x) => x * Math.PI / 180, R = 6371000;
    const dLat = r(b.lat() - a.lat()), dLng = r(b.lng() - a.lng());
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat())) * Math.cos(r(b.lat())) * Math.sin(dLng / 2) ** 2;
    return Math.max(1, Math.round(2 * R * Math.asin(Math.sqrt(h)) * 1.25 / 80));
  };
  const nearestStation = async (places, at) => {
    const { Place, SearchNearbyRankPreference } = places;
    const { places: found } = await Place.searchNearby({
      fields: ['displayName', 'location'],
      locationRestriction: { center: at, radius: 2000 },
      includedPrimaryTypes: ['train_station', 'subway_station', 'light_rail_station'],
      maxResultCount: 5,
      rankPreference: SearchNearbyRankPreference.DISTANCE,
      language: 'ja', region: 'jp',
    });
    const s = found && found[0];
    if (!s || !s.location) return '';
    const name = String(s.displayName || '').trim();
    return (name.endsWith('駅') ? name : name + '駅') + ' 徒歩約' + walkMin(at, s.location) + '分';
  };
  const choose = async (i) => {
    const p = items[i]; if (!p) return;
    close();
    loc.value = (p.mainText || p.text).toString();
    say('読み込み中…');
    try {
      const places = await load();
      const place = p.toPlace();
      await place.fetchFields({ fields: ['displayName', 'formattedAddress', 'location'] });
      token = null; // 選んだら1回の検索が終わり
      if (place.displayName) q('[name=name]').value = place.displayName;
      if (place.formattedAddress) q('[name=address]').value = cleanAddr(place.formattedAddress);
      let station = '';
      if (place.location) { try { station = await nearestStation(places, place.location); } catch (e) {} }
      q('[name=station]').value = station;
      f.querySelectorAll('.missing').forEach((r) => { if (r.querySelector('[name=name]')) r.classList.remove('missing'); });
      say(station ? 'Google から施設名・住所・最寄駅を入れました。違うところは直せます。徒歩の分数は目安です。' : 'Google から施設名と住所を入れました。近くの駅は見つからなかったので、最寄駅は手で入れてください。');
    } catch (e) { say('Google から読み込めませんでした。手で入れてください。'); }
  };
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
})();`;

export const RESERVE_VERSION = hash(RESERVE_JS);
