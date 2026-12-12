/* Planinar: offline planinarska karta (Leaflet + OpenTopoMap + Esri + Waymarked Trails) */
'use strict';

const TILE_CACHE = 'tiles-v1';
const $ = (s) => document.querySelector(s);
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { toast('Nema mjesta za spremanje.'); return false; } },
};

/* ---------- izvori karata ---------- */
const SOURCES = {
  topo: {
    url: 'https://tile.opentopomap.org/{z}/{x}/{y}.png', maxNative: 17, kb: 35,
    attr: 'Karta: © <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA), podaci © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  },
  sat: {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', maxNative: 18, kb: 30,
    attr: 'Satelit: © Esri, Maxar, Earthstar Geographics',
  },
  trails: {
    url: 'https://tile.waymarkedtrails.org/hiking/{z}/{x}/{y}.png', maxNative: 18, kb: 6,
    attr: 'Staze: © <a href="https://hiking.waymarkedtrails.org">Waymarked Trails</a>',
  },
};
const tileUrl = (key, z, x, y) => SOURCES[key].url.replace('{z}', z).replace('{x}', x).replace('{y}', y);
const makeLayer = (key, extra = {}) => L.tileLayer(SOURCES[key].url, {
  maxZoom: 19, maxNativeZoom: SOURCES[key].maxNative, crossOrigin: 'anonymous',
  attribution: SOURCES[key].attr, ...extra,
});

/* ---------- karta ---------- */
const view = store.get('view', { c: [45.33, 14.25], z: 10 });
const map = L.map('map', { zoomControl: false, center: view.c, zoom: view.z, attributionControl: true });
L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(map);
map.attributionControl.setPrefix(false);
map.on('moveend', () => store.set('view', { c: [map.getCenter().lat, map.getCenter().lng], z: map.getZoom() }));

const layers = { topo: makeLayer('topo'), sat: makeLayer('sat'), trails: makeLayer('trails', { opacity: 0.9, zIndex: 5 }) };
let settings = store.get('layers', { base: 'topo', trails: true });

function applyLayers() {
  for (const k of ['topo', 'sat']) {
    if (k === settings.base) layers[k].addTo(map); else map.removeLayer(layers[k]);
  }
  if (settings.trails) layers.trails.addTo(map); else map.removeLayer(layers.trails);
  document.querySelector(`input[name=base][value=${settings.base}]`).checked = true;
  $('#ov-trails').checked = settings.trails;
  store.set('layers', settings);
}
document.querySelectorAll('input[name=base]').forEach((r) =>
  r.addEventListener('change', () => { settings.base = r.value; applyLayers(); }));
$('#ov-trails').addEventListener('change', (e) => { settings.trails = e.target.checked; applyLayers(); });
applyLayers();

/* ---------- pomoćne ---------- */
let toastTimer;
function toast(msg, ms = 3000) {
  const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
}
const fmtKm = (m) => (m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(m < 10000 ? 2 : 1)} km`);
const fmtMB = (b) => (b < 1e6 ? `${Math.round(b / 1e3)} kB` : `${(b / 1e6).toFixed(b < 1e8 ? 1 : 0)} MB`);
function haversine(a, b) {
  const R = 6371000, r = Math.PI / 180;
  const dLat = (b[0] - a[0]) * r, dLon = (b[1] - a[1]) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------- ploče ---------- */
const sheets = ['layers', 'offline', 'tracks'];
function openSheet(name) {
  for (const s of sheets) $(`#sheet-${s}`).classList.toggle('hidden', s !== name);
  regionLayer[name === 'offline' ? 'addTo' : 'remove'](map);
  if (name === 'offline') { updateEstimate(); renderRegions(); }
}
function closeSheets() { openSheet(null); }
document.querySelectorAll('.sheet .close').forEach((b) => b.addEventListener('click', closeSheets));
map.on('click', closeSheets);
$('#btn-layers').addEventListener('click', () => openSheet('layers'));
$('#btn-offline').addEventListener('click', () => openSheet('offline'));
$('#btn-tracks').addEventListener('click', () => { renderTracks(); openSheet('tracks'); });

