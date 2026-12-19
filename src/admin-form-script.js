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
  // 写真：選んだら画面で縮小（長辺1600px・JPEG）してから送る。D1 に入る大きさにするため。
  const cover = q('[data-cover]'), cin = q('[data-cover-input]'), cimg = q('[data-cover-img]'), rmFlag = q('[data-cover-remove-flag]');
  const shrink = (file) => new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const im = new Image();
    im.onload = () => {
      const max = 1600, r = Math.min(1, max / Math.max(im.naturalWidth, im.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(im.naturalWidth * r); c.height = Math.round(im.naturalHeight * r);
      const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(im, 0, 0, c.width, c.height);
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
