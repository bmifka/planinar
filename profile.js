/* Visinski profil trase: visina (m n.v.) prema prijeđenoj udaljenosti.
 * Otvara se iz popisa trasa (📈) ili tijekom snimanja (📈 u crvenoj traci), kad se puni uživo.
 * Povlačenjem prsta po profilu očitaš udaljenost i visinu, a točka na karti pokazuje gdje je to.
 */
'use strict';

const prof = { src: null, pts: [], marker: null, idx: -1 };

/* Točke profila: {d (m), e (m), lat, lon, gap}. gap znači da je prije točke trasa bila prekinuta
   (nije snimljeno), pa se tamo linija ne crta. Visine se lagano izglade jer GPS visina skače. */
function profilePoints(segs) {
  const out = []; let d = 0;
  for (const s of segs) {
    const seg = [];
    for (let i = 0; i < s.length; i++) {
      if (i) d += haversine(s[i - 1], s[i]);
      const e = s[i][2];
      if (e != null && !isNaN(e)) seg.push({ d, e, lat: s[i][0], lon: s[i][1], gap: !seg.length && out.length > 0 });
    }
    const raw = seg.map((p) => p.e), k = 2; // klizni prosjek preko 5 točaka
    seg.forEach((p, i) => {
      const w = raw.slice(Math.max(0, i - k), i + k + 1); p.e = w.reduce((a, b) => a + b, 0) / w.length;
    });
    out.push(...seg);
  }
  return out;
}

function niceStep(range, target) {
  const raw = range / target, pow = 10 ** Math.floor(Math.log10(raw || 1));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * pow >= raw) return m * pow;
  return 10 * pow;
}

