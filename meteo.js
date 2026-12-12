/* Meteo sloj: WRF prognoza s meteo.uniri.hr preko karte.
 *
 * Slike su gotovi grafovi (osi, naslov, legenda). Iz osi na slikama izmjereno je
 * koje pikselu odgovara koja koordinata, pa se iz slike izreže samo polje prognoze
 * i postavi na kartu. Ako se na serveru promijeni domena ili izgled slika, treba
 * promijeniti samo GEO ispod.
 *
 *   x0,lon0 : piksel x i geografska dužina jedne crtice na donjoj osi
 *   kx      : piksela po stupnju dužine
 *   y0,lat0 : piksel y i geografska širina jedne crtice na lijevoj osi
 *   ky      : piksela po stupnju širine
 *   frame   : okvir polja prognoze u pikselima [lijevo, gore, desno, dolje]
 *   legendY : od kojeg piksela y počinje legenda (do dna slike)
 */
'use strict';

const METEO_BASE = 'https://meteo.uniri.hr/';
const GEO = {
  wide:   { x0: 119, lon0: 13.0, kx: 194.4, y0: 141, lat0: 46.0, ky: 270.0, frame: [86, 138, 697, 681], legendY: 735 },
  narrow: { x0: 177, lon0: 13.5, kx: 302.0, y0: 196, lat0: 45.5, ky: 422.67, frame: [87, 136, 713, 680], legendY: 735 },
};
const METEO_CATS = [
  { id: 'WIND', label: 'Vjetar', geo: 'narrow' },
  { id: 'GUST', label: 'Udari', geo: 'narrow' },
  { id: 'RAIN', label: 'Kiša', geo: 'wide' },
  { id: 'CLOUD', label: 'Oblaci', geo: 'wide' },
  { id: 'TEMP', label: 'Temp', geo: 'wide' },
];
const STRIPS = 8; // traka po visini: ispravlja razliku između projekcije slike i karte

const meteo = {
  on: false, cat: store.get('meteoCat', 'WIND'), slides: [], idx: 0, generated: null,
  overlays: [], index: {}, stale: false, playing: null, size: null, loadToken: 0,
  opacity: store.get('meteoOpacity', 0.75),
};

/* ---------- sloj na karti ---------- */
const meteoPane = map.createPane('meteo');
meteoPane.style.zIndex = 350;           // iznad podloge i staza, ispod GPX trasa i GPS-a
meteoPane.style.mixBlendMode = 'multiply'; // bijela postaje prozirna, teren se vidi kroz boje
meteoPane.style.pointerEvents = 'none';
meteoPane.style.opacity = meteo.opacity;

const merc = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
const imerc = (m) => (Math.atan(Math.exp(m)) * 360) / Math.PI - 90;

function stripLayout(g, W, H) {
  const lat = (y) => g.lat0 - (y - g.y0) / g.ky;
  const lon = (x) => g.lon0 + (x - g.x0) / g.kx;
  const [l, t, r, b] = [g.frame[0] + 1, g.frame[1] + 1, g.frame[2], g.frame[3]];
  const west = lon(0), east = lon(W), out = [];
  for (let i = 0; i < STRIPS; i++) {
    const ya = t + ((b - t) * i) / STRIPS, yb = t + ((b - t) * (i + 1)) / STRIPS;
    const Ma = merc(lat(ya)), Mb = merc(lat(yb)), s = (Mb - Ma) / (yb - ya);
    const top = imerc(Ma - s * ya), bot = imerc(Ma + s * (H - ya));
    const pct = (v, d) => `${((100 * v) / d).toFixed(4)}%`;
    out.push({
      bounds: [[bot, west], [top, east]],
      clip: `inset(${pct(Math.max(0, ya - 0.6), H)} ${pct(W - r, W)} ${pct(Math.max(0, H - yb - 0.6), H)} ${pct(l, W)})`,
    });
  }
  return out;
}
function clearOverlays() { meteo.overlays.forEach((o) => map.removeLayer(o)); meteo.overlays = []; meteo.size = null; }
function showImage(url, W, H) {
  const g = GEO[METEO_CATS.find((c) => c.id === meteo.cat).geo];
  const key = `${meteo.cat}:${W}x${H}`;
  if (meteo.size !== key) {
    clearOverlays();
    meteo.overlays = stripLayout(g, W, H).map((s) => {
      const o = L.imageOverlay(url, s.bounds, { pane: 'meteo', interactive: false }).addTo(map);
      o.getElement().style.clipPath = s.clip;
      return o;
    });
    meteo.size = key;
  } else meteo.overlays.forEach((o) => o.setUrl(url));
  // legenda: donji dio iste slike
  const lg = $('#meteo-legend');
  lg.style.paddingBottom = `${(100 * (H - g.legendY)) / W}%`;
  const img = lg.querySelector('img'); img.src = url; img.style.marginTop = `-${(100 * g.legendY) / W}%`;
}

