{
'use strict';
const $ = id => document.getElementById(id);
const PPM = 5; // Pixel pro mm im entzerrten Bild
const fmt = (v, d = 1) => (Math.round(v * 10 ** d) / 10 ** d).toFixed(d).replace('.', ',');
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const r2 = v => Math.round(v * 100) / 100;
const tick = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
const PRESETS = {
  lp14: { name: 'Sutter 14 × 14 cm', card: 140, r10: 6.4, w: 6.4, black: 8, grey: 7 },
  issf: { name: 'ISSF Luftpistole 10 m (17 × 17 cm)', card: 170, r10: 5.75, w: 8, black: 7, grey: 0 },
  person: { name: 'Personenscheibe A–D (14 × 14 cm)', card: 140, type: 'zones' },
  custom: { name: 'Eigene Maße' }
};
const DEF = { settings: { preset: 'lp14', card: 140, r10: 6.4, w: 6.4, black: 8, grey: 7, cal: 4.5, series: 10, sens: 6, minThr: 22, mic: true, micThr: 0.3, type: 'rings', grade: 'touch', distH: 4, distU: 15, dT1: 8, dT2: 4, pNoch: 100, runs: 3, passHits: 6, voice: false, ringB: 6, ringA: 8 }, calib: null, card: { n: 1, holes: [] }, session: null, shooters: ['Schütze 1'], shooter: 'Schütze 1', rEff: null, view: 'graph', zoom: true };
const LS = {
  get(k, d) { try { const v = localStorage.getItem('tt.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('tt.' + k, JSON.stringify(v)); } catch {} }
};
let S, ref = null, viewCv = null, maskCv = null, lastRes = null, undo = [], sel = null, manual = false;
const canLive = (() => { try { return window.top === window.self && window.isSecureContext && !!navigator.mediaDevices?.getUserMedia; } catch { return false; } })();

// ---------- Zustand ----------
function newSession() {
  const st = S.settings;
  return { id: 'T' + uid(), shooter: S.shooter, start: Date.now(), shots: [], series: 1, target: { name: PRESETS[st.preset]?.name || 'Eigene Maße', type: st.type || 'rings', zs: S.calib?.zs || 1, card: st.card, r10: st.r10, w: st.w, black: st.black, grey: st.grey || 0, cal: st.cal } };
}
function save() { LS.set('state', S); }
const tgt = () => ({ r10: S.settings.r10, w: S.settings.w, cal: S.settings.cal });
const isZones = () => S.settings.type === 'zones';
const ZN = { A: 'Alpha', B: 'Bravo', C: 'Charlie', D: 'Delta', '-': 'Fehler' };
// Toleranz je Wertung in mm auf der Scheibe
function tolFor(grade) {
  const st = S.settings;
  return grade === 'strict' ? 4.5 * st.distH / st.distU : grade === 'kulanz' ? st.cal / 2 + 2 : st.cal / 2;
}
const zuv = (s, zs) => [s.x / (zs || 1), -s.y / (zs || 1)];
// Zone eines Schusses für die Anzeige: Mitte zählt, sonst nächste Wertungszone innerhalb der Toleranz
function zoneShow(s, zs, grade = S.settings.grade) {
  const [u, v] = zuv(s, zs), c = Core.zoneOf(u, v, 0);
  if ('ABC'.includes(c)) return c;
  const t = tolFor(grade) / (zs || 1);
  for (const z of ['A', 'B', 'C']) if (Core.zoneDist(z, u, v) <= t) return z;
  return c;
}
const zoneHit = (s, z, zs, grade = S.settings.grade) => { const [u, v] = zuv(s, zs); return Core.zoneDist(z, u, v) <= tolFor(grade) / (zs || 1); };
const center = () => S.calib?.center || [S.settings.card / 2, S.settings.card / 2];
function pushUndo() { undo.push(JSON.stringify({ shots: S.session.shots, holes: S.card.holes, series: S.session.series })); if (undo.length > 30) undo.shift(); }
function rescore() {
  const t = tgt();
  const zs = S.calib?.zs || 1;
  for (const s of S.session.shots) Object.assign(s, isZones() ? { ring: 0, dec: 0, z: Core.zoneOf(...zuv(s, zs), 0) } : Core.score(Math.hypot(s.x, s.y), t));
  Object.assign(S.session.target, { type: S.settings.type || 'rings', zs, card: S.settings.card, r10: t.r10, w: t.w, black: S.settings.black, grey: S.settings.grey || 0, cal: t.cal, name: PRESETS[S.settings.preset]?.name || 'Eigene Maße' });
}
function addShots(list, manualHit, sameHole) {
  pushUndo();
  const ss = S.session, len = S.settings.series, t = tgt();
  for (const p of list) {
    if (ss.shots.filter(s => s.s === ss.series).length >= len) ss.series++;
    const sc = isZones() ? { ring: 0, dec: 0 } : Core.score(Math.hypot(p.x, p.y), t);
    const shot = { id: uid(), n: ss.shots.length + 1, x: r2(p.x), y: r2(p.y), ring: sc.ring, dec: sc.dec, z: isZones() ? Core.zoneOf(...zuv(p, S.calib?.zs), 0) : undefined, s: ss.series, c: S.card.n, t: Date.now(), m: manualHit ? 1 : 0, same: sameHole ? +sameHole : 0 };
    ss.shots.push(shot);
    S.card.holes.push({ id: shot.id, x: shot.x, y: shot.y });
    drillOnShot(shot);
  }
  sel = null; save(); render();
}

// ---------- Bilder ----------
function loadImage(file) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => res(img);
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('Bild konnte nicht gelesen werden')); };
    img.src = url;
  });
}
const dims = el => el.videoWidth ? [el.videoWidth, el.videoHeight] : el.naturalWidth ? [el.naturalWidth, el.naturalHeight] : [el.width, el.height];
function cropFor(cs, iw, ih) {
  const xs = cs.map(p => p[0]), ys = cs.map(p => p[1]);
  let x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const m = 0.15 * Math.max(x1 - x0, y1 - y0);
  x0 = Math.max(0, Math.floor(x0 - m)); y0 = Math.max(0, Math.floor(y0 - m));
  x1 = Math.min(iw, Math.ceil(x1 + m)); y1 = Math.min(ih, Math.ceil(y1 + m));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
// Ausschnitt in voller Auflösung lesen und Abbildung Karte → Ausschnitt bilden
function prep(el, corners) {
  const [iw, ih] = dims(el), c = cropFor(corners, iw, ih);
  const cv = document.createElement('canvas'); cv.width = c.w; cv.height = c.h;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(el, c.x, c.y, c.w, c.h, 0, 0, c.w, c.h);
  const data = ctx.getImageData(0, 0, c.w, c.h);
  const W = Math.round(S.settings.card * PPM);
  const M = Core.homography([[0, 0], [W, 0], [W, W], [0, W]], corners.map(([x, y]) => [x - c.x, y - c.y]));
  return { data, M, W, c };
}
function toCanvas(img) {
  const cv = document.createElement('canvas'); cv.width = img.w; cv.height = img.h;
  const ctx = cv.getContext('2d'), id = ctx.createImageData(img.w, img.h), [R, G, B] = img.c;
  for (let k = 0, j = 0; k < R.length; k++, j += 4) { id.data[j] = R[k]; id.data[j + 1] = G[k]; id.data[j + 2] = B[k]; id.data[j + 3] = 255; }
  ctx.putImageData(id, 0, 0);
  return cv;
}
function fromCanvas(cv) {
  const id = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height), n = cv.width * cv.height;
  const R = new Float32Array(n), G = new Float32Array(n), B = new Float32Array(n);
  for (let k = 0, j = 0; k < n; k++, j += 4) { R[k] = id.data[j]; G[k] = id.data[j + 1]; B[k] = id.data[j + 2]; }
  return { w: cv.width, h: cv.height, c: [R, G, B] };
}
function setRef(img, blur, store = true) {
  ref = { img, blur: blur || Core.blurImg(img), gray: Core.gray(img) };
  viewCv = toCanvas(img);
  if (store) try { LS.set('ref', viewCv.toDataURL('image/jpeg', 0.95)); } catch {}
}
function restoreRef() {
  const url = LS.get('ref', null);
  if (!url || !S.calib) return;
  const im = new Image();
  im.onload = () => {
    const W = Math.round(S.settings.card * PPM);
    if (im.width !== W) return;
    const cv = document.createElement('canvas'); cv.width = W; cv.height = W;
    cv.getContext('2d').drawImage(im, 0, 0);
    setRef(fromCanvas(cv), null, false);
    reanchor(ref.img); render();
  };
  im.src = url;
}
function makeMask(res) {
  const W = ref.img.w, cv = document.createElement('canvas'); cv.width = W; cv.height = W;
  const ctx = cv.getContext('2d'), id = ctx.createImageData(W, W);
  for (let k = 0, j = 0; k < res.mask.length; k++, j += 4) if (res.mask[k]) { id.data[j] = 255; id.data[j + 1] = 40; id.data[j + 2] = 20; id.data[j + 3] = 230; }
  ctx.putImageData(id, 0, 0);
  return cv;
}
function cornersFor(el) {
  const [iw, ih] = dims(el), c = S.calib;
  if (iw === c.iw && ih === c.ih) return c.corners;
  if (Math.abs(iw / ih - c.iw / c.ih) < 0.01) { const f = iw / c.iw; return c.corners.map(([x, y]) => [x * f, y * f]); }
  return null;
}
function analyze(el, anchor = true) {
  const corners = cornersFor(el);
  if (!corners) return { error: 'format' };
  const { data, M, W, c } = prep(el, corners);
  if (!ref || ref.img.w !== W) return { error: 'ref' };
  let cur = Core.warp(data, M, W, W);
  const g = Core.gray(cur);
  const al = Core.align(ref.gray, g, W, W, Math.round(25 * PPM));
  const rf = Core.refine(ref.gray, g, W, W, al.dx, al.dy);
  const Mf = Core.mul(M, rf.aff);
  cur = Core.warp(data, Mf, W, W);
  Core.normalize(ref.img, cur, 15);
  const curB = Core.blurImg(cur);
  const st = S.settings;
  const run = () => {
    const [cx, cy] = center();
    const olds = S.card.holes.map(h => [(cx + h.x) * PPM, (cy - h.y) * PPM]);
    const res = Core.detect(ref.blur, curB, { holeR: st.cal / 2 * PPM, border: 2.5 * PPM }, olds, { k: 14 - st.sens, minThr: st.minThr, rEff: S.rEff });
    return { res, hits: res.hits.map(h => ({ x: h.px / PPM - cx, y: cy - h.py / PPM, score: h.score })) };
  };
  let o = run();
  // Treffer gefunden: Ringmitte im selben Bild prüfen. Ist die Scheibe im Bild gewandert, Mitte und Löcher mitziehen und neu auswerten.
  if (anchor && o.hits.length && !o.res.noisy && reanchor(cur)) o = run();
  // Ecken so nachführen, dass das nächste Bild ohne Versatz entzerrt wird
  const f = dims(el)[0] / S.calib.iw;
  const follow = [[0, 0], [W, 0], [W, W], [0, W]].map(([u, v]) => { const [x, y] = Core.apply(Mf, u, v); return [r2((x + c.x) / f), r2((y + c.y) / f)]; });
  const shift = Math.hypot(al.dx, al.dy) / PPM, sure = !al.edge && rf.n >= 4 && !(rf.maxRes > 2);
  return { cur, curB, res: o.res, al, rf, hits: o.hits, moved: al.edge, follow: sure && shift > 1 ? follow : null, shift };
}
// Ringmitte im aktuellen Bild nachführen. Verrutscht Handy oder Scheibe, wandert die Scheibe im entzerrten Bild;
// alle Koordinaten der laufenden Scheibe beziehen sich auf die Ringmitte und werden mitgezogen.
function reanchor(img) {
  if (isZones() || !S.calib) return 0;
  const fc = Core.findCenter(img, PPM);
  if (!fc.ok) return 0;
  const [cx, cy] = S.calib.center, nx = fc.x / PPM, ny = fc.y / PPM, d = Math.hypot(nx - cx, ny - cy);
  if (!fc.mirror || d < 4 || d > 45) return 0;
  const dx = cx - nx, dy = ny - cy;
  for (const h of S.card.holes) { h.x = r2(h.x + dx); h.y = r2(h.y + dy); }
  for (const s of S.session.shots) if ((s.c || 1) === S.card.n && !S.card.holes.some(h => h.id === s.id)) { s.x = r2(s.x + dx); s.y = r2(s.y + dy); }
  for (const s of S.session.shots) { const h = S.card.holes.find(h => h.id === s.id); if (h) { s.x = h.x; s.y = h.y; } }
  S.calib.center = [r2(nx), r2(ny)];
  rescore(); save();
  return d;
}
function followCorners(r) { if (r.follow && S.calib) { S.calib.corners = r.follow; save(); } }
function accept(r) {
  followCorners(r);
  setRef(r.cur, r.curB);
  lastRes = r.res; maskCv = makeMask(r.res);
  if (r.res.rEff) S.rEff = S.rEff ? 0.7 * S.rEff + 0.3 * r.res.rEff : r.res.rEff;
  $('info').textContent = `Letzte Auswertung: Schwelle ${r.res.thr}, Veränderung ${fmt(r.res.frac * 100, 2)} %, Versatz ${fmt(Math.hypot(r.al.dx, r.al.dy) / PPM)} mm`;
}
async function processFiles(files) {
  if (!S.calib || !ref) { toast('Richte zuerst die leere Scheibe ein.', 'Einrichten', () => openSetup('new')); return; }
  let arr = [...files];
  const nm = arr.map(f => f.name);
  if (arr.length > 1 && new Set(nm).size === nm.length && nm.every(n => /\d{2,}/.test(n))) arr.sort((a, b) => a.name.localeCompare(b.name, 'de', { numeric: true }));
  $('busy').hidden = false; await tick();
  let total = 0, msg = '';
  try {
    for (const f of arr) {
      const el = await loadImage(f);
      await tick();
      const r = analyze(el);
      URL.revokeObjectURL(el.src);
      if (r.error === 'format') { msg = 'Das Foto hat ein anderes Format als bei der Einrichtung.'; break; }
      if (r.error) { msg = 'Bitte die Scheibe neu einrichten.'; break; }
      if (r.moved) { msg = 'Das Bild ist zu stark verschoben. Bitte neu ausrichten.'; break; }
      if (r.res.noisy) { lastRes = r.res; maskCv = makeMask(r.res); msg = 'Zu viel Veränderung im Bild. Kamera bewegt oder Licht anders?'; break; }
      accept(r);
      if (r.hits.length) { addShots(r.hits, false); total += r.hits.length; }
      if (r.al.err > 7) msg = 'Ausrichtung unsicher. Treffer prüfen oder neu ausrichten.';
    }
  } catch (e) { msg = 'Auswertung fehlgeschlagen: ' + e.message; }
  $('busy').hidden = true;
  render();
  if (msg) toast(msg, 'Neu ausrichten', () => openSetup('realign'));
  else if (total) toast(total === 1 ? '1 Treffer erkannt' : `${total} Treffer erkannt`, 'Rückgängig', doUndo);
  else toast('Kein neuer Treffer erkannt.', 'Manuell setzen', () => setManual(true));
}