/* ---------- online / offline ---------- */
function netStatus() { $('#netinfo').classList.toggle('hidden', navigator.onLine); }
addEventListener('online', netStatus); addEventListener('offline', netStatus); netStatus();

/* ---------- GPS ---------- */
let watchId = null, follow = false, lastFix = null, compass = null;
const gpsIcon = L.divIcon({ className: '', html: '<div class="gps-dot"><div class="gps-heading hidden"></div></div>', iconSize: [18, 18], iconAnchor: [9, 9] });
const gpsMarker = L.marker([0, 0], { icon: gpsIcon, interactive: false, zIndexOffset: 1000 });
const gpsCircle = L.circle([0, 0], { radius: 1, color: '#2f80ed', weight: 1, fillOpacity: 0.12, interactive: false });

function setLocateBtn() {
  const b = $('#btn-locate');
  b.classList.toggle('on', watchId !== null && !follow);
  b.classList.toggle('follow', watchId !== null && follow);
}
function startGps() {
  if (!('geolocation' in navigator)) { toast('Ovaj preglednik nema GPS.'); return; }
  if (watchId !== null) return;
  watchId = navigator.geolocation.watchPosition(onFix, onGpsError, { enableHighAccuracy: true, maximumAge: 2000, timeout: 30000 });
  store.set('gpsOn', true);
  startCompass();
  setLocateBtn();
}
function stopGps() {
  if (recording) { toast('Prvo zaustavi snimanje trase.'); return; }
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  watchId = null; follow = false; lastFix = null;
  map.removeLayer(gpsMarker); map.removeLayer(gpsCircle);
  $('#gpsinfo').classList.add('hidden');
  store.set('gpsOn', false);
  setLocateBtn();
}
function onFix(pos) {
  const { latitude: lat, longitude: lon, accuracy, heading, speed } = pos.coords;
  // GPS visina je iznad elipsoida WGS84; oduzmi geoid da dobiješ nadmorsku visinu (u HR oko 45 m razlike)
  const altitude = pos.coords.altitude == null ? null : pos.coords.altitude - geoidN(lat, lon);
  const first = !lastFix;
  lastFix = { lat, lon, accuracy, altitude, heading, speed, t: pos.timestamp };
  gpsMarker.setLatLng([lat, lon]).addTo(map);
  gpsCircle.setLatLng([lat, lon]).setRadius(accuracy).addTo(map);
  updateHeading();
  const parts = [`±${Math.round(accuracy)} m`];
  if (altitude != null) parts.push(`${Math.round(altitude)} m n.v.`);
  if (speed != null && speed > 0.5) parts.push(`${(speed * 3.6).toFixed(1)} km/h`);
  const info = $('#gpsinfo'); info.textContent = parts.join(' · '); info.classList.remove('hidden');
  if (follow) map.panTo([lat, lon], { animate: !first });
  if (first && follow) map.setView([lat, lon], Math.max(map.getZoom(), 15));
  if (recording) addRecPoint(lastFix);
}
function onGpsError(err) {
  if (err.code === 1) { toast('GPS nije dopušten. Uključi lokaciju za ovu aplikaciju u postavkama.', 5000); stopGps(); }
  else toast('Čekam GPS signal…');
}
$('#btn-locate').addEventListener('click', () => {
  if (watchId === null) { follow = true; startGps(); }
  else if (!follow) { follow = true; if (lastFix) map.setView([lastFix.lat, lastFix.lon], Math.max(map.getZoom(), 15)); }
  else stopGps();
  setLocateBtn();
});
map.on('dragstart', () => { if (follow) { follow = false; setLocateBtn(); } });