/* ---------- podaci (popis slika) ---------- */
function mirrorUrls(cat) {
  const urls = [`${METEO_BASE}data/${cat}.json`, `meteo/${cat}.json`];
  if (location.hostname.endsWith('.github.io')) {
    const user = location.hostname.split('.')[0];
    const repo = location.pathname.split('/')[1] || `${user}.github.io`;
    urls.push(`https://raw.githubusercontent.com/${user}/${repo}/main/meteo/${cat}.json`);
  }
  return urls;
}
const genTime = (g) => { const t = Date.parse(String(g || '').replace(' UTC', 'Z').replace(' ', 'T')); return isNaN(t) ? 0 : t; };
async function fetchIndex(u) {
  try {
    const r = await fetch(`${u}${u.includes('?') ? '&' : '?'}v=${Date.now()}`, { cache: 'no-store' });
    if (!r.ok) return null;
    const data = await r.json();
    return Array.isArray(data.slides) ? data : null;
  } catch { return null; } // CORS, mreža ili neispravan JSON
}
// Pita sve izvore odjednom i uzima najsvježiji popis (prema polju "generated").
async function loadIndex(cat) {
  const c = meteo.index[cat];
  if (c && Date.now() - c.at < 10 * 60 * 1000) return c.data;
  const all = (await Promise.all(mirrorUrls(cat).map(fetchIndex))).filter(Boolean);
  if (!all.length) return null;
  const data = all.reduce((a, b) => (genTime(b.generated) > genTime(a.generated) ? b : a));
  meteo.index[cat] = { at: Date.now(), data };
  return data;
}
const slideTime = (f) => {
  const m = f.match(/(\d{4})-(\d\d)-(\d\d)_(\d\d)-(\d\d)-(\d\d)\.png$/);
  return m ? Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : NaN;
};
const DAYS = ['ned', 'pon', 'uto', 'sri', 'čet', 'pet', 'sub'];
const fmtTime = (t) => { const d = new Date(t); return `${DAYS[d.getDay()]} ${d.getDate()}.${d.getMonth() + 1}. ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

/* ---------- prikaz ---------- */
function setMeteoMsg(t) { const m = $('#meteo-msg'); m.textContent = t || ''; m.classList.toggle('hidden', !t); }
async function loadCat(cat) {
  meteo.cat = cat; store.set('meteoCat', cat);
  document.querySelectorAll('#meteo-cats button').forEach((b) => b.classList.toggle('active', b.dataset.c === cat));
  stopPlay(); clearOverlays();
  if (!navigator.onLine) { setMeteoMsg('Prognoza treba internet.'); return; }
  setMeteoMsg('Učitavam prognozu…');
  const data = await loadIndex(cat);
  if (meteo.cat !== cat) return;
  if (!data) { setMeteoMsg('Ne mogu dohvatiti popis prognoza s meteo.uniri.hr.'); meteo.slides = []; updateSlider(); return; }
  meteo.slides = data.slides.map((s) => ({ url: METEO_BASE + s.file, t: slideTime(s.file) })).filter((s) => !isNaN(s.t)).sort((a, b) => a.t - b.t);
  meteo.generated = data.generated;
  if (!meteo.slides.length) { setMeteoMsg('Za ovaj prikaz trenutno nema prognoze.'); updateSlider(); return; }
  const now = Date.now();
  let best = 0;
  meteo.slides.forEach((s, i) => { if (Math.abs(s.t - now) < Math.abs(meteo.slides[best].t - now)) best = i; });
  const last = meteo.slides[meteo.slides.length - 1].t;
  const gen = genTime(data.generated);
  meteo.stale = gen && now - gen > 12 * 3600e3; // novi popis inače stiže svakih nekoliko sati
  if (meteo.stale) setMeteoMsg(`Popis prognoza je zastario (od ${fmtTime(gen)}). Slike možda više nisu na serveru.`);
  else setMeteoMsg(last < now - 3600e3 ? `Stara prognoza: zadnja slika je za ${fmtTime(last)}.` : '');
  updateSlider();
  showSlide(best);
}
function updateSlider() {
  const s = $('#meteo-slider');
  s.max = Math.max(0, meteo.slides.length - 1); s.disabled = meteo.slides.length < 2;
  $('#meteo-play').disabled = meteo.slides.length < 2;
  if (!meteo.slides.length) $('#meteo-time').textContent = '–';
}
function showSlide(i) {
  if (!meteo.slides.length) return;
  meteo.idx = (i + meteo.slides.length) % meteo.slides.length;
  const s = meteo.slides[meteo.idx], token = ++meteo.loadToken;
  $('#meteo-slider').value = meteo.idx;
  $('#meteo-time').textContent = fmtTime(s.t);
  const img = new Image(); // učitaj pa tek onda zamijeni, da nema treptanja
  img.onload = () => {
    if (token !== meteo.loadToken || !meteo.on) return;
    if ($('#meteo-msg').textContent.startsWith('Slika za')) setMeteoMsg(''); // greška prethodne slike
    showImage(s.url, img.naturalWidth, img.naturalHeight);
    const nx = meteo.slides[(meteo.idx + 1) % meteo.slides.length]; if (nx) new Image().src = nx.url; // unaprijed
  };
  img.onerror = () => {
    if (token !== meteo.loadToken) return;
    const gen = genTime(meteo.generated);
    setMeteoMsg(meteo.stale
      ? `Popis prognoza je zastario (od ${fmtTime(gen)}) i ta slika više nije na serveru. Svjež popis zasad nije dostupan.`
      : `Slika za ${fmtTime(s.t)} se ne može učitati s meteo.uniri.hr.`);
  };
  img.src = s.url;
}
function stopPlay() { if (meteo.playing) { clearInterval(meteo.playing); meteo.playing = null; } $('#meteo-play').textContent = '▶'; }
$('#meteo-play').addEventListener('click', () => {
  if (meteo.playing) return stopPlay();
  $('#meteo-play').textContent = '❚❚';
  meteo.playing = setInterval(() => showSlide(meteo.idx + 1), 1200);
});
$('#meteo-slider').addEventListener('input', (e) => { stopPlay(); showSlide(+e.target.value); });
$('#meteo-prev').addEventListener('click', () => { stopPlay(); showSlide(meteo.idx - 1); });
$('#meteo-next').addEventListener('click', () => { stopPlay(); showSlide(meteo.idx + 1); });
$('#meteo-opacity').value = meteo.opacity;
$('#meteo-opacity').addEventListener('input', (e) => {
  meteo.opacity = +e.target.value; meteoPane.style.opacity = meteo.opacity; store.set('meteoOpacity', meteo.opacity);
});

const catBox = $('#meteo-cats');
for (const c of METEO_CATS) {
  const b = document.createElement('button'); b.textContent = c.label; b.dataset.c = c.id;
  b.addEventListener('click', () => loadCat(c.id)); catBox.appendChild(b);
}

function setMeteo(on) {
  meteo.on = on;
  $('#meteo-bar').classList.toggle('hidden', !on);
  $('#btn-meteo').classList.toggle('active', on);
  document.body.classList.toggle('meteo-on', on);
  if (on) { closeSheets(); if (prof.src) closeProfile(); loadCat(meteo.cat); } else { stopPlay(); clearOverlays(); meteo.loadToken++; }
}
$('#btn-meteo').addEventListener('click', () => setMeteo(!meteo.on));
$('#meteo-close').addEventListener('click', () => setMeteo(false));
addEventListener('online', () => { if (meteo.on) loadCat(meteo.cat); });