function drawProfile() {
  const box = $('#prof-chart'), pts = prof.pts;
  if (pts.length < 2) {
    box.innerHTML = `<div class="hint prof-empty">${prof.src === 'rec' ? 'Profil se crta kad snimanje skupi nekoliko točaka s visinom.' : 'Ova trasa nema podatke o visini.'}</div>`;
    return;
  }
  const W = Math.max(200, box.clientWidth), H = 150, PL = 50, R = 8, T = 8, B = 20;
  const dMax = pts[pts.length - 1].d || 1;
  let eMin = Math.min(...pts.map((p) => p.e)), eMax = Math.max(...pts.map((p) => p.e));
  if (eMax - eMin < 20) { const c = (eMax + eMin) / 2; eMin = c - 10; eMax = c + 10; }
  const ys = niceStep(eMax - eMin, 3); eMin = Math.floor(eMin / ys) * ys; eMax = Math.ceil(eMax / ys) * ys;
  const x = (d) => PL + ((W - PL - R) * d) / dMax, y = (e) => T + ((H - T - B) * (eMax - e)) / (eMax - eMin);
  prof.scale = { x, W, PL, R, dMax };

  // linija i površina, s prekidima tamo gdje trasa nije snimljena
  let line = '', area = '', run = [];
  const flush = () => {
    if (run.length < 2) { run = []; return; }
    const pl = run.map((p, i) => `${i ? 'L' : 'M'}${x(p.d).toFixed(1)},${y(p.e).toFixed(1)}`).join('');
    line += pl;
    area += `${pl}L${x(run[run.length - 1].d).toFixed(1)},${H - B}L${x(run[0].d).toFixed(1)},${H - B}Z`;
    run = [];
  };
  for (const p of pts) { if (p.gap) flush(); run.push(p); }
  flush();

  let grid = '';
  for (let e = eMin; e <= eMax + 1e-9; e += ys) {
    const top = e + ys > eMax + 1e-9; // jedinica samo uz najgornju vrijednost
    grid += `<line x1="${PL}" x2="${W - R}" y1="${y(e)}" y2="${y(e)}" class="pg"/><text x="${PL - 6}" y="${y(e) + 4}" text-anchor="end">${Math.round(e)}${top ? ' m' : ''}</text>`;
  }
  const xs = niceStep(dMax / 1000, 4) * 1000;
  for (let d = 0; d <= dMax + 1e-9; d += xs) {
    const label = xs < 1000 ? `${(d / 1000).toFixed(1)}` : `${Math.round(d / 1000)}`;
    grid += `<text x="${x(d)}" y="${H - 5}" text-anchor="${d === 0 ? 'start' : 'middle'}">${label}${d === 0 ? ' km' : ''}</text>`;
  }
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Visinski profil">
    ${grid}<line x1="${PL}" x2="${W - R}" y1="${H - B}" y2="${H - B}" class="pb"/>
    <path d="${area}" class="pa"/><path d="${line}" class="pl"/>
    <line id="prof-x" y1="${T}" y2="${H - B}" class="px hidden"/><circle id="prof-dot" r="5" class="pd hidden"/>
  </svg>`;
  prof.y = y;
  if (prof.idx >= 0 && prof.idx < pts.length) showProfilePoint(prof.idx);
}

function profileStats(segs) {
  const s = trackStats(segs);
  return `${fmtKm(s.dist)}${s.up ? ` · ↑${Math.round(s.up)} m ↓${Math.round(s.down)} m` : ''}${s.min != null ? ` · ${Math.round(s.min)}–${Math.round(s.max)} m n.v.` : ''}`;
}

function showProfilePoint(i) {
  const p = prof.pts[i]; if (!p || !prof.scale) return;
  prof.idx = i;
  const X = prof.scale.x(p.d), Y = prof.y(p.e);
  const lx = $('#prof-x'), dot = $('#prof-dot');
  if (lx) { lx.setAttribute('x1', X); lx.setAttribute('x2', X); lx.classList.remove('hidden'); }
  if (dot) { dot.setAttribute('cx', X); dot.setAttribute('cy', Y); dot.classList.remove('hidden'); }
  $('#prof-read').textContent = `${fmtKm(p.d)} od starta · ${Math.round(p.e)} m n.v.`;
  if (!prof.marker) prof.marker = L.circleMarker([p.lat, p.lon], { radius: 8, color: '#fff', weight: 3, fillColor: '#f2a541', fillOpacity: 1, interactive: false });
  prof.marker.setLatLng([p.lat, p.lon]).addTo(map);
}

function pickProfile(e) {
  if (!prof.scale || prof.pts.length < 2) return;
  const r = $('#prof-chart svg').getBoundingClientRect(), s = prof.scale;
  const d = ((e.clientX - r.left - s.PL) / (s.W - s.PL - s.R)) * s.dMax;
  let lo = 0, hi = prof.pts.length - 1; // najbliža točka po udaljenosti
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (prof.pts[m].d < d) lo = m; else hi = m; }
  showProfilePoint(Math.abs(prof.pts[lo].d - d) <= Math.abs(prof.pts[hi].d - d) ? lo : hi);
}
const profChart = $('#prof-chart');
profChart.addEventListener('pointerdown', (e) => { try { profChart.setPointerCapture(e.pointerId); } catch {} pickProfile(e); });
profChart.addEventListener('pointermove', (e) => { if (e.buttons || e.pointerType === 'mouse') pickProfile(e); });

/* src: 'rec' za trasu koja se snima, ili objekt trase iz popisa */
function openProfile(src) {
  if (typeof meteo !== 'undefined' && meteo.on) setMeteo(false);
  closeSheets();
  prof.src = src; prof.idx = -1;
  $('#profile').classList.remove('hidden'); document.body.classList.add('profile-on');
  $('#prof-read').textContent = 'Povuci prstom po profilu.';
  refreshProfile();
}
function refreshProfile() {
  if (!prof.src) return;
  let segs, title;
  if (prof.src === 'rec') {
    if (!rec) { closeProfile(); return; }
    segs = segsOf(rec.pts); title = '● Trasa koja se snima';
  } else {
    try { segs = parseGpx(prof.src.gpx).segs; } catch { segs = []; }
    title = prof.src.name;
  }
  $('#prof-title').textContent = title;
  $('#prof-stats').textContent = profileStats(segs);
  prof.pts = profilePoints(segs);
  drawProfile();
}
function closeProfile() {
  prof.src = null; prof.pts = []; prof.scale = null;
  $('#profile').classList.add('hidden'); document.body.classList.remove('profile-on');
  if (prof.marker) map.removeLayer(prof.marker);
}
$('#prof-close').addEventListener('click', closeProfile);
addEventListener('resize', () => { if (prof.src) drawProfile(); });