function updateHeading() {
  const el = gpsMarker.getElement()?.querySelector('.gps-heading');
  if (!el) return;
  let h = null;
  if (lastFix && lastFix.heading != null && !isNaN(lastFix.heading) && lastFix.speed > 0.8) h = lastFix.heading;
  else if (compass != null) h = compass;
  el.classList.toggle('hidden', h == null);
  if (h != null) el.style.transform = `rotate(${h}deg)`;
}
function startCompass() {
  const handler = (e) => {
    let h = null;
    if (e.webkitCompassHeading != null) h = e.webkitCompassHeading;
    else if (e.absolute && e.alpha != null) h = (360 - e.alpha) % 360;
    if (h == null) return;
    const so = (screen.orientation && screen.orientation.angle) || 0;
    compass = (h + so) % 360;
    updateHeading();
  };
  if ('ondeviceorientationabsolute' in window) addEventListener('deviceorientationabsolute', handler);
  else addEventListener('deviceorientation', handler);
}
if (store.get('gpsOn', false)) { follow = false; startGps(); }

/* ---------- offline preuzimanje ---------- */
const lon2x = (lon, z) => Math.floor(((lon + 180) / 360) * 2 ** z);
const lat2y = (lat, z) => {
  const r = (Math.max(-85.05, Math.min(85.05, lat)) * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
};
const ZMIN = 8;
function tileRange(b, z) { // b = [[s,w],[n,e]]
  const n = 2 ** z - 1, cl = (v) => Math.max(0, Math.min(n, v));
  return { x0: cl(lon2x(b[0][1], z)), x1: cl(lon2x(b[1][1], z)), y0: cl(lat2y(b[1][0], z)), y1: cl(lat2y(b[0][0], z)) };
}
function* tilesFor(b, zmax, keys) {
  for (const key of keys) {
    const top = Math.min(zmax, SOURCES[key].maxNative);
    for (let z = ZMIN; z <= top; z++) {
      const r = tileRange(b, z);
      for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) yield { key, z, x, y };
    }
  }
}
function countTiles(b, zmax, keys) {
  let n = 0, bytes = 0;
  for (const key of keys) {
    const top = Math.min(zmax, SOURCES[key].maxNative);
    for (let z = ZMIN; z <= top; z++) {
      const r = tileRange(b, z), c = (r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1);
      n += c; bytes += c * SOURCES[key].kb * 1000;
    }
  }
  return { n, bytes };
}
const MAX_TILES = 12000;
const dlKeys = () => ['topo', 'trails', 'sat'].filter((k) => $(`#dl-${k}`).checked);
const curBounds = () => { const b = map.getBounds(); return [[b.getSouth(), b.getWest()], [b.getNorth(), b.getEast()]]; };

function updateEstimate() {
  const keys = dlKeys(), zmax = +$('#dl-maxzoom').value, b = curBounds();
  const { n, bytes } = countTiles(b, zmax, keys);
  const w = Math.round(haversine([b[0][0], b[0][1]], [b[0][0], b[1][1]]) / 1000);
  const h = Math.round(haversine([b[0][0], b[0][1]], [b[1][0], b[0][1]]) / 1000);
  const el = $('#dl-estimate');
  const tooBig = n > MAX_TILES;
  el.classList.toggle('warn', tooBig);
  el.innerHTML = keys.length === 0 ? 'Odaberi barem jedan sloj.'
    : `Područje ≈ ${w} × ${h} km · ${n.toLocaleString('hr')} pločica · ≈ ${fmtMB(bytes)}`
      + (tooBig ? `<br>Preveliko (najviše ${MAX_TILES.toLocaleString('hr')}): zumiraj bliže ili smanji detalje.` : '');
  $('#dl-start').disabled = tooBig || keys.length === 0 || downloading;
}
['#dl-topo', '#dl-trails', '#dl-sat', '#dl-maxzoom'].forEach((s) => $(s).addEventListener('change', updateEstimate));
map.on('moveend', () => { if (!$('#sheet-offline').classList.contains('hidden')) updateEstimate(); });

