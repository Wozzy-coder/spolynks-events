// イベント作成画面の小さな動き（場所を入れると地図を出す、状態の色を変える）。JS がなくても送信はできる。
export const ADMIN_FORM_JS = `(() => {
  const f = document.getElementById('event-form');
  if (!f) return;
  const q = (s) => f.querySelector(s);
  const loc = q('[data-location]'), map = q('[data-map]'), frame = q('[data-map-frame]');
  const g = q('[data-map-google]'), a = q('[data-map-apple]');
  let t;
  const update = () => {
    const v = loc.value.trim();
    if (!v) { map.classList.remove('on'); return; }
    const e = encodeURIComponent(v);
    frame.src = 'https://www.google.com/maps?q=' + e + '&output=embed';
    g.href = 'https://www.google.com/maps/search/?api=1&query=' + e;
    a.href = 'https://maps.apple.com/?q=' + e;
    map.classList.add('on');
  };
  loc.addEventListener('input', () => { clearTimeout(t); t = setTimeout(update, 700); });
  loc.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); clearTimeout(t); update(); } });
  // タイトルを内容に合わせて伸ばす（field-sizing が使えないブラウザ向け）
  const ta = q('[data-autogrow]');
  const grow = () => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; };
  ta.addEventListener('input', grow); grow(); window.addEventListener('load', grow); window.addEventListener('resize', grow); if (document.fonts) document.fonts.ready.then(grow);
  ta.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') ev.preventDefault(); });
  const pill = q('[data-pill]');
  pill.addEventListener('change', () => { pill.className = 'pill st-' + pill.value; });
  const st = q('[name=start_time]'), en = q('[name=end_time]');
  st.addEventListener('change', () => {
    if (!st.value) return;
    if (!en.value || en.value <= st.value) {
      const [h, m] = st.value.split(':').map(Number);
      const nh = Math.min(h + 2, 23);
      en.value = String(nh).padStart(2, '0') + ':' + String(nh === 23 && h + 2 > 23 ? 59 : m).padStart(2, '0');
    }
  });
})();`;