// ---------- Zielscheibe zeichnen ----------
function css(v) { return getComputedStyle(document.documentElement).getPropertyValue(v).trim(); }
function drawTarget(cv, o) {
  const size = cv.clientWidth, dpr = Math.min(3, window.devicePixelRatio || 1);
  if (!size) return null;
  cv.width = Math.round(size * dpr); cv.height = Math.round(size * dpr);
  const ctx = cv.getContext('2d'), g = o.tg, cx = g.cx, cy = g.cy;
  const ringR = k => g.r10 + (10 - k) * g.w;
  let vb = [0, 0, g.card];
  const zs = g.zs || 1;
  if (o.zoom && g.type === 'zones') vb = [cx - 64 * zs, cy - 68 * zs, 128 * zs];
  else if (o.zoom) {
    let m = ringR(7) + 3;
    for (const s of o.shots) m = Math.max(m, Math.hypot(s.x, s.y) + g.cal);
    m = Math.min(m, g.card / 2);
    vb = [cx - m, cy - m, 2 * m];
  }
  const k = cv.width / vb[2], X = x => (cx + x - vb[0]) * k, Y = y => (cy - y - vb[1]) * k;
  ctx.fillStyle = '#0b0d0e'; ctx.fillRect(0, 0, cv.width, cv.height);
  if (o.img && o.view !== 'graph') {
    ctx.globalAlpha = o.view === 'diff' ? 0.45 : 1;
    ctx.drawImage(o.img, (0 - vb[0]) * k, (0 - vb[1]) * k, g.card * k, g.card * k);
    ctx.globalAlpha = 1;
    if (o.view === 'diff' && o.mask) ctx.drawImage(o.mask, (0 - vb[0]) * k, (0 - vb[1]) * k, g.card * k, g.card * k);
  } else if (g.type === 'zones') {
    ctx.fillStyle = '#f4f3ee'; ctx.fillRect((0 - vb[0]) * k, (0 - vb[1]) * k, g.card * k, g.card * k);
    const T = Core.ZT, P = (u, v) => [X(zs * u), Y(-zs * v)], L0 = Math.max(1, 0.5 * k * zs);
    const rr = (z, fill) => {
      const [x0, y0] = P(z.cx - z.hw, z.cy - z.hh), w = 2 * z.hw * zs * k, h = 2 * z.hh * zs * k, r = z.r * zs * k;
      ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x0, y0, w, h, r) : ctx.rect(x0, y0, w, h);
      if (fill) { ctx.fillStyle = fill; ctx.fill(); }
      ctx.lineWidth = L0; ctx.strokeStyle = '#1a1b1c'; ctx.stroke();
    };
    rr(T.D, '#e6e4dc'); rr(T.A, '#f4f3ee'); rr(T.B, '#f4f3ee'); rr(T.C, '#f4f3ee');
    ctx.beginPath();
    let [a, b] = P(0, -T.B.hh); ctx.moveTo(a, b); [a, b] = P(0, T.B.hh); ctx.lineTo(a, b);
    for (const v of [-T.cross, T.cross]) { [a, b] = P(-T.B.hw, v); ctx.moveTo(a, b); [a, b] = P(T.B.hw, v); ctx.lineTo(a, b); }
    ctx.stroke();
    for (const [u, v] of T.rings) for (const r of T.ringR) { const [x, y] = P(u, v); ctx.beginPath(); ctx.arc(x, y, r * zs * k, 0, 7); ctx.stroke(); }
    ctx.fillStyle = '#1a1b1c'; ctx.font = `600 ${Math.max(10, 5 * zs * k)}px Inter, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (const [t, u, v] of [['A', 0, -45], ['B', 0, 0], ['C', 0, 41.5], ['D', -32.6, 0], ['D', 32.6, 0]]) { const [x, y] = P(u, v); ctx.fillText(t, x, y); }
  } else {
    ctx.fillStyle = '#f4f3ee'; ctx.fillRect((0 - vb[0]) * k, (0 - vb[1]) * k, g.card * k, g.card * k);
    const rb = ringR(g.black), px = X(0), py = Y(0), rg = g.grey ? ringR(g.grey) : 0, dark = Math.max(rb, rg);
    if (rg > rb) { ctx.fillStyle = '#8b8c8d'; ctx.beginPath(); ctx.arc(px, py, rg * k, 0, 7); ctx.fill(); }
    ctx.fillStyle = '#121314'; ctx.beginPath(); ctx.arc(px, py, rb * k, 0, 7); ctx.fill();
    ctx.lineWidth = Math.max(1, 0.18 * k);
    for (let r = 1; r <= 10; r++) {
      const R = ringR(r); if (R <= 0) continue;
      ctx.strokeStyle = R <= dark + 0.01 ? '#e9e8e2' : '#1a1b1c';
      ctx.beginPath(); ctx.arc(px, py, R * k, 0, 7); ctx.stroke();
    }
    const fs = Math.max(9, Math.min(g.w * 0.55, 4) * k);
    ctx.font = `600 ${fs}px Inter, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (let r = 1; r <= 8; r++) {
      const mid = (ringR(r) + ringR(r + 1)) / 2;
      ctx.fillStyle = mid <= dark ? '#e9e8e2' : '#1a1b1c';
      for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        const tx = px + dx * mid * k, ty = py + dy * mid * k;
        if (tx > fs && ty > fs && tx < cv.width - fs && ty < cv.height - fs && Math.abs(cx + dx * mid - g.card / 2) < g.card / 2 - 2 && Math.abs(cy - dy * mid - g.card / 2) < g.card / 2 - 2) ctx.fillText(String(r), tx, ty);
      }
    }
  }
  // Treffer
  const rr = g.cal / 2 * k, red = '#e8251a';
  for (const h of o.ghost || []) {
    ctx.beginPath(); ctx.arc(X(h.x), Y(h.y), rr, 0, 7);
    ctx.fillStyle = 'rgba(120,130,138,.55)'; ctx.fill();
  }
  o.shots.forEach((s, i) => {
    const isLast = s.id === o.last, isSel = s.id === o.sel, cur = o.curSer == null || s.s === o.curSer;
    ctx.beginPath(); ctx.arc(X(s.x), Y(s.y), rr, 0, 7);
    ctx.fillStyle = isLast ? red : cur ? 'rgba(232,37,26,.62)' : 'rgba(90,170,255,.55)';
    if (o.heat) ctx.fillStyle = 'rgba(232,37,26,.28)';
    if (o.view !== 'diff' || o.heat) ctx.fill();
    if (!o.heat) {
      ctx.lineWidth = Math.max(1.5, 0.25 * k); ctx.strokeStyle = isSel ? '#ffe14d' : '#fff'; ctx.stroke();
      if (rr > 8) { ctx.fillStyle = '#fff'; ctx.font = `700 ${Math.round(rr * 1.05)}px Inter, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(String(s.n), X(s.x), Y(s.y) + 0.5); }
    }
    if (isSel) { ctx.lineWidth = 2 * dpr; ctx.strokeStyle = '#ffe14d'; ctx.beginPath(); ctx.arc(X(s.x), Y(s.y), rr + 4 * dpr, 0, 7); ctx.stroke(); }
  });
  if (o.mpi) {
    const mx = X(o.mpi.x), my = Y(o.mpi.y), a = 7 * dpr;
    ctx.lineWidth = 2.5 * dpr; ctx.strokeStyle = '#21d07a';
    ctx.beginPath(); ctx.moveTo(mx - a, my); ctx.lineTo(mx + a, my); ctx.moveTo(mx, my - a); ctx.lineTo(mx, my + a); ctx.stroke();
  }
  return { k, vb, X, Y, cx, cy };
}
const DEMO = [[3.1, 2.2], [-4.4, -1.5], [1.2, -6.8], [7.5, 4.9], [-2.3, 9.1]].map(([x, y], i) => ({ id: 'd' + i, n: i + 1, x, y, s: 1 }));
let tview = null;
function geo() { const st = S.settings, [cx, cy] = center(); return { type: st.type || 'rings', zs: S.calib?.zs || 1, card: st.card, r10: st.r10, w: st.w, black: st.black, grey: st.grey || 0, cal: st.cal, cx, cy }; }
function drawMain() {
  const ss = S.session, demo = !S.calib && !ss.shots.length;
  const shots = demo ? DEMO : ss.shots.filter(s => (s.c || 1) === S.card.n), curSer = ss.series;
  const sers = shots.filter(s => s.s === curSer);
  tview = drawTarget($('tgt'), {
    tg: geo(), shots, curSer: demo ? null : curSer, last: shots.at(-1)?.id, sel, view: S.view, zoom: S.zoom,
    img: viewCv, mask: maskCv, ghost: S.card.holes.filter(h => !ss.shots.some(s => s.id === h.id)),
    mpi: sers.length > 1 ? mean(sers) : null
  });
}

// ---------- Statistik ----------
function mean(sh) { let x = 0, y = 0; for (const s of sh) { x += s.x; y += s.y; } return { x: x / sh.length, y: y / sh.length }; }
function spread(sh) { let m = 0; for (let i = 0; i < sh.length; i++) for (let j = i + 1; j < sh.length; j++) m = Math.max(m, Math.hypot(sh[i].x - sh[j].x, sh[i].y - sh[j].y)); return m; }
function clock(x, y) { let h = Math.round(Math.atan2(x, y) / (2 * Math.PI) * 12); h = ((h % 12) + 12) % 12; return h || 12; }
function lage(p) {
  const a = [];
  if (Math.abs(p.x) >= 0.05) a.push(`${fmt(Math.abs(p.x))} mm ${p.x > 0 ? 'rechts' : 'links'}`);
  if (Math.abs(p.y) >= 0.05) a.push(`${fmt(Math.abs(p.y))} mm ${p.y > 0 ? 'hoch' : 'tief'}`);
  return a.join(' · ') || 'mittig';
}
const sums = sh => ({ ring: sh.reduce((a, s) => a + s.ring, 0), dec: sh.reduce((a, s) => a + s.dec, 0) });

// ---------- Darstellung ----------
function render() {
  const ss = S.session, demo = !S.calib && !ss.shots.length;
  $('empty').hidden = !!S.calib; $('demoTag').hidden = !demo; $('viewBar').hidden = !S.calib;
  for (const b of $('viewSeg').children) { b.setAttribute('aria-pressed', String(b.dataset.k === S.view)); b.disabled = b.dataset.k !== 'graph' && !viewCv; }
  $('bZoom').setAttribute('aria-pressed', String(S.zoom));
  drawMain();
  const shots = demo ? DEMO.map(s => ({ ...s, ...Core.score(Math.hypot(s.x, s.y), tgt()) })) : ss.shots;
  const last = demo ? shots.at(-1) : shots.filter(s => (s.c || 1) === S.card.n).at(-1), Z = isZones() && !demo, zs = S.calib?.zs || 1;
  if (last && Z) {
    const z = zoneShow(last, zs), inC = Core.zoneOf(...zuv(last, zs), 0);
    $('lastDec').textContent = z === '-' ? '✕' : z;
    $('lastRing').textContent = `Schuss ${last.n} · ${ZN[z]}`;
    $('lastPos').textContent = `${fmt(Math.hypot(last.x, last.y))} mm von der Mitte${z !== inC ? ' · Berührung' : ''}${last.same ? ' · selbes Loch' : last.m ? ' · manuell' : ''}`;
  } else if (last) {
    $('lastDec').textContent = fmt(last.dec);
    $('lastRing').textContent = demo ? `Beispiel · ${last.ring}er` : `Schuss ${last.n} · ${last.ring}er`;
    $('lastPos').textContent = `${clock(last.x, last.y)} Uhr · ${fmt(Math.hypot(last.x, last.y))} mm von der Mitte${last.same === 2 ? ' · selbes Loch, geschätzt' : last.same ? ' · selbes Loch' : last.m ? ' · manuell' : ''}`;
  } else {
    $('lastDec').textContent = '–'; $('lastRing').textContent = shots.length ? 'Neue Scheibe' : 'Noch kein Schuss';
    $('lastPos').textContent = !S.calib ? 'Richte zuerst die Scheibe ein' : L.timer ? 'Live-Erkennung läuft' : 'Schießen, dann „Foto nach Schuss“';
  }
  const t = sums(shots);
  if (Z) {
    const c = { A: 0, B: 0, C: 0, X: 0 }; for (const s of shots) { const z = zoneShow(s, zs); c['ABC'.includes(z) ? z : 'X']++; }
    $('fSum').textContent = c.A; $('fDec').textContent = c.B; $('fAvg').textContent = c.C; $('fN').textContent = c.X;
    $('fSumL').textContent = 'Alpha'; $('fDecL').textContent = 'Bravo'; $('fAvgL').textContent = 'Charlie'; $('fNL').textContent = 'Delta/Fehler';
  } else {
    $('fSum').textContent = t.ring; $('fDec').textContent = fmt(t.dec); $('fN').textContent = shots.length;
    $('fAvg').textContent = shots.length ? fmt(t.dec / shots.length) : '–';
    $('fSumL').textContent = 'Ringe'; $('fDecL').textContent = 'Zehntel'; $('fAvgL').textContent = 'Ø Schuss'; $('fNL').textContent = 'Schüsse';
  }
  const cur = shots.filter(s => s.s === (demo ? 1 : ss.series));
  const svg = $('mpiSvg');
  if (cur.length > 1) {
    const m = mean(cur), sp = spread(cur), sc = 26 / Math.max(8, Math.hypot(m.x, m.y) * 1.3, sp * 0.6);
    $('mpiTxt').textContent = 'Treffpunkt ' + lage(m);
    $('mpiSub').textContent = `Streukreis ${fmt(sp + S.settings.cal)} mm außen · ${demo ? 'Beispiel' : 'Serie ' + ss.series}`;
    svg.innerHTML = `<circle r="30" fill="none" stroke="currentColor" stroke-opacity=".35"/><circle r="15" fill="none" stroke="currentColor" stroke-opacity=".25"/>` +
      cur.map(s => `<circle cx="${(s.x * sc).toFixed(1)}" cy="${(-s.y * sc).toFixed(1)}" r="2.4" fill="#e8251a"/>`).join('') +
      `<path d="M${(m.x * sc - 5).toFixed(1)} ${(-m.y * sc).toFixed(1)}h10M${(m.x * sc).toFixed(1)} ${(-m.y * sc - 5).toFixed(1)}v10" stroke="#21d07a" stroke-width="2.5"/>`;
  } else {
    $('mpiTxt').textContent = 'Treffpunktlage'; $('mpiSub').textContent = 'Ab zwei Schüssen der laufenden Serie';
    svg.innerHTML = '<circle r="30" fill="none" stroke="currentColor" stroke-opacity=".35"/><circle r="15" fill="none" stroke="currentColor" stroke-opacity=".25"/>';
  }
  // Serien
  const groups = {};
  for (const s of shots) (groups[s.s] ||= []).push(s);
  const keys = Object.keys(groups).map(Number).sort((a, b) => b - a);
  $('series').innerHTML = keys.map(k => {
    const g = groups[k], su = sums(g);
    const head = Z ? g.filter(s => 'ABC'.includes(zoneShow(s, zs))).length + ' von ' + g.length + ' in A–C' : `${su.ring} · ${fmt(su.dec)}`;
    return `<div class="ser"><h3><span>Serie ${k}${k === ss.series && !demo ? ' · läuft' : ''}</span><span>${head}</span></h3><div class="chips">` +
      g.map(s => `<button class="chip${s.id === last?.id ? ' last' : ''}" data-id="${esc(s.id)}" aria-pressed="${s.id === sel}">${Z ? zoneShow(s, zs).replace('-', '✕') : fmt(s.dec)}<small>${s.n}${s.same === 2 ? ' ≈' : s.same ? ' =' : ''}</small></button>`).join('') + '</div></div>';
  }).join('') || '';
  $('bUndo').disabled = !undo.length;
  $('bNextSer').disabled = !cur.length || demo;
  $('bSave').disabled = !ss.shots.length;
  $('bRealign').disabled = !S.calib;
  $('bManual').disabled = !S.calib;
  $('bManual').setAttribute('aria-pressed', String(manual));
  $('bManual').innerHTML = manual ? '<span class="lg">Fertig setzen</span><span class="sm">Fertig</span>' : '<span class="lg">Treffer setzen</span><span class="sm">Setzen</span>';
  const live = !!L.timer;
  $('acts').hidden = !S.calib && !canLive;
  $('bShot').hidden = canLive || !S.calib; $('bPick').hidden = live || !S.calib; $('bLive').hidden = !canLive;
  $('bLive').innerHTML = live ? 'Live stoppen' : S.calib?.live ? '<span class="lg">Live fortsetzen</span><span class="sm">Live weiter</span>' : 'Live starten';
  $('bLive').classList.toggle('dark', live); $('bLive').classList.toggle('pri', !live);
  const sh = ss.shots.find(s => s.id === sel);
  $('selbar').hidden = !sh;
  if (sh) $('selTxt').textContent = Z ? `Schuss ${sh.n} · ${ZN[zoneShow(sh, zs)]}` : `Schuss ${sh.n} · ${fmt(sh.dec)} (${sh.ring}er)`;
  $('drill').hidden = !(canLive && S.calib);
  renderDrill();
  if (manual) $('info').textContent = 'Tippe auf die Scheibe, um einen Treffer zu setzen.';
  renderShooters();
}
function renderShooters() {
  const o = S.shooters.map(n => `<option${n === S.shooter ? ' selected' : ''}>${esc(n)}</option>`).join('') + '<option value="__add">+ Schütze hinzufügen</option>';
  $('shooter').innerHTML = o;
  $('names').innerHTML = S.shooters.map((n, i) => `<span>${esc(n)}<button data-i="${i}" aria-label="${esc(n)} entfernen"${S.shooters.length < 2 ? ' disabled' : ''}>×</button></span>`).join('');
}

// ---------- Toast ----------
let toastT = 0;
function toast(msg, act, fn, act2, fn2) {
  $('toastTxt').textContent = msg;
  const b = $('toastAct'), b2 = $('toastAct2');
  b.hidden = !act; b.textContent = act || '';
  b.onclick = () => { $('toast').hidden = true; fn?.(); };
  b2.hidden = !act2; b2.textContent = act2 || '';
  b2.onclick = () => { $('toast').hidden = true; fn2?.(); };
  $('toast').hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => { $('toast').hidden = true; }, act ? 7000 : 3500);
}

// ---------- Interaktion Zielscheibe ----------
function evMm(e) {
  const cv = $('tgt'), r = cv.getBoundingClientRect(), dpr = cv.width / r.width;
  const px = (e.clientX - r.left) * dpr, py = (e.clientY - r.top) * dpr, v = tview;
  return { x: px / v.k + v.vb[0] - v.cx, y: v.cy - (py / v.k + v.vb[1]) };
}
let drag = null;
$('tgt').addEventListener('pointerdown', e => {
  if (!tview || !S.calib) return;
  const p = evMm(e);
  if (manual) { addShots([p], true); return; }
  let best = null, bd = Math.max(4, 14 / tview.k * (window.devicePixelRatio || 1));
  for (const s of S.session.shots) { const d = Math.hypot(s.x - p.x, s.y - p.y); if (d < bd) { bd = d; best = s; } }
  sel = best ? best.id : null;
  if (best) { drag = { id: best.id, p0: p, x0: best.x, y0: best.y, moved: false }; $('tgt').setPointerCapture(e.pointerId); }
  render();
});
$('tgt').addEventListener('pointermove', e => {
  if (!drag) return;
  const p = evMm(e), dx = p.x - drag.p0.x, dy = p.y - drag.p0.y;
  if (!drag.moved && Math.hypot(dx, dy) * tview.k < 8) return;
  if (!drag.moved) { pushUndo(); drag.moved = true; }
  const s = S.session.shots.find(s => s.id === drag.id), h = S.card.holes.find(h => h.id === drag.id);
  s.x = r2(drag.x0 + dx); s.y = r2(drag.y0 + dy); if (h) { h.x = s.x; h.y = s.y; }
  Object.assign(s, Core.score(Math.hypot(s.x, s.y), tgt()));
  render();
});
const endDrag = () => { if (drag?.moved) save(); drag = null; };
$('tgt').addEventListener('pointerup', endDrag);
$('tgt').addEventListener('pointercancel', endDrag);
function setManual(on) { manual = on; sel = null; if (!on) $('info').textContent = ''; render(); }
function doUndo() {
  const u = undo.pop(); if (!u) return;
  const o = JSON.parse(u);
  S.session.shots = o.shots; S.card.holes = o.holes; S.session.series = o.series;
  sel = null; save(); render();
}
function delSel() {
  if (!sel) return;
  pushUndo();
  S.session.shots = S.session.shots.filter(s => s.id !== sel);
  S.card.holes = S.card.holes.filter(h => h.id !== sel);
  S.session.shots.forEach((s, i) => s.n = i + 1);
  sel = null; save(); render();
}
$('series').addEventListener('click', e => { const b = e.target.closest('.chip'); if (!b) return; sel = sel === b.dataset.id ? null : b.dataset.id; render(); });
$('viewSeg').addEventListener('click', e => { const b = e.target.closest('button'); if (!b || b.disabled) return; S.view = b.dataset.k; save(); render(); });
$('bZoom').onclick = () => { S.zoom = !S.zoom; save(); render(); };
$('bShot').onclick = () => { if (!S.calib) return openSetup('new'); $('inShot').click(); };
$('bPick').onclick = () => { if (!S.calib) return openSetup('new'); $('inShots').click(); };
$('inShot').onchange = e => { const f = e.target.files; if (f?.length) processFiles(f); e.target.value = ''; };
$('inShots').onchange = e => { const f = e.target.files; if (f?.length) processFiles(f); e.target.value = ''; };
$('bManual').onclick = () => setManual(!manual);
$('bUndo').onclick = doUndo;
$('bDel').onclick = delSel;
$('bDesel').onclick = () => { sel = null; render(); };
$('bSetup0').onclick = () => openSetup('new');
$('bNewCard').onclick = () => openSetup('new');
$('bRealign').onclick = () => openSetup('realign');
$('bNextSer').onclick = () => { pushUndo(); S.session.series++; save(); render(); toast(`Serie ${S.session.series} beginnt`); };
$('bSave').onclick = async () => { const n = S.session.shots.length; await saveSession(); toast(`Training mit ${n} Schüssen gespeichert`); };

// ---------- Schützen ----------
$('shooter').onchange = async e => {
  const v = e.target.value;
  if (v === '__add') { renderShooters(); showView('set'); $('newName').focus(); return; }
  if (v === S.shooter) return;
  const prev = S.shooter, had = S.session.shots.length;
  if (had) await saveSession();
  S.shooter = v; S.session.shooter = v; save(); render();
  toast(had ? `Training von ${prev} gespeichert. Jetzt schießt ${v}.` : `Jetzt schießt ${v}.`);
};
$('bAddName').onclick = () => {
  const n = $('newName').value.trim().slice(0, 40);
  if (!n || S.shooters.includes(n)) return;
  S.shooters.push(n); $('newName').value = ''; save(); renderShooters(); Store.saveShooters();
};
$('newName').addEventListener('keydown', e => { if (e.key === 'Enter') $('bAddName').click(); });
$('names').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b || S.shooters.length < 2) return;
  const n = S.shooters[+b.dataset.i];
  S.shooters.splice(+b.dataset.i, 1);
  if (S.shooter === n) { S.shooter = S.shooters[0]; S.session.shooter = S.shooter; }
  save(); render(); Store.saveShooters();
});

// ---------- Ansichten ----------
function showView(v) {
  for (const b of document.querySelectorAll('.tabs button')) b.setAttribute('aria-selected', String(b.dataset.v === v));
  $('v-train').hidden = v !== 'train'; $('v-hist').hidden = v !== 'hist'; $('v-set').hidden = v !== 'set';
  if (v === 'train') render(); if (v === 'hist') renderHist(); if (v === 'set') renderSet();
}
document.querySelector('.tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) showView(b.dataset.v); });

// ---------- Einstellungen ----------
function renderSet() {
  const st = S.settings;
  $('stPreset').innerHTML = Object.entries(PRESETS).map(([k, p]) => `<option value="${k}"${k === st.preset ? ' selected' : ''}>${esc(p.name)}</option>`).join('');
  $('stCard').value = st.card; $('stR10').value = r2(st.r10 * 2); $('stW').value = st.w; $('stBlack').value = st.black; $('stCal').value = st.cal;
  $('stSeries').value = String(st.series); $('stSens').value = st.sens; $('stMin').value = st.minThr;
  $('stSensV').textContent = st.sens; $('stMinV').textContent = st.minThr;
  $('liveSet').hidden = !canLive; $('stMic').checked = !!st.mic; $('stMicThr').value = st.micThr; $('stMicV').textContent = fmt(st.micThr, 2);
  $('liveNote').textContent = canLive
    ? 'Verfügbar. Über „Live-Kamera“ erkennt die App Treffer ohne Fotos. Das Handy bleibt auf dem Stativ, der Bildschirm bleibt an. Mit Mikrofon schaut sie nach jedem Knall auf die Scheibe, sonst laufend.'
    : 'Innerhalb von Claude ist die Kamera für Seiten gesperrt, deshalb arbeitet die App hier mit Fotos. Öffnest du dieselbe Datei direkt in Safari (zum Beispiel über GitHub Pages), erscheint der Live-Modus.';
}
function applyPreset(k) {
  const p = PRESETS[k]; S.settings.preset = k;
  if (p.card) Object.assign(S.settings, p.type === 'zones' ? { card: p.card, type: 'zones' } : { card: p.card, r10: p.r10, w: p.w, black: p.black, grey: p.grey || 0, type: 'rings' });
}
$('stPreset').onchange = e => {
  const old = S.settings.card; applyPreset(e.target.value);
  if (S.settings.card !== old && S.calib) { S.calib = null; ref = null; viewCv = null; toast('Kartengröße geändert: Scheibe bitte neu einrichten.'); }
  rescore(); save(); renderSet();
};
const numSet = (id, key, f = v => v) => $(id).addEventListener('change', e => {
  const v = parseFloat(String(e.target.value).replace(',', '.'));
  if (!isFinite(v) || v <= 0) return renderSet();
  const old = S.settings.card;
  S.settings[key] = f(v); S.settings.preset = 'custom';
  if (key === 'card' && v !== old && S.calib) { S.calib = null; ref = null; viewCv = null; toast('Kartengröße geändert: Scheibe bitte neu einrichten.'); }
  rescore(); save(); renderSet();
});
numSet('stCard', 'card', v => Math.round(v)); numSet('stR10', 'r10', v => v / 2); numSet('stW', 'w'); numSet('stBlack', 'black', v => Math.max(1, Math.min(10, Math.round(v))));
$('stCal').addEventListener('change', e => { const v = parseFloat(String(e.target.value).replace(',', '.')); if (v > 0) { S.settings.cal = v; rescore(); save(); } renderSet(); });
$('stSeries').onchange = e => { S.settings.series = +e.target.value; save(); };
$('stSens').oninput = e => { S.settings.sens = +e.target.value; $('stSensV').textContent = e.target.value; save(); };
$('stMic').onchange = e => { S.settings.mic = e.target.checked; save(); if (!e.target.checked) { micStop(); $('micBox').hidden = true; } };
$('stMicThr').oninput = e => { S.settings.micThr = +e.target.value; $('stMicV').textContent = fmt(+e.target.value, 2); save(); };
$('stMin').oninput = e => { S.settings.minThr = +e.target.value; $('stMinV').textContent = e.target.value; save(); };

// ---------- Einrichten ----------
let SU = null;
function openSetup(mode) {
  if (L.stream) liveStopLoop();
  SU = { mode, step: 1, liveWas: !!L.stream };
  $('suTitle').textContent = mode === 'realign' ? 'Neu ausrichten' : 'Scheibe einrichten';
  $('su1Txt').textContent = canLive
    ? 'Handy aufs Stativ: Rückseite mit den Kameras zur Scheibe, Bildschirm zu dir. Dann Live-Kamera starten, zoomen, bis die Scheibe groß im Bild ist, und „Bild übernehmen“.'
    : mode === 'realign'
    ? 'Fotografiere die Scheibe in ihrem jetzigen Zustand. Die bisherigen Treffer dieser Scheibe bleiben erhalten.'
    : 'Fotografiere die leere Scheibe vom Stativ aus. Alle weiteren Fotos müssen aus derselben Position kommen.';
  $('suLive').hidden = !canLive; $('suCam').hidden = canLive;
  $('suLiveBox').hidden = true;
  $('setup').hidden = false; document.body.style.overflow = 'hidden';
  suStep(1);
}
function closeSetup() {
  $('setup').hidden = true; document.body.style.overflow = '';
  if (SU?.el?.src?.startsWith('blob:')) URL.revokeObjectURL(SU.el.src);
  const resume = L.stream && S.calib && ref && (SU?.live || (SU?.liveWas && !SU?.done));
  SU = null;
  if (resume) liveRunLoop(); else if (L.stream) liveStop();
  render();
}
function suStep(n) {
  SU.step = n;
  for (const i of [1, 2, 3]) { $('su' + i).hidden = i !== n; $('sp' + i).classList.toggle('on', i <= n); }
  $('sp3').textContent = isZones() ? '3 Zonen' : '3 Ringe';
  if (n === 2) { renderPresetSel(); requestAnimationFrame(drawCorners); }
  if (n === 3) requestAnimationFrame(drawRings);
  $('setup').scrollTop = 0;
}
function renderPresetSel() {
  $('suPreset').innerHTML = Object.entries(PRESETS).map(([k, p]) => `<option value="${k}"${k === S.settings.preset ? ' selected' : ''}>${esc(p.name)}${k === 'custom' ? ` (${S.settings.card} mm)` : ''}</option>`).join('');
}
$('suPreset').onchange = e => { applyPreset(e.target.value); rescore(); save(); updateResNote(); };
$('suClose').onclick = closeSetup;
$('suCam').onclick = () => $('inRefCam').click();
$('suPick').onclick = () => $('inRef').click();
const onRef = async e => {
  const f = e.target.files?.[0]; e.target.value = '';
  if (!f) return;
  try { const el = await loadImage(f); setupSource(el); } catch (err) { toast(err.message); }
};
$('inRefCam').onchange = onRef; $('inRef').onchange = onRef;
function setupSource(el) {
  const [iw, ih] = dims(el);
  SU.el = el; SU.iw = iw; SU.ih = ih;
  const sc = Math.min(1, 1600 / Math.max(iw, ih));
  const pv = document.createElement('canvas'); pv.width = Math.round(iw * sc); pv.height = Math.round(ih * sc);
  pv.getContext('2d').drawImage(el, 0, 0, pv.width, pv.height);
  SU.prev = pv;
  SU.rot = 0; SU.inherit = false;
  if (S.calib && S.calib.iw === iw && S.calib.ih === ih) {
    // bisherige Ecken nehmen (laufen im Livebetrieb mit) und per Bildvergleich auf die jetzige Lage nachziehen
    const base = trackCorners(el) || S.calib.corners;
    SU.corners = Core.orderCorners(base.map(p => p.slice()));
    for (let k = 0; k < 4; k++) if (rotCorners(SU.corners, k).every((p, i) => Math.hypot(p[0] - base[i][0], p[1] - base[i][1]) < 1)) SU.rot = k;
    SU.inherit = true;
  } else SU.corners = autoCorners() || [[iw * .3, ih * .2], [iw * .7, ih * .2], [iw * .7, ih * .8], [iw * .3, ih * .8]];
  suStep(2);
}
// Ecken um k Vierteldrehungen weiterreichen: dreht das entzerrte Bild jeweils um 90° im Uhrzeigersinn
function rotCorners(cs, k) { let c = cs.map(p => p.slice()); for (let i = 0; i < ((k % 4) + 4) % 4; i++) c = [c[3], c[0], c[1], c[2]]; return c; }
const finalCorners = () => rotCorners(SU.corners, SU.rot || 0);
// Ecken der bisherigen Einrichtung auf ein neues Bild nachziehen: Bildvergleich mit der Referenz, wie im Livebetrieb
function trackCorners(el) {
  try {
    if (!ref || !S.calib) return null;
    const corners = cornersFor(el); if (!corners) return null;
    const { data, M, W, c } = prep(el, corners);
    if (ref.img.w !== W) return null;
    const g = Core.gray(Core.warp(data, M, W, W));
    const al = Core.align(ref.gray, g, W, W, Math.round(25 * PPM));
    if (al.edge) return null;
    const rf = Core.refine(ref.gray, g, W, W, al.dx, al.dy), Mf = Core.mul(M, rf.aff), f = dims(el)[0] / S.calib.iw;
    return [[0, 0], [W, 0], [W, W], [0, W]].map(([u, v]) => { const [x, y] = Core.apply(Mf, u, v); return [r2((x + c.x) / f), r2((y + c.y) / f)]; });
  } catch { return null; }
}
function autoCorners() {
  const f = 480 / Math.max(SU.iw, SU.ih), w = Math.round(SU.iw * f), h = Math.round(SU.ih * f);
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d', { willReadFrequently: true }); ctx.drawImage(SU.prev, 0, 0, w, h);
  const c = Core.findCard(ctx.getImageData(0, 0, w, h).data, w, h);
  if (!c) return null;
  const area = Math.abs((c[2][0] - c[0][0]) * (c[3][1] - c[1][1]) - (c[3][0] - c[1][0]) * (c[2][1] - c[0][1])) / 2;
  if (area < 0.03 * w * h) return null;
  return Core.orderCorners(c.map(([x, y]) => [x / f, y / f]));
}
$('suAuto').onclick = () => { const c = autoCorners(); if (c) { SU.corners = c; drawCorners(); } else toast('Keine helle Scheibe gefunden. Bitte Ecken von Hand setzen.'); };
let cv2 = null;
function drawCorners() {
  if (!SU?.prev) return;
  const cv = $('cCv'), box = Math.min($('su2').clientWidth, 900);
  const sc = Math.min(box / SU.iw, (window.innerHeight * 0.62) / SU.ih), dpr = Math.min(3, window.devicePixelRatio || 1);
  const cw = Math.round(SU.iw * sc), ch = Math.round(SU.ih * sc);
  cv.style.width = cw + 'px'; cv.style.height = ch + 'px'; cv.width = cw * dpr; cv.height = ch * dpr;
  const ctx = cv.getContext('2d'); ctx.setTransform(dpr * sc, 0, 0, dpr * sc, 0, 0);
  ctx.drawImage(SU.prev, 0, 0, SU.iw, SU.ih);
  const c = SU.corners, u = 1 / sc;
  ctx.lineWidth = 2 * u; ctx.strokeStyle = '#e8251a';
  ctx.beginPath(); c.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)); ctx.closePath(); ctx.stroke();
  c.forEach(([x, y], i) => {
    ctx.beginPath(); ctx.arc(x, y, 15 * u, 0, 7); ctx.fillStyle = 'rgba(232,37,26,.25)'; ctx.fill();
    ctx.lineWidth = 2 * u; ctx.strokeStyle = SU.drag?.i === i ? '#ffe14d' : '#fff'; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x - 6 * u, y); ctx.lineTo(x + 6 * u, y); ctx.moveTo(x, y - 6 * u); ctx.lineTo(x, y + 6 * u); ctx.stroke();
  });
  cv2 = { sc };
  updateResNote();
}
function updateResNote() {
  if (!SU?.corners) return;
  const c = SU.corners, side = (Math.hypot(c[1][0] - c[0][0], c[1][1] - c[0][1]) + Math.hypot(c[2][0] - c[1][0], c[2][1] - c[1][1]) + Math.hypot(c[3][0] - c[2][0], c[3][1] - c[2][1]) + Math.hypot(c[0][0] - c[3][0], c[0][1] - c[3][1])) / 4;
  const ppm = side / S.settings.card, hole = ppm * S.settings.cal;
  const n = $('resNote');
  n.className = 'note' + (ppm < 2 ? ' warn' : '');
  n.textContent = `Auflösung ca. ${fmt(ppm)} Pixel pro mm, ein Loch hat etwa ${Math.round(hole)} Pixel Durchmesser. ` + (ppm < 2 ? 'Das ist zu wenig, Treffer werden so nicht erkannt: ' + (SU.live ? 'zurück, Telekamera wählen oder Zoom erhöhen.' : 'Zoom erhöhen oder näher heran.') : ppm < 3.5 ? 'Reicht, mehr Zoom macht es genauer.' : 'Gut.');
}
function cEv(e) { const r = $('cCv').getBoundingClientRect(); return [(e.clientX - r.left) / cv2.sc, (e.clientY - r.top) / cv2.sc]; }
$('cCv').addEventListener('pointerdown', e => {
  if (!cv2) return;
  const p = cEv(e); let bi = 0, bd = 1e9;
  SU.corners.forEach(([x, y], i) => { const d = Math.hypot(x - p[0], y - p[1]); if (d < bd) { bd = d; bi = i; } });
  if (bd * cv2.sc > 90) return;
  SU.drag = { i: bi, p0: p, c0: SU.corners[bi].slice() };
  $('cCv').setPointerCapture(e.pointerId);
  drawCorners(); drawLoupe();
});
$('cCv').addEventListener('pointermove', e => {
  if (!SU?.drag) return;
  const p = cEv(e), d = SU.drag;
  SU.corners[d.i] = [Math.max(0, Math.min(SU.iw, d.c0[0] + (p[0] - d.p0[0]))), Math.max(0, Math.min(SU.ih, d.c0[1] + (p[1] - d.p0[1])))];
  drawCorners(); drawLoupe();
});
const cUp = () => { if (SU) { if (SU.drag) SU.corners = Core.orderCorners(SU.corners); SU.drag = null; } $('loupe').hidden = true; drawCorners(); };
$('cCv').addEventListener('pointerup', cUp); $('cCv').addEventListener('pointercancel', cUp);
function drawLoupe() {
  const lp = $('loupe'), d = SU.drag; if (!d) return;
  const [x, y] = SU.corners[d.i], dpr = Math.min(3, window.devicePixelRatio || 1), S0 = 128;
  lp.hidden = false; lp.width = S0 * dpr; lp.height = S0 * dpr;
  const cvR = $('cCv').getBoundingClientRect(), left = x * cv2.sc < cvR.width / 2;
  lp.style.left = left ? '' : '8px'; lp.style.right = left ? '8px' : ''; lp.style.top = (y * cv2.sc < cvR.height / 2 ? cvR.height - S0 - 8 : 8) + 'px';
  const ctx = lp.getContext('2d'), span = S0 / (cv2.sc * 5);
  ctx.imageSmoothingEnabled = true;
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, lp.width, lp.height);
  ctx.drawImage(SU.el, x - span / 2, y - span / 2, span, span, 0, 0, lp.width, lp.height);
  ctx.strokeStyle = '#e8251a'; ctx.lineWidth = 1.5 * dpr; const m = lp.width / 2;
  ctx.beginPath(); ctx.moveTo(m - 18 * dpr, m); ctx.lineTo(m + 18 * dpr, m); ctx.moveTo(m, m - 18 * dpr); ctx.lineTo(m, m + 18 * dpr); ctx.stroke();
}
function suWarp() {
  const W = Math.round(S.settings.card * PPM);
  const { data, M } = prep(SU.el, finalCorners());
  SU.ref = Core.warp(data, M, W, W);
  SU.view = toCanvas(SU.ref);
  const fc = Core.findCenter(SU.ref, PPM);
  SU.center = fc.ok ? [fc.x / PPM, fc.y / PPM] : [S.settings.card / 2, S.settings.card / 2];
  return fc;
}
$('suRot').onclick = () => { SU.rot = ((SU.rot || 0) + 1) % 4; suWarp(); if (isZones()) zoneFitNow(); drawRings(); };
$('suZs').oninput = e => { SU.zs = +e.target.value; drawRings(); };
function zoneFitNow() {
  const f = Core.fitTemplate(SU.ref, PPM, S.settings.card);
  SU.center = [f.tx, f.ty]; SU.zs = f.s;
  return f;
}
function setupZones() {
  suWarp();
  let f = zoneFitNow();
  SU.autoRot = !!f.k;
  // Schablone gedreht gefunden: Bild aufrichten und neu anlegen
  if (f.k) { SU.rot = ((SU.rot || 0) + 4 - f.k) % 4; suWarp(); f = zoneFitNow(); }
  SU.zoom = false; $('suRZoom').setAttribute('aria-pressed', 'false');
  $('ringNote').textContent = (f.ok ? 'Zonen erkannt' : 'Zonen nicht sicher erkannt, bitte Lage prüfen') + (SU.autoRot ? ', Scheibe aufgerichtet.' : '.');
  suStep(3);
}
$('suNext').onclick = () => {
  const zones = isZones();
  $('su3Txt').textContent = zones ? 'Die App legt die Zonen selbst auf die Scheibe und richtet sie auf. Die roten Linien müssen auf den gedruckten Linien liegen. Ziehen verschiebt, der Regler ändert die Größe.' : 'Die App richtet die Scheibe selbst auf. Steht sie trotzdem schief, „Drehen“. Die roten Kreise müssen auf den Ringlinien liegen, Ziehen verschiebt die Mitte.';
  $('suZsRow').hidden = !zones; $('suR10Row').hidden = zones; $('suWRow').hidden = zones;
  $('suFit').textContent = zones ? 'Zonen erkennen' : 'Ringe erkennen';
  if (zones) return setupZones();
  let fc = suWarp();
  // Lage automatisch: Ringzahlen waagerecht, Aufdruck unten
  // Lage nur bei der ersten Einrichtung selbst erkennen, sonst bleibt sie wie bisher (Zahlenerkennung ist im Livebild zu unsicher)
  const o = SU.inherit ? { k: null } : Core.orientation(SU.ref, SU.center[0] * PPM, SU.center[1] * PPM, PPM);
  SU.autoRot = !!o.k;
  if (o.k) { SU.rot = ((SU.rot || 0) + o.k) % 4; fc = suWarp(); }
  SU.r10 = S.settings.r10; SU.w = S.settings.w; SU.zoom = false; $('suRZoom').setAttribute('aria-pressed', 'false');
  if (SU.mode === 'new' && fc.ok && S.settings.preset === 'custom') { fitRingsNow(false); SU.ringsSet = true; }
  let hint = '';
  if (fc.ok && S.settings.preset !== 'custom') {
    const fr = Core.fitRings(SU.ref, SU.center[0] * PPM, SU.center[1] * PPM, PPM);
    if (fr && fr.lines >= 3 && Math.abs(fr.w - S.settings.w) > 0.6) hint = ` Die Ringe sehen nach ${fmt(fr.w)} mm Abstand aus, eingestellt sind ${fmt(S.settings.w)} mm: Scheibentyp prüfen oder „Ringe erkennen“.`;
  }
  $('ringNote').textContent = (SU.autoRot ? 'Scheibe automatisch aufgerichtet. ' : '') + (fc.mirror ? 'Mitte aus Spiegel und Ringlinien bestimmt.' : fc.ok ? 'Mitte aus den Ringlinien bestimmt.' : 'Mitte nicht sicher gefunden: Kreuz bitte von Hand in die Mitte ziehen.') + hint;
  suStep(3);
};
function fitRingsNow(show) {
  const f = Core.fitRings(SU.ref, SU.center[0] * PPM, SU.center[1] * PPM, PPM);
  if (f && f.lines >= 3 && f.w > 1.5 && f.w < 16) { SU.r10 = f.r10; SU.w = f.w; if (show) $('ringNote').textContent = `${f.lines} Ringlinien erkannt.`; }
  else if (show) $('ringNote').textContent = 'Ringe nicht sicher erkannt. Bitte mit den Reglern einstellen.';
  syncRingInputs();
}
function syncRingInputs() {
  $('suR10').value = SU.r10 * 2; $('suW').value = SU.w;
  $('suR10V').textContent = fmt(SU.r10 * 2, 2) + ' mm'; $('suWV').textContent = fmt(SU.w, 2) + ' mm';
}
$('suFit').onclick = () => { if (isZones()) { const f = zoneFitNow(); $('ringNote').textContent = f.ok ? 'Zonen erkannt.' : 'Zonen nicht sicher erkannt, bitte Lage prüfen.'; } else { fitRingsNow(true); SU.ringsSet = true; } drawRings(); };
$('suRZoom').onclick = () => { SU.zoom = !SU.zoom; $('suRZoom').setAttribute('aria-pressed', String(SU.zoom)); drawRings(); };
$('suR10').oninput = e => { SU.r10 = +e.target.value / 2; SU.ringsSet = true; syncRingInputs(); drawRings(); };
$('suW').oninput = e => { SU.w = +e.target.value; SU.ringsSet = true; syncRingInputs(); drawRings(); };
let rv = null;
function drawRings() {
  if (!SU?.view) return;
  if (isZones()) return drawZonesSetup();
  syncRingInputs();
  const cv = $('rCv'), size = Math.min($('su3').clientWidth, window.innerHeight * 0.62, 720), dpr = Math.min(3, window.devicePixelRatio || 1);
  cv.style.width = size + 'px'; cv.style.height = size + 'px'; cv.width = size * dpr; cv.height = size * dpr;
  const ctx = cv.getContext('2d'), card = S.settings.card, [cx, cy] = SU.center;
  const half = SU.zoom ? Math.min(card / 2, SU.r10 + 4 * SU.w + 3) : card / 2;
  const vb = SU.zoom ? [cx - half, cy - half, 2 * half] : [0, 0, card], k = cv.width / vb[2];
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.drawImage(SU.view, -vb[0] * k, -vb[1] * k, card * k, card * k);
  ctx.strokeStyle = '#ff2a1c'; ctx.lineWidth = Math.max(1, 1.2 * dpr);
  const X = (cx - vb[0]) * k, Y = (cy - vb[1]) * k;
  for (let i = 0; i < 10; i++) { ctx.beginPath(); ctx.arc(X, Y, (SU.r10 + i * SU.w) * k, 0, 7); ctx.stroke(); }
  ctx.strokeStyle = '#21d07a'; ctx.lineWidth = 2 * dpr;
  ctx.beginPath(); ctx.moveTo(X - 10 * dpr, Y); ctx.lineTo(X + 10 * dpr, Y); ctx.moveTo(X, Y - 10 * dpr); ctx.lineTo(X, Y + 10 * dpr); ctx.stroke();
  rv = { k: k / dpr };
}
function drawZonesSetup() {
  const cv = $('rCv'), size = Math.min($('su3').clientWidth, window.innerHeight * 0.62, 720), dpr = Math.min(3, window.devicePixelRatio || 1);
  cv.style.width = size + 'px'; cv.style.height = size + 'px'; cv.width = size * dpr; cv.height = size * dpr;
  const ctx = cv.getContext('2d'), card = S.settings.card, [cx, cy] = SU.center, zs = SU.zs || 1;
  const vb = SU.zoom ? [cx - 30 * zs, cy - 30 * zs, 60 * zs] : [0, 0, card], k = cv.width / vb[2];
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.drawImage(SU.view, -vb[0] * k, -vb[1] * k, card * k, card * k);
  ctx.fillStyle = '#ff2a1c';
  const d = Math.max(1.5, 1.1 * dpr);
  for (const [u, v] of Core.templatePoints(0.6)) ctx.fillRect((cx + zs * u - vb[0]) * k - d / 2, (cy + zs * v - vb[1]) * k - d / 2, d, d);
  $('suZs').value = zs; $('suZsV').textContent = Math.round(zs * 100) + ' %';
  rv = { k: k / dpr };
}
$('rCv').addEventListener('pointerdown', e => { if (!rv) return; SU.rdrag = { x: e.clientX, y: e.clientY, c: SU.center.slice() }; $('rCv').setPointerCapture(e.pointerId); });
$('rCv').addEventListener('pointermove', e => {
  if (!SU?.rdrag) return;
  const d = SU.rdrag, f = SU.zoom ? 0.5 : 1;
  SU.center = [d.c[0] + (e.clientX - d.x) / rv.k * f, d.c[1] + (e.clientY - d.y) / rv.k * f];
  drawRings();
});
const rUp = () => { if (SU) SU.rdrag = null; };
$('rCv').addEventListener('pointerup', rUp); $('rCv').addEventListener('pointercancel', rUp);
$('suDone').onclick = () => {
  const keep = SU.mode === 'realign', old = S.calib, fin = finalCorners();
  if (keep && old) {
    // Koordinaten beziehen sich auf die Mitte der Scheibe und bleiben gültig, auch wenn Handy oder Scheibe verrutscht sind.
    // Nur eine geänderte Drehung (Vierteldrehungen im Uhrzeigersinn) wird umgerechnet.
    const dk = (((SU.rot || 0) - (old.rot || 0)) % 4 + 4) % 4;
    const turn = p => { for (let i = 0; i < dk; i++) { const x = p.x; p.x = r2(p.y); p.y = r2(-x); } };
    if (dk) {
      const ids = new Set(S.card.holes.map(h => h.id));
      S.card.holes.forEach(turn);
      S.session.shots.forEach(s => { const h = S.card.holes.find(h => h.id === s.id); if (h) { s.x = h.x; s.y = h.y; } else if ((s.c || 1) === S.card.n && !ids.has(s.id)) turn(s); });
    }
  }
  S.calib = { corners: fin.map(p => p.map(r2)), iw: SU.iw, ih: SU.ih, center: SU.center.map(v => r2(v)), live: !!SU.live, rot: SU.rot || 0, zs: isZones() ? +(SU.zs || 1).toFixed(4) : undefined };
  if (!isZones() && SU.ringsSet && (Math.abs(SU.r10 - S.settings.r10) > 0.01 || Math.abs(SU.w - S.settings.w) > 0.01)) { S.settings.r10 = r2(SU.r10); S.settings.w = r2(SU.w); S.settings.preset = 'custom'; }
  if (!keep) {
    S.card = { n: S.card.n + 1, holes: [] };
    // neue Scheibe, neue Serie
    if (S.session.shots.some(s => s.s === S.session.series)) S.session.series++;
  }
  rescore();
  setRef(SU.ref);
  maskCv = null; lastRes = null; undo = [];
  save();
  const live = SU.live; SU.done = true;
  closeSetup();
  toast(keep ? 'Neu ausgerichtet. Treffer der Scheibe bleiben erhalten.' : live ? 'Eingerichtet. Live-Erkennung läuft.' : 'Eingerichtet. Schießen, dann „Foto nach Schuss“.');
};

// ---------- Live-Kamera (nur außerhalb von Claude) ----------
const L = { stream: null, track: null, timer: 0, pending: null, busy: false, last: 0, bg: 0, shot: 0, audio: null, mic: null, wake: null };
async function liveStart(deviceId) {
  if (L.stream) L.stream.getTracks().forEach(t => t.stop());
  const v = { width: { ideal: 3840 }, height: { ideal: 2160 } };
  if (deviceId) v.deviceId = { exact: deviceId }; else v.facingMode = { ideal: 'environment' };
  try { L.stream = await navigator.mediaDevices.getUserMedia({ video: v, audio: false }); }
  catch (e) { if (!deviceId) throw e; return liveStart(); }
  L.track = L.stream.getVideoTracks()[0];
  for (const id of ['lvBig', 'lvMini']) { $(id).srcObject = L.stream; $(id).play().catch(() => {}); }
  const devs = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput');
  const curId = L.track.getSettings?.().deviceId;
  const isFront = d => /front|vorder|facetime|user/i.test(d.label);
  if (!deviceId) {
    const tele = devs.find(d => /tele/i.test(d.label) && !isFront(d));
    if (tele && tele.deviceId && tele.deviceId !== curId) return liveStart(tele.deviceId);
  }
  const cur = devs.find(d => d.deviceId === curId);
  if (cur && isFront(cur)) toast('Das ist die Frontkamera: zu wenig Auflösung für 4 m. Handy umdrehen und eine Rückkamera wählen.');
  S.liveDev = curId || null; save();
  $('lvCam').innerHTML = devs.map((d, i) => `<option value="${esc(d.deviceId)}"${d.deviceId === curId ? ' selected' : ''}>${esc(d.label || 'Kamera ' + (i + 1))}</option>`).join('');
  const cap = L.track.getCapabilities?.() || {}, z = $('lvZoom');
  if (cap.zoom) {
    z.hidden = false; z.min = cap.zoom.min; z.max = cap.zoom.max; z.step = cap.zoom.step || 0.1;
    const want = S.liveZoom?.[curId];
    if (want && want >= cap.zoom.min && want <= cap.zoom.max) try { await L.track.applyConstraints({ advanced: [{ zoom: want }] }); } catch {}
    z.value = L.track.getSettings().zoom || cap.zoom.min;
  } else z.hidden = true;
}
// Schusserkennung über das Mikrofon: kurzer, lauter Pegelsprung.
// Die Erkennung läuft im Audio-Thread (AudioWorklet), damit kein Knall verloren geht, während die Bildauswertung rechnet.
const BANG_SRC = `class Bang extends AudioWorkletProcessor {
  constructor() { super(); this.base = 0.02; this.last = -1; this.thr = 0.3; this.lvl = 0; this.n = 0; this.port.onmessage = e => { if (e.data.thr) this.thr = e.data.thr; }; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0]; if (!ch) return true;
    let pk = 0; for (let i = 0; i < ch.length; i++) { const a = ch[i] < 0 ? -ch[i] : ch[i]; if (a > pk) pk = a; }
    const thr = Math.max(this.thr, 6 * this.base);
    if (pk >= thr && currentTime - this.last > 0.3) { this.last = currentTime; this.port.postMessage({ t: currentTime }); }
    else this.base = 0.99946 * this.base + 0.00054 * Math.min(pk, 0.2);
    if (pk > this.lvl) this.lvl = pk;
    if (++this.n % 8 === 0) { this.port.postMessage({ lvl: this.lvl, thr }); this.lvl = 0; }
    return true;
  }
}
registerProcessor('bang', Bang);`;
function onBang(lag) {
  const pnow = performance.now() - lag;
  if (pnow <= (L.muteUntil || 0)) return;
  if (L.mic) L.mic.lastShot = pnow;
  L.shot = Date.now() - lag; L.bangs = (L.bangs || 0) + 1; L.pending = null; drillMic(pnow);
  if (L.timer) $('liveState').textContent = 'Live · Schuss gehört';
}
async function micStart() {
  if (L.mic || !S.settings.mic) return !!L.mic;
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, video: false });
    L.audio ||= new (window.AudioContext || window.webkitAudioContext)();
    L.audio.resume?.();
    const src = L.audio.createMediaStreamSource(s);
    try {
      if (L.audio.audioWorklet && L.wk !== L.audio) { await L.audio.audioWorklet.addModule(URL.createObjectURL(new Blob([BANG_SRC], { type: 'application/javascript' }))); L.wk = L.audio; }
      if (L.wk === L.audio) {
        const node = new AudioWorkletNode(L.audio, 'bang');
        node.port.onmessage = e => {
          const d = e.data;
          if (d.lvl !== undefined) { $('micLvl').style.width = Math.min(100, d.lvl / d.thr * 100).toFixed(0) + '%'; return; }
          onBang(Math.max(0, (L.audio.currentTime - d.t) * 1000));
        };
        src.connect(node); node.connect(L.audio.destination);
        node.port.postMessage({ thr: S.settings.micThr });
        L.mic = { s, src, node, lastShot: 0, timer: setInterval(() => node.port.postMessage({ thr: S.settings.micThr }), 1000) };
        return true;
      }
    } catch {}
    // Rückfall: Pegel im Hauptthread abfragen
    const an = L.audio.createAnalyser(); an.fftSize = 2048; // ~43 ms Puffer, länger als der Abfrageabstand
    src.connect(an);
    L.mic = { s, src, an, buf: new Float32Array(an.fftSize), base: 0.02, lastShot: 0, timer: setInterval(micPoll, 25) };
    return true;
  } catch { return false; }
}
function micStop() { if (!L.mic) return; clearInterval(L.mic.timer); try { L.mic.node?.disconnect(); L.mic.src?.disconnect(); } catch {} L.mic.s.getTracks().forEach(t => t.stop()); L.mic = null; }
function micPoll() {
  const m = L.mic; if (!m || !m.an) return;
  m.an.getFloatTimeDomainData(m.buf);
  let pk = 0; for (const v of m.buf) { const a = v < 0 ? -v : v; if (a > pk) pk = a; }
  const now = performance.now(), thr = Math.max(S.settings.micThr, 6 * m.base);
  $('micLvl').style.width = Math.min(100, pk / thr * 100).toFixed(0) + '%';
  if (pk >= thr && now - m.lastShot > 300 && now > (L.muteUntil || 0)) onBang(0);
  else m.base = 0.995 * m.base + 0.005 * Math.min(pk, 0.2);
}
async function wakeOn() { try { L.wake = await navigator.wakeLock?.request('screen'); } catch {} }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && L.timer) wakeOn(); });
$('suLive').onclick = async () => {
  try {
    L.audio ||= new (window.AudioContext || window.webkitAudioContext)();
    L.audio.resume?.();
    await liveStart();
    $('suLiveBox').hidden = false;
    if (S.settings.mic && !(await micStart())) toast('Mikrofon nicht verfügbar: Die App beobachtet die Scheibe ohne Schusserkennung.');
  } catch (e) { toast('Kamera nicht verfügbar: ' + e.message); }
};
$('bLive').onclick = async () => {
  if (L.timer) { liveStop(); render(); return; }
  L.audio ||= new (window.AudioContext || window.webkitAudioContext)();
  L.audio.resume?.();
  if (S.calib?.live && ref) {
    // gleiche Kamera wieder öffnen und mit der bestehenden Einrichtung weitermachen
    try {
      await liveStart(S.liveDev || undefined);
      const vd = $('lvMini');
      for (let i = 0; i < 40 && !vd.videoWidth; i++) await new Promise(r => setTimeout(r, 100));
      if (vd.videoWidth === S.calib.iw && vd.videoHeight === S.calib.ih) {
        await new Promise(r => setTimeout(r, 600));
        const chk = analyze(vd, false);
        if (chk.error || chk.moved || chk.res?.noisy) {
          openSetup('realign'); $('suLive').click();
          toast('Das Bild passt nicht mehr zur Einrichtung. Bitte kurz neu ausrichten, die Treffer bleiben erhalten.');
          return;
        }
        if (chk.follow) followCorners(chk);
        if (S.settings.mic) await micStart();
        liveRunLoop(); render(); toast('Live läuft weiter. Ist das Handy verrutscht: „Neu ausrichten“.');
        return;
      }
    } catch (e) { toast('Kamera nicht verfügbar: ' + e.message); return; }
  }
  openSetup(S.calib ? 'realign' : 'new');
  $('suLive').click();
};
$('lvCam').onchange = e => liveStart(e.target.value).catch(err => toast(err.message));
$('lvZoom').oninput = e => {
  const zv = +e.target.value, id = L.track?.getSettings?.().deviceId;
  L.track?.applyConstraints({ advanced: [{ zoom: zv }] }).catch(() => {});
  if (id) { S.liveZoom = { ...(S.liveZoom || {}), [id]: zv }; save(); }
};
$('lvGrab').onclick = () => {
  const vd = $('lvBig'); if (!vd.videoWidth) return;
  const cv = document.createElement('canvas'); cv.width = vd.videoWidth; cv.height = vd.videoHeight;
  cv.getContext('2d').drawImage(vd, 0, 0);
  SU.live = true;
  setupSource(cv);
};
function beep() {
  try {
    const a = L.audio; if (!a) return;
    const o = a.createOscillator(), g = a.createGain();
    o.frequency.value = 880; g.gain.value = 0.15; o.connect(g); g.connect(a.destination);
    o.start(); o.stop(a.currentTime + 0.12);
  } catch {}
}
function liveRunLoop() {
  clearInterval(L.timer);
  setTimeout(render, 0);
  L.audio?.resume?.();
  $('liveBar').hidden = false; $('micBox').hidden = !L.mic;
  $('liveState').textContent = L.mic ? 'Live · wartet auf Schuss' : 'Live · beobachtet';
  L.pending = null; L.last = Date.now(); L.shot = 0; L.bg = 0; L.bangs = 0;
  L.timer = setInterval(liveTick, 250);
  wakeOn();
}
function liveStopLoop() { clearInterval(L.timer); L.timer = 0; }
function liveStop() {
  liveStopLoop(); micStop();
  L.stream?.getTracks().forEach(t => t.stop()); L.stream = null; L.track = null;
  try { L.wake?.release(); } catch {} L.wake = null;
  $('liveBar').hidden = true;
  setTimeout(render, 0);
}
$('bLiveStop').onclick = () => { liveStop(); render(); };
function pickSameHole() {
  const holes = S.card.holes; if (!holes.length) return null;
  const ser = S.session.shots.filter(s => s.s === S.session.series && s.c === S.card.n);
  const pts = ser.length ? ser : S.session.shots.filter(s => s.c === S.card.n);
  if (!pts.length) return holes.at(-1);
  const m = mean(pts);
  return holes.reduce((b, h) => Math.hypot(h.x - m.x, h.y - m.y) < Math.hypot(b.x - m.x, b.y - m.y) ? h : b);
}
// ---------- Übung: 2 × Bravo, auf „Schießt noch“ 1 × Alpha ----------
const DR = { phase: 'idle', t0: 0, t2: 0, got: [], micT: [], extra: false, timer: 0, tick: 0, runs: [] };
function drillOnShot(shot) { if (DR.phase === 'fire' || DR.phase === 'fire2') DR.got.push({ id: shot.id, x: shot.x, y: shot.y, det: performance.now(), ph: DR.phase === 'fire' ? 1 : 2 }); }
function drillMic(t) { if (DR.phase === 'wait' || DR.phase === 'fire' || DR.phase === 'fire2') DR.micT.push(t); }
function tone(f, ms, at = 0) {
  const a = L.audio; if (!a) return;
  try { const o = a.createOscillator(), g = a.createGain(); o.frequency.value = f; g.gain.value = 0.3; o.connect(g); g.connect(a.destination); const t = a.currentTime + at; o.start(t); o.stop(t + ms / 1000); } catch {}
}
function say(txt) {
  try { if (!S.settings.voice || !window.speechSynthesis) return 0; const u = new SpeechSynthesisUtterance(txt); u.lang = 'de-DE'; u.rate = 1.15; speechSynthesis.speak(u); return 1300; } catch { return 0; }
}
// eigene Töne dürfen nicht als Schuss zählen
function signal(kind) {
  let mute = 0;
  if (kind === 'start') { tone(1000, 450); mute = Math.max(650, say('Feuer')); }
  else if (kind === 'noch') { tone(1300, 140); tone(1300, 140, 0.22); mute = Math.max(600, say('Schießt noch')); }
  else { tone(600, 300); mute = 500; }
  L.muteUntil = performance.now() + mute;
}
function setDS(cls, txt) { const e = $('drillState'); e.className = 'dstate' + (cls ? ' ' + cls : ''); e.textContent = txt; }
function drillStart() {
  if (!L.timer) { toast('Erst „Live starten“, dann den Durchgang.'); return; }
  if (DR.runs.length >= S.settings.runs) DR.runs = [];
  L.audio?.resume?.();
  Object.assign(DR, { phase: 'wait', got: [], micT: [], extra: false });
  setDS('wait', 'Bereitmachen …');
  clearTimeout(DR.timer);
  DR.timer = setTimeout(() => {
    DR.phase = 'fire'; DR.t0 = performance.now(); signal('start'); setDS('go', 'Feuer · 2 × Bravo');
    clearInterval(DR.tick); DR.tick = setInterval(drillTick, 150);
  }, 2500 + Math.random() * 2500);
  renderDrill();
}
function drillAbort() { clearTimeout(DR.timer); clearInterval(DR.tick); DR.phase = 'idle'; setDS('', 'Abgebrochen'); renderDrill(); }
function drillTick() {
  const now = performance.now(), st = S.settings, grace = 1600, n1 = DR.got.filter(g => g.ph === 1).length;
  if (DR.phase === 'fire') {
    if (n1 >= 2 || now > DR.t0 + st.dT1 * 1000 + grace) {
      if (Math.random() * 100 < st.pNoch) { DR.phase = 'fire2'; DR.extra = true; DR.t2 = now; signal('noch'); setDS('go', 'Schießt noch · Alpha'); }
      else drillFinish();
    } else setDS('go', `Feuer · 2 × Bravo · ${fmt((now - DR.t0) / 1000)} s`);
  } else if (DR.phase === 'fire2') {
    if (DR.got.some(g => g.ph === 2) || now > DR.t2 + st.dT2 * 1000 + grace) drillFinish();
    else setDS('go', `Schießt noch · Alpha · ${fmt((now - DR.t2) / 1000)} s`);
  }
}
// Schusszeit: frühester noch freier Knall bis 3,5 s vor der Erkennung des Lochs, sonst Erkennung minus 1 s
function assignShotTimes() {
  const used = new Set(), mt = DR.micT.slice().sort((a, b) => a - b);
  for (const g of DR.got) {
    const i = mt.findIndex((t, j) => !used.has(j) && t <= g.det - 250 && t >= g.det - 3500);
    if (i >= 0) { used.add(i); g.tm = mt[i]; } else g.tm = g.det - 1000;
  }
}
const shotTimes = (list, t0) => list.map(g => (g.tm - t0) / 1000);
function drillFinish() {
  clearInterval(DR.tick); DR.phase = 'done'; signal('end');
  const st = S.settings, end = performance.now() + 1;
  const p1 = DR.got.filter(g => g.ph === 1), p2 = DR.got.filter(g => g.ph === 2);
  assignShotTimes();
  const T1 = shotTimes(p1, DR.t0), T2 = DR.extra ? shotTimes(p2, DR.t2) : [];
  const rows = [];
  for (let i = 0; i < 2; i++) rows.push(p1[i] ? { need: 'B', x: p1[i].x, y: p1[i].y, t: +T1[i].toFixed(2), inTime: T1[i] >= 0 && T1[i] <= st.dT1, early: T1[i] < 0 } : { need: 'B', miss: true });
  for (let i = 2; i < p1.length; i++) rows.push({ need: '-', x: p1[i].x, y: p1[i].y, t: +T1[i].toFixed(2), early: true });
  if (DR.extra) rows.push(p2[0] ? { need: 'A', x: p2[0].x, y: p2[0].y, t: +T2[0].toFixed(2), inTime: T2[0] >= 0 && T2[0] <= st.dT2, early: T2[0] < 0 } : { need: 'A', miss: true });
  const run = { rows, at: Date.now(), zs: S.calib?.zs || 1, type: st.type || 'rings', r10: st.r10, w: st.w, ringB: st.ringB, ringA: st.ringA };
  DR.runs.push(run);
  (S.session.drills ||= []).push({ ...run, dT1: st.dT1, dT2: st.dT2 });
  save();
  const ok = runOk(run);
  setDS('', `Durchgang ${DR.runs.length}: ${ok.hits} von ${ok.of}`);
  renderDrill();
}
// Ringscheibe: Ringwert mit der Toleranz der Wertung (Lochdurchmesser = 2 × Toleranz)
const ringFor = (r, run, grade) => Core.score(Math.hypot(r.x, r.y), { r10: run.r10, w: run.w, cal: 2 * tolFor(grade) }).ring;
function hitNeed(run, r, grade = S.settings.grade) {
  if (run.type === 'rings') return ringFor(r, run, grade) >= (r.need === 'A' ? run.ringA : run.ringB);
  return zoneHit(r, r.need, run.zs, grade);
}
const showOf = (run, r) => run.type === 'rings' ? ringFor(r, run, S.settings.grade) + 'er' : (z => z === '-' ? 'Fehler' : z)(zoneShow(r, run.zs));
function runOk(run, grade = S.settings.grade) {
  let hits = 0, of = 0;
  for (const r of run.rows) { if (r.need === '-') continue; of++; if (!r.miss && !r.early && r.inTime && hitNeed(run, r, grade)) hits++; }
  return { hits, of };
}
function renderDrill() {
  if ($('drill').hidden) return;
  const st = S.settings, runs = DR.runs.slice(0, st.runs), busy = DR.phase === 'wait' || DR.phase === 'fire' || DR.phase === 'fire2';
  $('drillCnt').textContent = `${runs.length} / ${st.runs} Durchgänge`;
  $('drillRuns').innerHTML = runs.map((r, i) => `<div><b>Durchgang ${i + 1}</b>` + r.rows.map(x => {
    if (x.miss) return `<span class="bad">${x.need}: kein Treffer</span>`;
    if (x.early) return `<span class="bad">${x.need === '-' ? showOf(r, x) + ' ohne Kommando' : x.need + ': vor dem Signal'}</span>`;
    const hit = hitNeed(r, x), z = showOf(r, x);
    return `<span class="${hit && x.inTime ? 'ok' : 'bad'}">${x.need} ${hit ? '✓' : '✕'}${r.type === 'rings' || !hit ? ' ' + z : ''} ${fmt(x.t)} s${x.inTime ? '' : ' zu spät'}</span>`;
  }).join('') + `<span>→ ${runOk(r).hits}/${runOk(r).of}</span></div>`).join('');
  const sum = g => runs.reduce((a, r) => a + runOk(r, g).hits, 0), of = runs.reduce((a, r) => a + runOk(r).of, 0), tot = sum(st.grade);
  const done = runs.length >= st.runs;
  $('drillSum').innerHTML = !runs.length ? '' : (done ? (tot >= st.passHits ? `<span class="ok">Bestanden: ${tot} von ${of} Treffern</span>` : `<span class="bad">Nicht bestanden: ${tot} von ${of}, nötig ${st.passHits}</span>`) : `${tot} von ${of} Treffern bisher`) +
    `<div class="mute" style="font:500 14px Inter,sans-serif;margin-top:4px">Streng ${sum('strict')} · Berührung ${sum('touch')} · Kulanz ${sum('kulanz')}</div>`;
  $('bDrill').textContent = busy ? 'Abbrechen' : done ? 'Neue Prüfung starten' : `Durchgang ${runs.length + 1} starten`;
  for (const [id, k] of [['dT1', 'dT1'], ['dT2', 'dT2'], ['dP', 'pNoch'], ['dRuns', 'runs'], ['dPass', 'passHits'], ['dDistH', 'distH'], ['dDistU', 'distU'], ['dRB', 'ringB'], ['dRA', 'ringA']]) if (document.activeElement !== $(id)) $(id).value = st[k];
  const rings = !isZones();
  $('dRBRow').hidden = !rings; $('dRARow').hidden = !rings;
  $('drillTitle').textContent = rings ? `Übung P8 · Ringscheibe (B ab ${st.ringB}, A ab ${st.ringA})` : 'Übung P8 · Personenscheibe';
  $('dGrade').value = st.grade; $('dVoice').checked = !!st.voice;
}
$('bDrill').onclick = () => { const busy = DR.phase === 'wait' || DR.phase === 'fire' || DR.phase === 'fire2'; if (busy) drillAbort(); else drillStart(); };
$('bDrillNew').onclick = () => { drillAbort(); DR.runs = []; setDS('', 'Bereit'); renderDrill(); };
for (const [id, k, int] of [['dT1', 'dT1'], ['dT2', 'dT2'], ['dP', 'pNoch', 1], ['dRuns', 'runs', 1], ['dPass', 'passHits', 1], ['dDistH', 'distH'], ['dDistU', 'distU'], ['dRB', 'ringB', 1], ['dRA', 'ringA', 1]])
  $(id).addEventListener('change', e => { const v = parseFloat(String(e.target.value).replace(',', '.')); if (isFinite(v) && v >= 0) { S.settings[k] = int ? Math.round(v) : v; save(); } render(); });
$('dGrade').onchange = e => { S.settings.grade = e.target.value; save(); render(); };
$('dVoice').onchange = e => { S.settings.voice = e.target.checked; save(); };
function sameHits(a, b) { return a.length === b.length && a.every(p => b.some(q => Math.hypot(p.x - q.x, p.y - q.y) < 1.2)); }
function liveTick() {
  const vd = $('lvMini');
  if (L.busy || !vd.videoWidth || !S.calib || !ref || !$('setup').hidden) return;
  const now = Date.now(), since = now - L.shot;
  const inWin = L.shot > 0 && since >= 450 && since < 4000;
  // mit Mikrofon: nach dem Knall sofort, sonst alle 3 s zur Sicherheit; ohne Mikrofon laufend
  const drilling = DR.phase === 'fire' || DR.phase === 'fire2';
  const due = inWin || L.pending || now - L.bg > (drilling ? 300 : L.mic ? 3000 : 400);
  if (!due || (L.shot > 0 && since < 450)) return;
  L.busy = true; L.bg = now;
  const idle = L.mic ? 'Live · wartet auf Schuss' : 'Live · beobachtet';
  try {
    const r = analyze(vd, !!L.pending);
    if (r.error) { $('liveState').textContent = 'Live · neu einrichten'; return; }
    if (r.moved) {
      L.pending = null; $('liveState').textContent = 'Live · Bild verschoben';
      if (now - (L.movedToast || 0) > 20000) { L.movedToast = now; toast('Handy oder Scheibe stark verrutscht. Bitte neu ausrichten.', 'Neu ausrichten', () => { openSetup('realign'); $('suLive').click(); }); }
      return;
    }
    if (r.res.noisy) { L.pending = null; $('liveState').textContent = 'Live · Bewegung im Bild'; return; }
    if (!r.hits.length) {
      L.pending = null;
      // Knall gehört, kein neues Loch, aber ein altes Loch hat sich verändert: Schuss durchs selbe Loch
      const oc = r.res.oldChange?.[0], hole = oc && S.card.holes[oc.i];
      if (L.shot > 0 && since > 900 && hole) {
        L.shot = 0; L.bangs = 0; accept(r); addShots([{ x: hole.x, y: hole.y }], false, true); beep();
        const ref0 = S.session.shots.find(s => s.id === hole.id);
        $('liveState').textContent = 'Live · selbes Loch';
        toast(`Schuss durchs selbe Loch${ref0 ? ' wie Schuss ' + ref0.n : ''} gewertet.`, 'Rückgängig', doUndo);
        return;
      }
      if (L.shot > 0 && since > 2500) {
        // Knall gehört, nichts verändert: sauber durch ein vorhandenes Loch. Ohne Rückfrage werten,
        // geschätzt am Loch, das der Treffpunktlage der laufenden Serie am nächsten liegt.
        L.shot = 0; L.bangs = 0;
        const hole = pickSameHole();
        if (hole) {
          addShots([{ x: hole.x, y: hole.y }], false, 2); beep();
          const ref0 = S.session.shots.find(s => s.id === hole.id);
          $('liveState').textContent = 'Live · selbes Loch';
          toast(`Kein neues Loch: als Schuss durchs selbe Loch gewertet${ref0 ? ' (bei Schuss ' + ref0.n + ')' : ''}.`, 'Rückgängig', doUndo, 'Anderes Loch', () => { doUndo(); setManual(true); });
        } else toast('Schuss gehört, aber kein Loch gefunden.', 'Setzen', () => setManual(true));
      }
      if (!L.shot) $('liveState').textContent = idle;
      if (!L.shot && r.res.frac < 0.002 && (now - L.last > 15000 || r.follow)) { followCorners(r); setRef(r.cur, r.curB, false); L.last = now; }
      return;
    }
    if (L.pending && sameHits(r.hits, L.pending.hits)) L.pending.n++; else L.pending = { hits: r.hits, n: 1 };
    $('liveState').textContent = 'Live · prüft Treffer';
    if (L.pending.n >= 2) {
      let hits = r.hits;
      if (L.mic) {
        // mit Mikrofon zählt nur, was zu einem Knall gehört: Risse und sich bewegende Papierlappen knallen nicht
        const allow = L.bangs || 0;
        if (!allow) {
          followCorners(r); setRef(r.cur, r.curB, false); lastRes = r.res; maskCv = makeMask(r.res);
          L.pending = null; L.last = now;
          $('liveState').textContent = 'Live · Veränderung ohne Schuss';
          toast('Veränderung ohne Knall nicht gewertet (Riss im Papier?).', 'Doch werten', () => { addShots(r.hits, false); });
          return;
        }
        if (hits.length > allow) hits = [...hits].sort((a, b) => b.score - a.score).slice(0, allow);
      }
      accept(r); addShots(hits, false); beep();
      L.pending = null; L.last = now; L.shot = 0; L.bangs = 0;
      $('liveState').textContent = hits.length > 1 ? `Live · ${hits.length} Treffer` : 'Live · Treffer';
    }
  } catch (e) { $('liveState').textContent = 'Live · Fehler'; }
  finally { L.busy = false; }
}

// ---------- Speicher: Datenbank des Artefakts, sonst Browser ----------
const Store = {
  db: null, sessions: [], local: [], loaded: false, note: '',
  async init() {
    const c = window.claude;
    let db = null;
    this.local = LS.get('sessions', []); this.refresh();
    try { if (c?.use) db = await c.use('db'); } catch {}
    if (!db) { this.note = 'Verlauf wird nur in diesem Browser gespeichert.'; this.loaded = true; this.refresh(); return; }
    this.db = db;
    const t = setTimeout(() => { this.note = 'Gespeicherte Trainings sind gerade nicht erreichbar.'; this.refresh(); }, 10000);
    db.collection('sessions').orderBy('start', 'desc').limit(500).onSnapshot(snap => {
      if (!snap.metadata.fromCache) { clearTimeout(t); this.note = ''; this.loaded = true; }
      this.remote = snap.docs.map(d => d.data());
      this.refresh();
      if (!snap.metadata.fromCache) this.flushLocal();
    }, () => { clearTimeout(t); this.note = 'Gespeicherte Trainings konnten nicht geladen werden.'; this.refresh(); });
    db.doc('meta/shooters').onSnapshot(snap => {
      if (snap.metadata.fromCache || !snap.exists) return;
      const names = snap.data().names;
      if (Array.isArray(names) && names.length) {
        const merged = [...new Set([...names.filter(n => typeof n === 'string'), ...S.shooters])];
        if (merged.join('|') !== S.shooters.join('|')) { S.shooters = merged; save(); renderShooters(); if (merged.length !== names.length) this.saveShooters(); }
      }
    }, () => {});
  },
  refresh() {
    const all = [...(this.remote || []), ...this.local.filter(l => !(this.remote || []).some(r => r.id === l.id))];
    this.sessions = all.sort((a, b) => b.start - a.start);
    if (!$('v-hist').hidden) renderHist();
  },
  async flushLocal() {
    if (!this.db || !this.local.length || this.flushing) return;
    this.flushing = true;
    for (const s of this.local.slice()) {
      try { await this.db.collection('sessions').doc(s.id).set(s); this.local = this.local.filter(l => l.id !== s.id); LS.set('sessions', this.local); } catch { break; }
    }
    this.flushing = false;
  },
  async put(s) {
    if (this.db) {
      try { await this.db.collection('sessions').doc(s.id).set(s); return true; }
      catch (e) { if (e?.code === 'quota_exceeded') toast('Speicher voll: Bitte alte Trainings löschen.'); }
    }
    this.local = [...this.local.filter(l => l.id !== s.id), s]; LS.set('sessions', this.local); this.refresh();
    return false;
  },
  async del(id) {
    this.local = this.local.filter(l => l.id !== id); LS.set('sessions', this.local);
    if (this.db) try { await this.db.collection('sessions').doc(id).delete(); } catch {}
    if (this.remote) this.remote = this.remote.filter(r => r.id !== id);
    this.refresh();
  },
  async saveShooters() {
    if (!this.db) return;
    try { await this.db.doc('meta/shooters').set({ names: S.shooters }); } catch {}
  }
};
async function saveSession() {
  const s = S.session;
  if (!s.shots.length) return;
  rescore();
  const doc = JSON.parse(JSON.stringify({ ...s, end: Date.now(), shots: s.shots.map(({ id, ...r }) => r) }));
  S.session = newSession(); undo = []; sel = null; save(); render();
  await Store.put(doc);
}

// ---------- Verlauf ----------
let openId = null;
function histList() {
  const f = $('hShooter').value || '';
  return Store.sessions.filter(s => !f || s.shooter === f);
}
function renderHist() {
  const names = [...new Set([...S.shooters, ...Store.sessions.map(s => s.shooter)])];
  const curF = $('hShooter').value || '';
  $('hShooter').innerHTML = '<option value="">Alle Schützen</option>' + names.map(n => `<option${n === curF ? ' selected' : ''}>${esc(n)}</option>`).join('');
  const list = histList();
  $('hNote').textContent = Store.note || (list.length ? `${list.length} Trainings` : 'Noch keine gespeicherten Trainings. „Training speichern“ legt sie hier ab.');
  // Streubild der letzten 10 Trainings
  const ty = list[0]?.target?.type || 'rings';
  const recent = list.filter(s => (s.target?.type || 'rings') === ty).slice(0, 10), shots = recent.flatMap(s => s.shots.map((x, i) => ({ ...x, id: s.id + i })));
  const g0 = recent[0]?.target || S.settings;
  const g = { type: ty, zs: g0.zs || 1, card: g0.card, r10: g0.r10, w: g0.w, black: g0.black, grey: g0.grey || 0, cal: g0.cal, cx: g0.card / 2, cy: g0.card / 2 };
  const m = shots.length ? mean(shots) : null;
  drawTarget($('aggCv'), { tg: g, shots, heat: true, zoom: true, mpi: shots.length > 1 ? m : null });
  const zq = s => s.shots.length ? s.shots.filter(x => 'ABC'.includes(zoneShow(x, s.target?.zs))).length / s.shots.length * 100 : 0;
  const rows = recent.slice().reverse().map(s => {
    const su = sums(s.shots), avg = ty === 'zones' ? zq(s) : s.shots.length ? su.dec / s.shots.length : 0;
    const d = new Date(s.start);
    return { label: `${d.getDate()}.${d.getMonth() + 1}.`, avg };
  });
  const lo = ty === 'zones' ? 0 : Math.min(...rows.map(r => r.avg), 10) - 0.5, hi = ty === 'zones' ? 100 : 10.9;
  const allQ = shots.length ? shots.filter(x => 'ABC'.includes(zoneShow(x, g.zs))).length / shots.length * 100 : 0;
  $('trend').innerHTML = `<b style="font-family:var(--head)">${shots.length ? (ty === 'zones' ? `${Math.round(allQ)} % in A–C` : `Ø ${fmt(sums(shots).dec / shots.length)} pro Schuss`) + ` · Treffpunkt ${lage(m)}` : 'Durchschnitt je Training'}</b>` +
    (rows.length ? rows.map(r => `<div class="trow"><span>${esc(r.label)}</span><i style="width:${Math.max(3, (r.avg - lo) / (hi - lo) * 100).toFixed(1)}%"></i><em>${ty === 'zones' ? Math.round(r.avg) + ' %' : fmt(r.avg)}</em></div>`).join('') + `<span class="mute" style="font-size:13px">Letzte 10 Trainings, ${ty === 'zones' ? 'Anteil der Treffer in A, B und C' : 'Zehntelwertung'}. Grünes Kreuz im Streubild: mittlere Treffpunktlage.</span>` : '<span class="mute">Erscheint nach dem ersten gespeicherten Training.</span>');
  $('sessList').innerHTML = list.map(s => {
    const su = sums(s.shots), d = new Date(s.start);
    const ds = d.toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'short' }) + ', ' + d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
    const zt = s.target?.type === 'zones', dr = (s.drills || []);
    const side = zt ? `${Math.round(zq(s))} %<br><small class="mute" style="font-size:13px">A–C</small>` : `${su.ring}<br><small class="mute" style="font-size:13px">${fmt(su.dec)}</small>`;
    const drTxt = dr.length ? `Übung: ${dr.length} Durchgänge, ${dr.reduce((a, r) => a + runOk(r).hits, 0)} von ${dr.reduce((a, r) => a + runOk(r).of, 0)} Treffern` : '';
    const sub = zt ? (drTxt || 'Personenscheibe') : `Ø ${s.shots.length ? fmt(su.dec / s.shots.length) : '–'}${drTxt ? ' · ' + drTxt : ''}`;
    return `<div class="sess"><button data-id="${esc(s.id)}" aria-expanded="${openId === s.id}"><b>${esc(s.shooter)} · ${s.shots.length} Schuss</b><span class="mute" style="font-size:14px">${esc(ds)} · ${sub}</span><span class="sc">${side}</span></button>${openId === s.id ? detailHtml(s) : ''}</div>`;
  }).join('');
  if (openId) { const s = list.find(x => x.id === openId); const cv = document.querySelector('.sdet canvas'); if (s && cv) drawTarget(cv, { tg: { ...s.target, cx: s.target.card / 2, cy: s.target.card / 2 }, shots: s.shots.map((x, i) => ({ ...x, id: 'h' + i })), zoom: true }); }
}
function detailHtml(s) {
  const g = {}; for (const x of s.shots) (g[x.s] ||= []).push(x);
  const sp = spread(s.shots), m = s.shots.length ? mean(s.shots) : { x: 0, y: 0 };
  return `<div class="sdet"><canvas aria-label="Treffer dieses Trainings"></canvas>
  <div>Treffpunkt ${lage(m)} · Streukreis ${fmt(sp + (s.target?.cal || 4.5))} mm · ${esc(s.target?.name || '')}</div>
  <div class="scroll"><table><thead><tr><th>Serie</th><th>Schüsse</th><th>${s.target?.type === 'zones' ? 'A–C' : 'Ringe'}</th><th>${s.target?.type === 'zones' ? 'Anteil' : 'Zehntel'}</th></tr></thead><tbody>` +
    Object.keys(g).map(k => { const su = sums(g[k]); if (s.target?.type === 'zones') { const z = g[k].map(x => zoneShow(x, s.target.zs)), h = z.filter(c => 'ABC'.includes(c)).length; return `<tr><td>${esc(k)}</td><td>${z.join(' ').replace(/-/g, '✕')}</td><td>${h}</td><td>${Math.round(h / z.length * 100)} %</td></tr>`; } return `<tr><td>${esc(k)}</td><td>${g[k].map(x => fmt(x.dec)).join(' ')}</td><td>${su.ring}</td><td>${fmt(su.dec)}</td></tr>`; }).join('') +
    `</tbody></table></div><div class="two"><button class="btn" data-csv="${esc(s.id)}">CSV dieses Trainings</button><button class="btn" data-del="${esc(s.id)}">Löschen</button></div></div>`;
}
$('hShooter').onchange = renderHist;
$('sessList').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.csv) { const s = Store.sessions.find(x => x.id === b.dataset.csv); if (s) exportCsv([s], `training-${s.shooter}-${new Date(s.start).toISOString().slice(0, 10)}.csv`); return; }
  if (b.dataset.del) {
    if (b.dataset.armed) { Store.del(b.dataset.del); openId = null; toast('Training gelöscht'); }
    else { b.dataset.armed = '1'; b.textContent = 'Wirklich löschen?'; b.classList.add('pri'); }
    return;
  }
  if (b.dataset.id) { openId = openId === b.dataset.id ? null : b.dataset.id; renderHist(); }
});
function csvOf(list) {
  const head = 'training_id;schuetze;datum;uhrzeit;schuss;serie;scheibe;x_mm;y_mm;abstand_mm;ring;zehntel;manuell;selbes_loch;zone';
  const pad = n => String(n).padStart(2, '0');
  const rows = [];
  for (const s of list) for (const x of s.shots) {
    const d = new Date(x.t || s.start);
    rows.push([s.id, '"' + String(s.shooter).replace(/"/g, '""') + '"', `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`, x.n, x.s, x.c, x.x.toFixed(2), x.y.toFixed(2), Math.hypot(x.x, x.y).toFixed(2), x.ring, x.dec.toFixed(1), x.m ? 1 : 0, x.same || 0, s.target?.type === 'zones' ? zoneShow(x, s.target.zs) : ''].join(';'));
  }
  return '\ufeff' + head + '\n' + rows.join('\n') + '\n';
}
async function exportCsv(list, name) {
  if (!list.length) { toast('Keine Trainings zum Exportieren.'); return; }
  const data = csvOf(list);
  let dl = null;
  try { dl = window.claude?.use ? await window.claude.use('downloads') : null; } catch {}
  if (dl) {
    try { await dl.save({ filename: name, data }); return; }
    catch (e) { if (e?.code === 'declined') return; }
  }
  if (window.top === window.self) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([data], { type: 'text/csv' })); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000); return;
  }
  try { await navigator.clipboard.writeText(data); toast('CSV in die Zwischenablage kopiert.'); } catch { toast('Export hier nicht möglich.'); }
}
$('bCsvAll').onclick = () => exportCsv(histList(), `trefferaufnahme-${new Date().toISOString().slice(0, 10)}.csv`);

// ---------- Start ----------
function start(d) {
  const st = d?.S || LS.get('state', null) || {};
  S = { ...JSON.parse(JSON.stringify(DEF)), ...st, settings: { ...DEF.settings, ...(st.settings || {}) } };
  if (!Array.isArray(S.shooters) || !S.shooters.length) S.shooters = ['Schütze 1'];
  if (!S.shooters.includes(S.shooter)) S.shooter = S.shooters[0];
  if (!S.card?.holes) S.card = { n: 1, holes: [] };
  if (!S.session) S.session = newSession();
  render(); restoreRef(); Store.init();
  window.claude?.hot?.snapshot?.(() => ({ S }));
  const ro = new ResizeObserver(() => { drawMain(); if (SU?.step === 2) drawCorners(); if (SU?.step === 3) drawRings(); if (!$('v-hist').hidden) renderHist(); });
  ro.observe($('tgt'));
  addEventListener('claude:export', e => e.detail?.setRows?.('#sessList', Store.sessions.map(s => ({ Datum: new Date(s.start).toLocaleString('de-DE'), Schütze: s.shooter, Schüsse: s.shots.length, Ringe: sums(s.shots).ring, Zehntel: fmt(sums(s.shots).dec) }))));
}
const hot = window.claude?.hot;
hot?.ready ? hot.ready(start) : start(hot?.data ?? {});
}