let downloading = false, cancelDl = false;
async function downloadArea() {
  if (!navigator.onLine) { toast('Za skidanje treba internet.'); return; }
  const keys = dlKeys(), zmax = +$('#dl-maxzoom').value, b = curBounds();
  const { n } = countTiles(b, zmax, keys);
  if (n > MAX_TILES || !keys.length) return;
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
  const cache = await caches.open(TILE_CACHE);
  downloading = true; cancelDl = false;
  $('#dl-start').disabled = true; $('#dl-cancel').classList.remove('hidden'); $('#dl-progress').classList.remove('hidden');
  let done = 0, failed = 0, bytes = 0;
  const it = tilesFor(b, zmax, keys);
  const progress = () => {
    $('#dl-progress .bar > div').style.width = `${(100 * done) / n}%`;
    $('#dl-progress span').textContent = `${done.toLocaleString('hr')} / ${n.toLocaleString('hr')} · ${fmtMB(bytes)}${failed ? ` · ${failed} neuspjelo` : ''}`;
  };
  async function worker() {
    for (let t = it.next(); !t.done && !cancelDl; t = it.next()) {
      const { key, z, x, y } = t.value, url = tileUrl(key, z, x, y);
      try {
        if (!(await cache.match(url, { ignoreVary: true }))) {
          let res;
          for (let attempt = 0; attempt < 3; attempt++) {
            res = await fetch(url, { mode: 'cors', credentials: 'omit' });
            if (res.ok || res.status === 404) break;
            await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
          }
          if (res.ok) {
            const blob = await res.clone().blob(); bytes += blob.size;
            await cache.put(url, res);
          } else if (res.status !== 404) failed++;
          await new Promise((r) => setTimeout(r, 40)); // pristojno prema besplatnim serverima
        }
      } catch { failed++; }
      done++; if (done % 10 === 0 || done === n) progress();
    }
  }
  progress();
  await Promise.all([worker(), worker(), worker()]); // najviše 3 istovremena zahtjeva
  downloading = false;
  $('#dl-cancel').classList.add('hidden');
  progress();
  if (!cancelDl) {
    const regions = store.get('regions', []);
    const d = new Date();
    regions.push({ id: Date.now(), name: `Područje ${d.toLocaleDateString('hr')}`, b, zmax, keys, tiles: n, bytes, date: d.toISOString() });
    store.set('regions', regions);
    toast(failed ? `Gotovo, ali ${failed} pločica nije uspjelo. Stisni Skini opet za nadopunu.` : 'Područje spremljeno za offline.', 5000);
  } else toast('Prekinuto. Ono što je skinuto ostaje spremljeno.');
  renderRegions(); updateEstimate(); showStorage();
}
$('#dl-start').addEventListener('click', downloadArea);
$('#dl-cancel').addEventListener('click', () => { cancelDl = true; });

const regionLayer = L.layerGroup();
function renderRegions() {
  const regions = store.get('regions', []);
  regionLayer.clearLayers();
  const ul = $('#regions'); ul.innerHTML = '';
  if (!regions.length) ul.innerHTML = '<li><span class="hint">Još ništa nije spremljeno.</span></li>';
  for (const r of regions) {
    L.rectangle(r.b, { color: '#f2a541', weight: 2, dashArray: '6 4', fillOpacity: 0.05, interactive: false }).addTo(regionLayer);
    const li = document.createElement('li');
    li.innerHTML = `<div class="grow"><div class="name">${esc(r.name)}</div><small>${r.keys.map((k) => ({ topo: 'topo', trails: 'staze', sat: 'satelit' }[k])).join(', ')} · zoom ${r.zmax} · ${fmtMB(r.bytes)}</small></div>
      <button data-a="go" aria-label="Prikaži">⌖</button><button data-a="ren" aria-label="Preimenuj">✎</button><button data-a="del" aria-label="Obriši">✕</button>`;
    li.querySelector('[data-a=go]').onclick = () => map.fitBounds(r.b);
    li.querySelector('[data-a=ren]').onclick = () => {
      const name = prompt('Ime područja', r.name); if (!name) return;
      r.name = name; store.set('regions', regions); renderRegions();
    };
    li.querySelector('[data-a=del]').onclick = () => deleteRegion(r.id);
    ul.appendChild(li);
  }
  showStorage();
}
async function deleteRegion(id) {
  if (!confirm('Obrisati ovo područje iz memorije?')) return;
  const regions = store.get('regions', []);
  const r = regions.find((x) => x.id === id), others = regions.filter((x) => x.id !== id);
  const cache = await caches.open(TILE_CACHE);
  const coveredByOther = (t) => others.some((o) => {
    if (!o.keys.includes(t.key) || t.z > o.zmax) return false;
    const rr = tileRange(o.b, t.z);
    return t.x >= rr.x0 && t.x <= rr.x1 && t.y >= rr.y0 && t.y <= rr.y1;
  });
  for (const t of tilesFor(r.b, r.zmax, r.keys)) if (!coveredByOther(t)) await cache.delete(tileUrl(t.key, t.z, t.x, t.y));
  store.set('regions', others); renderRegions(); toast('Obrisano.');
}
$('#dl-clear').addEventListener('click', async () => {
  if (!confirm('Obrisati SVE spremljene karte s mobitela?')) return;
  await caches.delete(TILE_CACHE); store.set('regions', []); renderRegions(); toast('Sve offline karte obrisane.');
});
async function showStorage() {
  if (!navigator.storage?.estimate) return;
  const { usage, quota } = await navigator.storage.estimate();
  $('#storage').textContent = `Zauzeto: ${fmtMB(usage)} od dostupnih ${fmtMB(quota)}`;
}

/* ---------- GPX ---------- */
const COLORS = ['#e63946', '#7b2cbf', '#0077b6', '#ff006e', '#2a9d8f', '#d62828'];
let tracks = store.get('tracks', []); // {id,name,color,visible,gpx}
const trackLayers = new Map();

function parseGpx(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('Neispravan GPX');
  const all = (el, tag) => Array.from(el.getElementsByTagNameNS('*', tag));
  const pt = (p) => {
    const e = all(p, 'ele')[0];
    return [parseFloat(p.getAttribute('lat')), parseFloat(p.getAttribute('lon')), e ? parseFloat(e.textContent) : null];
  };
  const segs = [];
  for (const s of all(doc, 'trkseg')) segs.push(all(s, 'trkpt').map(pt));
  for (const r of all(doc, 'rte')) segs.push(all(r, 'rtept').map(pt));
  const wpts = all(doc, 'wpt').map((w) => {
    const [lat, lon, ele] = pt(w); const n = w.getElementsByTagNameNS('*', 'name')[0];
    return { lat, lon, ele, name: n ? n.textContent.trim() : '' };
  });
  const nameEl = all(doc, 'name')[0];
  return { segs: segs.filter((s) => s.length > 1), wpts, name: nameEl ? nameEl.textContent.trim() : '' };
}
function trackStats(segs) {
  let dist = 0, up = 0, down = 0, min = Infinity, max = -Infinity;
  for (const s of segs) {
    let ref = null;
    for (let i = 0; i < s.length; i++) {
      if (i) dist += haversine(s[i - 1], s[i]);
      const e = s[i][2];
      if (e == null || isNaN(e)) continue;
      min = Math.min(min, e); max = Math.max(max, e);
      if (ref == null) ref = e;
      else if (e - ref >= 5) { up += e - ref; ref = e; } // prag 5 m filtrira GPS šum
      else if (ref - e >= 5) { down += ref - e; ref = e; }
    }
  }
  return { dist, up, down, min: isFinite(min) ? min : null, max: isFinite(max) ? max : null };
}
function drawTrack(t) {
  const old = trackLayers.get(t.id); if (old) map.removeLayer(old);
  let g;
  try { g = parseGpx(t.gpx); } catch { return null; }
  const group = L.featureGroup();
  for (const s of g.segs) {
    L.polyline(s.map((p) => [p[0], p[1]]), { color: '#fff', weight: 7, opacity: 0.8 }).addTo(group);
    L.polyline(s.map((p) => [p[0], p[1]]), { color: t.color, weight: 4 }).addTo(group);
  }
  for (const w of g.wpts) {
    L.circleMarker([w.lat, w.lon], { radius: 6, color: '#fff', weight: 2, fillColor: t.color, fillOpacity: 1 })
      .bindTooltip(esc(w.name || 'Točka') + (w.ele != null && !isNaN(w.ele) ? ` (${Math.round(w.ele)} m)` : ''), { className: 'wpt-label', direction: 'top', permanent: !!w.name })
      .addTo(group);
  }
  if (g.segs.length) {
    const s0 = g.segs[0], sl = g.segs[g.segs.length - 1];
    L.circleMarker(s0[0], { radius: 7, color: '#fff', weight: 2, fillColor: '#2a9d8f', fillOpacity: 1 }).bindTooltip('Start').addTo(group);
    L.circleMarker(sl[sl.length - 1], { radius: 7, color: '#fff', weight: 2, fillColor: '#222', fillOpacity: 1 }).bindTooltip('Cilj').addTo(group);
  }
  trackLayers.set(t.id, group);
  if (t.visible) group.addTo(map);
  t._stats = trackStats(g.segs); t._bounds = group.getBounds();
  return group;
}
function saveTracks() { return store.set('tracks', tracks.map(({ _stats, _bounds, ...t }) => t)); }
function renderTracks() {
  const ul = $('#tracks'); ul.innerHTML = '';
  if (!tracks.length) ul.innerHTML = '<li><span class="hint">Nema trasa. Otvori GPX ili snimi svoju.</span></li>';
  for (const t of tracks) {
    const s = t._stats || {};
    const li = document.createElement('li');
    li.innerHTML = `<span class="swatch" style="background:${t.color}"></span>
      <div class="grow"><div class="name">${esc(t.name)}</div><small>${fmtKm(s.dist || 0)}${s.up ? ` · ↑${Math.round(s.up)} m ↓${Math.round(s.down)} m` : ''}${s.max != null ? ` · najviše ${Math.round(s.max)} m` : ''}</small></div>
      <button data-a="prof" aria-label="Visinski profil">📈</button><button data-a="vis" aria-label="Prikaži/sakrij">${t.visible ? '👁' : '—'}</button><button data-a="go" aria-label="Zumiraj">⌖</button><button data-a="exp" aria-label="Spremi GPX">⤓</button><button data-a="del" aria-label="Obriši">✕</button>`;
    li.querySelector('[data-a=vis]').onclick = () => {
      t.visible = !t.visible; const l = trackLayers.get(t.id);
      if (l) (t.visible ? l.addTo(map) : map.removeLayer(l)); saveTracks(); renderTracks();
    };
    li.querySelector('[data-a=go]').onclick = () => { if (t._bounds?.isValid()) { closeSheets(); map.fitBounds(t._bounds, { padding: [30, 30] }); } };
    li.querySelector('[data-a=exp]').onclick = () => exportGpx(t);
    li.querySelector('[data-a=prof]').onclick = () => openProfile(t);
    li.querySelector('[data-a=del]').onclick = () => {
      if (!confirm(`Obrisati „${t.name}”?`)) return;
      const l = trackLayers.get(t.id); if (l) map.removeLayer(l); trackLayers.delete(t.id);
      if (prof.src === t) closeProfile();
      tracks = tracks.filter((x) => x.id !== t.id); saveTracks(); renderTracks();
    };
    ul.appendChild(li);
  }
}
function addTrack(name, gpx, fit = true) {
  const t = { id: Date.now() + Math.random(), name, color: COLORS[tracks.length % COLORS.length], visible: true, gpx, msl: true };
  const layer = drawTrack(t);
  if (!layer) { toast(`„${name}” nije ispravan GPX.`); return; }
  tracks.push(t);
  if (!saveTracks()) { tracks.pop(); map.removeLayer(layer); return; }
  if (fit && t._bounds.isValid()) map.fitBounds(t._bounds, { padding: [30, 30] });
}
$('#gpx-file').addEventListener('change', async (e) => {
  for (const f of e.target.files) {
    const text = await f.text();
    let name = f.name.replace(/\.gpx$/i, '');
    try { const g = parseGpx(text); if (g.name) name = g.name; } catch {}
    addTrack(name, text);
  }
  e.target.value = ''; renderTracks(); closeSheets();
});
function exportGpx(t) {
  const blob = new Blob([t.gpx], { type: 'application/gpx+xml' });
  const file = new File([blob], `${t.name.replace(/[^\w\-. ]+/g, '_')}.gpx`, { type: 'application/gpx+xml' });
  if (navigator.canShare?.({ files: [file] })) { navigator.share({ files: [file], title: t.name }).catch(() => {}); return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = file.name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
/* Trase koje je Planinar snimio prije ispravka visine (geoid.js, objavljen 12.12.2026. u 09:17 UTC)
   imaju visinu iznad elipsoida, oko 46 m previše. Ispravi ih jednom; oznaka msl znači da je visina dobra. */
const GEOID_FIX_FROM = Date.UTC(2026, 11, 12, 9, 17);
(function fixOldElevations() {
  let n = 0;
  for (const t of tracks) {
    if (t.msl) continue;
    if (t.id < GEOID_FIX_FROM && /creator="Planinar"/.test(t.gpx)) {
      t.gpx = t.gpx.replace(/<trkpt lat="(-?[\d.]+)" lon="(-?[\d.]+)"><ele>(-?[\d.]+)<\/ele>/g,
        (m, la, lo, e) => `<trkpt lat="${la}" lon="${lo}"><ele>${(+e - geoidN(+la, +lo)).toFixed(1)}</ele>`);
      n++;
    }
    t.msl = true;
  }
  if (tracks.length) saveTracks();
  if (n) setTimeout(() => toast(`Ispravljena nadmorska visina za ${n} ${n === 1 ? 'staru trasu' : 'stare trase'} (oko −46 m).`, 5000), 1500);
})();
for (const t of tracks) drawTrack(t);

/* ---------- snimanje trase ---------- */
let recording = false, rec = store.get('rec', null), recLine = null, wakeLock = null;
const GAP_MS = 60 * 1000, GAP_M = 50; // ovoliki prekid (ugašen ekran) počinje novi dio trase
// Točka [lat, lon, ele, t, novi] : peti element 1 znači da je prije nje trasa bila prekinuta.
function segsOf(pts) {
  const out = [];
  for (const p of pts) { if (!out.length || p[4]) out.push([]); out[out.length - 1].push(p); }
  return out;
}
function toGpx(name, pts) {
  const seg = (ps) => ps.map((p) => `      <trkpt lat="${p[0].toFixed(7)}" lon="${p[1].toFixed(7)}">${p[2] != null ? `<ele>${p[2].toFixed(1)}</ele>` : ''}<time>${new Date(p[3]).toISOString()}</time></trkpt>`).join('\n');
  const segs = segsOf(pts).map((ps) => `    <trkseg>\n${seg(ps)}\n    </trkseg>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Planinar" xmlns="http://www.topografix.com/GPX/1/1">\n  <trk><name>${esc(name)}</name>\n${segs}\n  </trk>\n</gpx>\n`;
}
async function keepAwake() {
  try { if ('wakeLock' in navigator && recording && document.visibilityState === 'visible') wakeLock = await navigator.wakeLock.request('screen'); } catch {}
}
document.addEventListener('visibilitychange', keepAwake);
function updateRecUi() {
  $('#rec-banner').classList.toggle('hidden', !recording);
  $('#rec-toggle').textContent = recording ? '■ Zaustavi snimanje' : '● Snimaj trasu';
  $('#rec-toggle').classList.toggle('danger', recording);
  if (recording && rec) {
    const s = trackStats(segsOf(rec.pts));
    const txt = `${fmtKm(s.dist)}${s.up ? ` · ↑${Math.round(s.up)} m` : ''}`;
    $('#rec-stats').textContent = txt;
    $('#pocket-stats').textContent = txt;
  }
  if (!recording) setPocket(false);
}
function startRec(resume = false) {
  if (!resume) rec = { start: Date.now(), pts: [] };
  recording = true; store.set('rec', rec);
  const rings = segsOf(rec.pts).map((ps) => ps.map((p) => [p[0], p[1]]));
  recLine = L.polyline(rings.length ? rings : [[]], { color: '#e0605a', weight: 5 }).addTo(map);
  follow = true; startGps(); setLocateBtn(); keepAwake(); updateRecUi();
}
function addRecPoint(f) {
  if (f.accuracy > 30) return;
  const p = [f.lat, f.lon, f.altitude, f.t], last = rec.pts[rec.pts.length - 1];
  if (last && haversine(last, p) < 5) return;
  const rings = recLine.getLatLngs();
  if (last && f.t - last[3] > GAP_MS && haversine(last, p) > GAP_M) {
    p[4] = 1; rings.push([]); // ne crtaj ravnu crtu preko dijela koji nije snimljen
    toast(`Snimanje je bilo prekinuto ${Math.round((f.t - last[3]) / 60000)} min (ugašen ekran?). Taj dio trase nedostaje. Koristi 🌙 Džep.`, 7000);
  }
  rec.pts.push(p); recLine.addLatLng([f.lat, f.lon], rings[rings.length - 1]); store.set('rec', rec); updateRecUi();
  if (prof.src === 'rec') refreshProfile();
}
function stopRec() {
  recording = false;
  if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
  if (recLine) { map.removeLayer(recLine); recLine = null; }
  if (rec && rec.pts.length > 1) {
    const d = new Date(rec.start);
    const name = prompt('Ime trase', `Trasa ${d.toLocaleDateString('hr')} ${d.toLocaleTimeString('hr', { hour: '2-digit', minute: '2-digit' })}`) || 'Trasa';
    addTrack(name, toGpx(name, rec.pts), false);
    toast('Trasa spremljena. Možeš je izvesti kao GPX (⤓).');
  } else toast('Trasa je prekratka, nije spremljena.');
  if (prof.src === 'rec') closeProfile();
  rec = null; store.set('rec', null); updateRecUi(); renderTracks();
}
$('#rec-toggle').addEventListener('click', () => (recording ? stopRec() : startRec()));

/* Džepni način: ekran ostaje upaljen (pa GPS radi), ali je crn: na OLED ekranu skoro ne troši bateriju.
   Izlaz: povuci prst od dna ekrana prema gore preko većeg dijela ekrana. To se u džepu slučajno ne dogodi. */
const SWIPE_START = 0.75, SWIPE_LEN = 0.6; // početak u donjoj četvrtini, potez preko 60 % visine
let swipe = null;
function setPocket(on) {
  $('#pocket').classList.toggle('hidden', !on);
  $('#pocket-bar').style.height = '0';
  if (on) { keepAwake(); document.documentElement.requestFullscreen?.().catch(() => {}); }
  else if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
}
$('#rec-pocket').addEventListener('click', () => setPocket(true));
$('#rec-prof').addEventListener('click', () => (prof.src === 'rec' ? closeProfile() : openProfile('rec')));
const pocket = $('#pocket');
pocket.addEventListener('pointerdown', (e) => {
  const H = innerHeight;
  swipe = e.clientY > H * SWIPE_START ? { id: e.pointerId, y0: e.clientY } : null;
  if (swipe) try { pocket.setPointerCapture(e.pointerId); } catch { /* nije bitno */ }
});
pocket.addEventListener('pointermove', (e) => {
  if (!swipe || e.pointerId !== swipe.id) return;
  const f = Math.max(0, Math.min(1, (swipe.y0 - e.clientY) / (innerHeight * SWIPE_LEN)));
  $('#pocket-bar').style.height = `${f * 100}%`;
  if (f >= 1) { swipe = null; setPocket(false); }
});
for (const ev of ['pointerup', 'pointercancel']) {
  pocket.addEventListener(ev, () => { swipe = null; $('#pocket-bar').style.height = '0'; });
}
pocket.addEventListener('contextmenu', (e) => e.preventDefault());
if (rec) { startRec(true); toast('Nastavljam snimanje trase.'); }

/* ---------- service worker ---------- */
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW', e));
// Traži da preglednik ne briše spremljene karte kad mu ponestane mjesta
if (navigator.storage?.persist) navigator.storage.persisted().then((p) => p || navigator.storage.persist()).catch(() => {});
