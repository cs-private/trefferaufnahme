// ===== Kern: Bildverarbeitung ohne DOM (auch in Node testbar) =====
const Core = (() => {
  'use strict';

  // --- Lineare Algebra / Homographie ---
  function solve(A, b) {
    const n = b.length;
    for (let i = 0; i < n; i++) {
      let p = i;
      for (let k = i + 1; k < n; k++) if (Math.abs(A[k][i]) > Math.abs(A[p][i])) p = k;
      [A[i], A[p]] = [A[p], A[i]]; [b[i], b[p]] = [b[p], b[i]];
      const d = A[i][i];
      if (Math.abs(d) < 1e-12) return null;
      for (let k = i + 1; k < n; k++) {
        const f = A[k][i] / d;
        for (let j = i; j < n; j++) A[k][j] -= f * A[i][j];
        b[k] -= f * b[i];
      }
    }
    const x = new Array(n);
    for (let i = n - 1; i >= 0; i--) {
      let s = b[i];
      for (let j = i + 1; j < n; j++) s -= A[i][j] * x[j];
      x[i] = s / A[i][i];
    }
    return x;
  }

  // Abbildung der vier Punkte "from" auf "to"
  function homography(from, to) {
    const A = [], b = [];
    for (let i = 0; i < 4; i++) {
      const [x, y] = from[i], [u, v] = to[i];
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
    }
    const h = solve(A, b);
    return h ? [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1] : null;
  }

  function apply(H, x, y) {
    const w = H[6] * x + H[7] * y + H[8];
    return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
  }

  // --- Entzerren: Zielpixel (x,y) liest Quelle bei M·(x+dx, y+dy) ---
  function warp(src, M, W, H, dx = 0, dy = 0) {
    const n = W * H, R = new Float32Array(n), G = new Float32Array(n), B = new Float32Array(n);
    const sd = src.data, sw = src.width, sh = src.height;
    const [a, b, c, d, e, f, g, h, i] = M;
    const mx = sw - 1.001, my = sh - 1.001;
    let k = 0;
    for (let y = 0; y < H; y++) {
      const yy = y + 0.5 + dy;
      for (let x = 0; x < W; x++, k++) {
        const xx = x + 0.5 + dx;
        const wz = g * xx + h * yy + i;
        let sx = (a * xx + b * yy + c) / wz - 0.5, sy = (d * xx + e * yy + f) / wz - 0.5;
        if (sx < 0) sx = 0; else if (sx > mx) sx = mx;
        if (sy < 0) sy = 0; else if (sy > my) sy = my;
        const x0 = sx | 0, y0 = sy | 0, fx = sx - x0, fy = sy - y0;
        const p = (y0 * sw + x0) * 4, q = p + sw * 4;
        const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
        R[k] = sd[p] * w00 + sd[p + 4] * w10 + sd[q] * w01 + sd[q + 4] * w11;
        G[k] = sd[p + 1] * w00 + sd[p + 5] * w10 + sd[q + 1] * w01 + sd[q + 5] * w11;
        B[k] = sd[p + 2] * w00 + sd[p + 6] * w10 + sd[q + 2] * w01 + sd[q + 6] * w11;
      }
    }
    return { w: W, h: H, c: [R, G, B] };
  }

  function gray(img) {
    const [R, G, B] = img.c, n = R.length, g = new Float32Array(n);
    for (let k = 0; k < n; k++) g[k] = 0.299 * R[k] + 0.587 * G[k] + 0.114 * B[k];
    return g;
  }

  function stats(a, W, H, m) {
    let s = 0, s2 = 0, n = 0;
    for (let y = m; y < H - m; y += 2) for (let x = m; x < W - m; x += 2) {
      const v = a[y * W + x]; s += v; s2 += v * v; n++;
    }
    const mean = s / n;
    return { mean, std: Math.sqrt(Math.max(1, s2 / n - mean * mean)) };
  }

  // Helligkeit/Kontrast von cur an ref angleichen (je Kanal)
  function normalize(ref, cur, m) {
    for (let ch = 0; ch < 3; ch++) {
      const r = stats(ref.c[ch], ref.w, ref.h, m), c = stats(cur.c[ch], cur.w, cur.h, m);
      const g = r.std / c.std, a = cur.c[ch];
      for (let k = 0; k < a.length; k++) a[k] = (a[k] - c.mean) * g + r.mean;
    }
  }

  function boxDown(a, W, H, f) {
    const w = Math.floor(W / f), h = Math.floor(H / f), o = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let s = 0;
      for (let j = 0; j < f; j++) for (let i = 0; i < f; i++) s += a[(y * f + j) * W + x * f + i];
      o[y * w + x] = s / (f * f);
    }
    return { a: o, w, h };
  }

  function sad(A, B, w, h, dx, dy, m, step) {
    let s = 0, n = 0;
    for (let y = m; y < h - m; y += step) {
      const ra = y * w, rb = (y + dy) * w + dx;
      for (let x = m; x < w - m; x += step) { s += Math.abs(A[ra + x] - B[rb + x]); n++; }
    }
    return s / n;
  }

  function zscore(a, W, H, m) {
    const s = stats(a, W, H, m), o = new Float32Array(a.length);
    for (let k = 0; k < a.length; k++) o[k] = (a[k] - s.mean) / s.std * 40 + 128;
    return o;
  }

  // Verschiebung d, sodass cur(x+d) ≈ ref(x)
  function align(refG, curG, W, H, maxPx) {
    const f = 4, m0 = Math.round(Math.min(W, H) * 0.06);
    const A = zscore(refG, W, H, m0), B = zscore(curG, W, H, m0);
    const a = boxDown(A, W, H, f), b = boxDown(B, W, H, f);
    const R = Math.ceil(maxPx / f), m = R + 2;
    let best = Infinity, bx = 0, by = 0;
    for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
      const s = sad(a.a, b.a, a.w, a.h, dx, dy, m, 1);
      if (s < best) { best = s; bx = dx; by = dy; }
    }
    const cx = bx * f, cy = by * f, m2 = maxPx + f + 4, S = {};
    let fb = Infinity, fx = cx, fy = cy;
    for (let dy = cy - f; dy <= cy + f; dy++) for (let dx = cx - f; dx <= cx + f; dx++) {
      const s = sad(A, B, W, H, dx, dy, m2, 2);
      S[dx + ',' + dy] = s;
      if (s < fb) { fb = s; fx = dx; fy = dy; }
    }
    const sub = (l, c, r) => { const den = l - 2 * c + r; return den > 1e-6 ? Math.max(-0.5, Math.min(0.5, 0.5 * (l - r) / den)) : 0; };
    const g = (dx, dy) => S[dx + ',' + dy] ?? sad(A, B, W, H, dx, dy, m2, 2);
    return {
      dx: fx + sub(g(fx - 1, fy), fb, g(fx + 1, fy)),
      dy: fy + sub(g(fx, fy - 1), fb, g(fx, fy + 1)),
      err: fb
    };
  }

  // Feinausrichtung mit Drehung/Maßstab: liefert Affinmatrix Aff (Zielkoordinaten), cur(Aff·p) ≈ ref(p)
  function refine(refG, curG, W, H, dx, dy) {
    const m0 = Math.round(Math.min(W, H) * 0.06);
    const A = zscore(refG, W, H, m0), B = zscore(curG, W, H, m0);
    const ps = Math.round(W * 0.14), pts = [];
    for (const [fx, fy] of [[0.27, 0.27], [0.73, 0.27], [0.73, 0.73], [0.27, 0.73], [0.5, 0.2], [0.5, 0.8], [0.2, 0.5], [0.8, 0.5]]) {
      const cx = Math.round(W * fx), cy = Math.round(H * fy), S = {};
      const x0 = cx - ps, x1 = cx + ps, y0 = cy - ps, y1 = cy + ps;
      const sadP = (sx, sy) => {
        const key = sx + ',' + sy; if (S[key] !== undefined) return S[key];
        let s = 0, n = 0;
        for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) {
          const xx = x + sx, yy = y + sy;
          if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
          s += Math.abs(A[y * W + x] - B[yy * W + xx]); n++;
        }
        return (S[key] = n ? s / n : 1e9);
      };
      const ix = Math.round(dx), iy = Math.round(dy);
      let b = Infinity, bx = ix, by = iy;
      for (let sy = iy - 4; sy <= iy + 4; sy++) for (let sx = ix - 4; sx <= ix + 4; sx++) { const v = sadP(sx, sy); if (v < b) { b = v; bx = sx; by = sy; } }
      const l = sadP(bx - 1, by), r = sadP(bx + 1, by), u = sadP(bx, by - 1), d = sadP(bx, by + 1);
      const cxv = l - 2 * b + r, cyv = u - 2 * b + d;
      if (cxv < 0.5 || cyv < 0.5 || Math.abs(bx - ix) === 4 || Math.abs(by - iy) === 4) continue; // strukturlos / Rand
      pts.push({ p: [cx + 0.5, cy + 0.5], q: [cx + 0.5 + bx + 0.5 * (l - r) / cxv, cy + 0.5 + by + 0.5 * (u - d) / cyv] });
    }
    const T = [1, 0, dx, 0, 1, dy, 0, 0, 1];
    if (pts.length < 4) return { aff: T, n: pts.length };
    let mpx = 0, mpy = 0, mqx = 0, mqy = 0;
    for (const { p, q } of pts) { mpx += p[0]; mpy += p[1]; mqx += q[0]; mqy += q[1]; }
    const k = pts.length; mpx /= k; mpy /= k; mqx /= k; mqy /= k;
    let sa = 0, sb = 0, sn = 0;
    for (const { p, q } of pts) {
      const px = p[0] - mpx, py = p[1] - mpy, qx = q[0] - mqx, qy = q[1] - mqy;
      sa += px * qx + py * qy; sb += px * qy - py * qx; sn += px * px + py * py;
    }
    const a = sa / sn, b = sb / sn, tx = mqx - (a * mpx - b * mpy), ty = mqy - (b * mpx + a * mpy);
    let maxRes = 0;
    for (const { p, q } of pts) maxRes = Math.max(maxRes, Math.hypot(a * p[0] - b * p[1] + tx - q[0], b * p[0] + a * p[1] + ty - q[1]));
    if (maxRes > 2 || Math.abs(a - 1) > 0.03 || Math.abs(b) > 0.03) return { aff: T, n: k, maxRes };
    return { aff: [a, -b, tx, b, a, ty, 0, 0, 1], n: k, maxRes, rot: Math.atan2(b, a) * 180 / Math.PI };
  }

  function mul(A, B) {
    const C = new Array(9);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[i * 3 + j] = A[i * 3] * B[j] + A[i * 3 + 1] * B[3 + j] + A[i * 3 + 2] * B[6 + j];
    return C;
  }

  function blur3(a, W, H) {
    const t = new Float32Array(a.length), o = new Float32Array(a.length);
    for (let y = 0; y < H; y++) {
      const r = y * W;
      t[r] = a[r]; t[r + W - 1] = a[r + W - 1];
      for (let x = 1; x < W - 1; x++) t[r + x] = (a[r + x - 1] + a[r + x] + a[r + x + 1]) / 3;
    }
    for (let x = 0; x < W; x++) { o[x] = t[x]; o[(H - 1) * W + x] = t[(H - 1) * W + x]; }
    for (let y = 1; y < H - 1; y++) for (let x = 0; x < W; x++) {
      const k = y * W + x;
      o[k] = (t[k - W] + t[k] + t[k + W]) / 3;
    }
    return o;
  }

  function blurImg(img) { return { w: img.w, h: img.h, c: img.c.map(a => blur3(a, img.w, img.h)) }; }

  // Farbdifferenz, tolerant gegenüber 1 px Restversatz
  function diffMap(ref, cur) {
    const W = ref.w, H = ref.h, D = new Uint8Array(W * H);
    const [rR, rG, rB] = ref.c, [cR, cG, cB] = cur.c;
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const k = y * W + x, r = cR[k], g = cG[k], b = cB[k];
      let best = 1e9;
      for (let sy = -W; sy <= W; sy += W) for (let sx = -1; sx <= 1; sx++) {
        const j = k + sy + sx;
        let v = Math.abs(rR[j] - r);
        const v2 = Math.abs(rG[j] - g); if (v2 > v) v = v2;
        const v3 = Math.abs(rB[j] - b); if (v3 > v) v = v3;
        if (v < best) best = v;
      }
      D[k] = best > 255 ? 255 : best;
    }
    return D;
  }

  function histStats(D, W, H, m) {
    const h = new Uint32Array(256);
    let n = 0;
    for (let y = m; y < H - m; y++) for (let x = m; x < W - m; x++) { h[D[y * W + x]]++; n++; }
    const pct = q => { let c = 0; for (let i = 0; i < 256; i++) { c += h[i]; if (c >= q * n) return i; } return 255; };
    const med = pct(0.5);
    const h2 = new Uint32Array(256);
    for (let i = 0; i < 256; i++) h2[Math.abs(i - med)] += h[i];
    let c = 0, mad = 0;
    for (let i = 0; i < 256; i++) { c += h2[i]; if (c >= 0.5 * n) { mad = i; break; } }
    return { med, mad: Math.max(1, mad) };
  }

  function morph(mask, W, H, erode) {
    const o = new Uint8Array(mask.length);
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const k = y * W + x;
      let v = erode ? 1 : 0;
      for (let sy = -W; sy <= W; sy += W) for (let sx = -1; sx <= 1; sx++) {
        const m = mask[k + sy + sx];
        if (erode ? !m : m) { v = erode ? 0 : 1; }
      }
      o[k] = v;
    }
    return o;
  }

  function components(mask, W, H) {
    const lab = new Int32Array(mask.length), comps = [], st = new Int32Array(mask.length);
    let id = 0;
    for (let k = 0; k < mask.length; k++) {
      if (!mask[k] || lab[k]) continue;
      id++;
      let sp = 0, area = 0, x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
      st[sp++] = k; lab[k] = id;
      while (sp) {
        const p = st[--sp], x = p % W, y = (p - x) / W;
        area++;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        const nb = [x > 0 ? p - 1 : -1, x < W - 1 ? p + 1 : -1, y > 0 ? p - W : -1, y < H - 1 ? p + W : -1];
        for (const q of nb) if (q >= 0 && mask[q] && !lab[q]) { lab[q] = id; st[sp++] = q; }
      }
      comps.push({ id, area, x0, y0, x1, y1 });
    }
    return { lab, comps };
  }

  function diskOffsets(r) {
    const o = [], R = Math.ceil(r);
    for (let y = -R; y <= R; y++) for (let x = -R; x <= R; x++) if (x * x + y * y <= r * r) o.push([x, y]);
    return o;
  }

  // Treffer erkennen. geo: {holeR (px), border (px)}, olds: [[px,py],...] bekannte Löcher
  function detect(refB, curB, geo, olds, opt = {}) {
    const W = refB.w, H = refB.h, k = opt.k ?? 8, minThr = opt.minThr ?? 22;
    const D = diffMap(refB, curB);
    const bm = Math.round(geo.border);
    const hs = histStats(D, W, H, bm);
    const thr = Math.max(minThr, Math.round(hs.med + k * 1.4826 * hs.mad + 1));
    let mask = new Uint8Array(W * H);
    let on = 0, tot = 0;
    for (let y = bm; y < H - bm; y++) for (let x = bm; x < W - bm; x++) {
      const i = y * W + x; tot++;
      if (D[i] >= thr) { mask[i] = 1; on++; }
    }
    const raw = mask;
    mask = morph(morph(mask, W, H, true), W, H, false);
    const frac = on / tot;
    const res = { hits: [], thr, frac, D, mask, noisy: frac > 0.03, rejected: 0, oldChange: [] };
    if (res.noisy) return res;

    const fullA = Math.PI * geo.holeR * geo.holeR;
    const { lab, comps } = components(mask, W, H);
    // tatsächliche Lochgröße aus einzeln liegenden Löchern schätzen
    const iso = comps.filter(c => {
      const bw = c.x1 - c.x0 + 1, bh = c.y1 - c.y0 + 1;
      return c.area > 0.55 * fullA && c.area < 1.5 * fullA && bw / bh > 0.8 && bw / bh < 1.25 && c.area / (bw * bh) > 0.66;
    }).map(c => Math.sqrt(c.area / Math.PI)).sort((a, b) => a - b);
    let rEff = iso.length ? iso[iso.length >> 1] : (opt.rEff || geo.holeR - 0.5);
    rEff = Math.max(0.75 * geo.holeR, Math.min(1.1 * geo.holeR, rEff));
    res.rEff = iso.length ? rEff : null;
    const rFit = rEff, disk = diskOffsets(rFit), A = disk.length;
    const zoneR = geo.holeR + 3;
    const minA = (opt.minFrac ?? 0.18) * fullA;
    for (const c of comps) {
      if (c.area < minA) continue;
      if (c.area > 14 * fullA) { res.rejected++; continue; }
      // lokales Fenster um die Komponente
      const pad = Math.ceil(geo.holeR) + 4;
      const X0 = Math.max(0, c.x0 - pad), X1 = Math.min(W - 1, c.x1 + pad);
      const Y0 = Math.max(0, c.y0 - pad), Y1 = Math.min(H - 1, c.y1 + pad);
      const lw = X1 - X0 + 1, lh = Y1 - Y0 + 1, n = lw * lh;
      const M = new Uint8Array(n), O = new Uint8Array(n);
      for (let y = Y0; y <= Y1; y++) for (let x = X0; x <= X1; x++) if (lab[y * W + x] === c.id) M[(y - Y0) * lw + x - X0] = 1;
      const paint = (arr, cx, cy, r) => {
        const r2 = r * r, R = Math.ceil(r);
        for (let y = Math.max(Y0, Math.floor(cy - R)); y <= Math.min(Y1, Math.ceil(cy + R)); y++)
          for (let x = Math.max(X0, Math.floor(cx - R)); x <= Math.min(X1, Math.ceil(cx + R)); x++)
            if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 <= r2) arr[(y - Y0) * lw + x - X0] = 1;
      };
      for (const [px, py] of olds) if (px > X0 - zoneR && px < X1 + zoneR && py > Y0 - zoneR && py < Y1 + zoneR) paint(O, px, py, zoneR);
      // Wertkarte: neue Lochfläche +1, Altloch-Zone/abgedeckt 0, unveränderte Scheibe -1
      const values = (others) => {
        const cov = new Uint8Array(n), zo = O.slice(0), V = new Int8Array(n);
        for (const h of others) { paint(cov, h.px, h.py, geo.holeR); paint(zo, h.px, h.py, zoneR); }
        for (let i = 0; i < n; i++) V[i] = M[i] ? (cov[i] ? 0 : 1) : (zo[i] ? 0 : -1);
        return V;
      };
      const fit = (V, x0, y0, x1, y1) => {
        x0 = Math.max(X0, x0); y0 = Math.max(Y0, y0); x1 = Math.min(X1, x1); y1 = Math.min(Y1, y1);
        const sw = x1 - x0 + 1, sc = new Float32Array(sw * (y1 - y0 + 1));
        let best = -1e9, bx = x0, by = y0;
        for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
          let s = 0;
          for (const [dx, dy] of disk) {
            const xx = x + dx - X0, yy = y + dy - Y0;
            s += (xx < 0 || yy < 0 || xx >= lw || yy >= lh) ? -1 : V[yy * lw + xx];
          }
          sc[(y - y0) * sw + x - x0] = s;
          if (s > best) { best = s; bx = x; by = y; }
        }
        let sx = 0, sy = 0, k = 0;
        const pr2 = (0.4 * rFit) ** 2;
        for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++)
          if (sc[(y - y0) * sw + x - x0] >= best - 0.5 && (x - bx) ** 2 + (y - by) ** 2 <= pr2) { sx += x; sy += y; k++; }
        return { px: sx / k + 0.5, py: sy / k + 0.5, best };
      };
      const remainingOf = (hs) => { const V = values(hs); let r = 0; for (let i = 0; i < n; i++) if (V[i] === 1) r++; return r; };
      // gemeinsame Nachjustierung bei mehreren Löchern in einer Fläche
      const adjust = (hs, its) => {
        for (let it = 0; it < its; it++) for (let j = 0; j < hs.length; j++) {
          const others = hs.filter((_, i) => i !== j), h = hs[j], R = Math.ceil(rFit * 0.6);
          const cx = Math.round(h.px - 0.5), cy = Math.round(h.py - 0.5);
          hs[j] = fit(values(others), cx - R, cy - R, cx + R, cy + R);
        }
      };
      // eigener Beitrag eines Lochs: Fläche, die nur es erklärt
      const unique = (hs, j) => {
        const mine = new Uint8Array(n), cov = new Uint8Array(n);
        paint(mine, hs[j].px, hs[j].py, rFit);
        hs.forEach((h, i) => { if (i !== j) paint(cov, h.px, h.py, rFit); });
        let u = 0; for (let i = 0; i < n; i++) if (M[i] && mine[i] && !cov[i]) u++;
        return u;
      };
      const hs = [];
      for (let guard = 0; guard < 8; guard++) {
        const remaining = remainingOf(hs);
        if (remaining < (hs.length ? 0.35 * A : minA)) break;
        const f = fit(values(hs), X0, Y0, X1, Y1);
        if (f.best < 0.5 * Math.min(remaining, A) || f.best < 0.12 * A) break;
        hs.push(f);
        if (hs.length > 1) adjust(hs, 3);
      }
      for (let j = hs.length - 1; j >= 0 && hs.length > 1; j--) if (unique(hs, j) < 0.25 * A) { hs.splice(j, 1); adjust(hs, 2); }
      if (hs.length === 1 && olds.length) adjust(hs, 2);
      // ein Treffer genau auf einem alten Loch ist keiner (Licht, verschwundenes Loch)
      for (const h of hs) if (!olds.some(([ox, oy]) => Math.hypot(ox - h.px, oy - h.py) < 0.5 * geo.holeR)) res.hits.push({ px: h.px, py: h.py, score: h.best / A });
    }
    // Veränderung direkt an alten Löchern (Schuss durchs selbe Loch, ausgefranster Rand)
    const rr = geo.holeR * 1.6, rr2 = rr * rr;
    olds.forEach(([ox, oy], i) => {
      let n = 0;
      for (let y = Math.max(0, Math.floor(oy - rr)); y <= Math.min(H - 1, Math.ceil(oy + rr)); y++)
        for (let x = Math.max(0, Math.floor(ox - rr)); x <= Math.min(W - 1, Math.ceil(ox + rr)); x++)
          if (raw[y * W + x] && (x + 0.5 - ox) ** 2 + (y + 0.5 - oy) ** 2 <= rr2) n++;
      if (n >= 0.08 * fullA) res.oldChange.push({ i, n, frac: n / fullA });
    });
    res.oldChange.sort((a, b) => b.n - a.n);
    return res;
  }

  function otsu(vals) {
    const h = new Float64Array(256);
    for (const v of vals) h[Math.max(0, Math.min(255, v | 0))]++;
    const n = vals.length;
    let sum = 0; for (let i = 0; i < 256; i++) sum += i * h[i];
    let wB = 0, sB = 0, best = 0, t = 128;
    for (let i = 0; i < 256; i++) {
      wB += h[i]; if (!wB) continue;
      const wF = n - wB; if (!wF) break;
      sB += i * h[i];
      const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) ** 2;
      if (v > best) { best = v; t = i; }
    }
    return t;
  }

  // Zentrum: Spiegel als gefüllte Scheibe, dann Feinabgleich an den Ringlinien
  function findCenter(img, ppm = 5) {
    const W = img.w, H = img.h, g = gray(img), cx0 = W / 2, cy0 = H / 2;
    const vals = [];
    for (let y = 0; y < H; y += 3) for (let x = 0; x < W; x += 3) vals.push(g[y * W + x]);
    const t = otsu(vals);
    const mask = new Uint8Array(W * H);
    for (let k = 0; k < W * H; k++) if (g[k] < t) mask[k] = 1;
    const { lab, comps } = components(mask, W, H);
    // kompakte, große dunkle Fläche nahe der Mitte (dünne Ringlinien fallen heraus)
    let mir = null;
    for (const c of comps) {
      const bw = c.x1 - c.x0 + 1, bh = c.y1 - c.y0 + 1;
      if (c.area < 0.01 * W * H || c.area / (bw * bh) < 0.3 || bw / bh < 0.7 || bw / bh > 1.4) continue;
      if (Math.abs((c.x0 + c.x1) / 2 - cx0) > 0.25 * W || Math.abs((c.y0 + c.y1) / 2 - cy0) > 0.25 * H) continue;
      if (!mir || c.area > mir.area) mir = c;
    }
    let x = cx0, y = cy0, blackR = 0, ok = false;
    if (mir) {
      // Löcher füllen: alles im Rahmen, was vom Rand aus nicht erreichbar ist, gehört dazu
      const X0 = mir.x0, Y0 = mir.y0, bw = mir.x1 - X0 + 1, bh = mir.y1 - Y0 + 1, out = new Uint8Array(bw * bh), st = [];
      const isM = (i) => lab[(Y0 + ((i / bw) | 0)) * W + X0 + (i % bw)] === mir.id;
      for (let i = 0; i < bw; i++) { st.push(i, (bh - 1) * bw + i); }
      for (let j = 0; j < bh; j++) { st.push(j * bw, j * bw + bw - 1); }
      while (st.length) {
        const i = st.pop(); if (out[i] || isM(i)) continue; out[i] = 1;
        const xx = i % bw, yy = (i / bw) | 0;
        if (xx > 0) st.push(i - 1); if (xx < bw - 1) st.push(i + 1); if (yy > 0) st.push(i - bw); if (yy < bh - 1) st.push(i + bw);
      }
      let sx = 0, sy = 0, n = 0;
      for (let i = 0; i < bw * bh; i++) if (!out[i]) { sx += i % bw; sy += (i / bw) | 0; n++; }
      x = X0 + sx / n + 0.5; y = Y0 + sy / n + 0.5; blackR = Math.sqrt(n / Math.PI); ok = true;
    }
    // Feinabgleich: Mitte, bei der die Ringlinien im Radialprofil am schärfsten sind
    const NA = 180, CO = new Float32Array(NA), SI = new Float32Array(NA);
    for (let a = 0; a < NA; a++) { CO[a] = Math.cos(a / NA * 6.2832); SI[a] = Math.sin(a / NA * 6.2832); }
    const sharp = (cx, cy) => {
      const rMax = Math.min(55, Math.min(cx, W - cx, cy, H - cy) / ppm - 1), step = 0.2, N = Math.floor(rMax / step), P = new Float32Array(N);
      if (N < 40) return -1;
      for (let i = 0; i < N; i++) {
        const r = (i * step + 1) * ppm; let s = 0;
        for (let a = 0; a < NA; a++) s += g[Math.round(cy + r * SI[a]) * W + Math.round(cx + r * CO[a])];
        P[i] = s / NA;
      }
      let e = 0; const w = 5;
      for (let i = w; i < N - w; i++) { let m = 0; for (let j = -w; j <= w; j++) m += P[i + j]; const d = P[i] - m / (2 * w + 1); e += d * d; }
      return e / N;
    };
    let best = sharp(x, y), bx = x, by = y;
    const search = (range, stp) => {
      const x0 = bx, y0 = by;
      for (let dy = -range; dy <= range + 1e-9; dy += stp) for (let dx = -range; dx <= range + 1e-9; dx += stp) {
        const s = sharp(x0 + dx * ppm, y0 + dy * ppm);
        if (s > best) { best = s; bx = x0 + dx * ppm; by = y0 + dy * ppm; }
      }
    };
    search(ok ? 2 : 8, ok ? 0.5 : 1); search(0.6, 0.2); search(0.15, 0.05);
    const sOff = Math.max(1e-6, sharp(bx + 6 * ppm, by), sharp(bx, by + 6 * ppm));
    const ringOk = best > 2 * sOff;
    return { x: bx, y: by, ok: ok || ringOk, blackR, mirror: ok, shift: Math.hypot(bx - x, by - y) / ppm };
  }

  // Ringabstand und Zehnerradius aus dem Radialprofil (mm)
  function fitRings(img, cx, cy, ppm) {
    const W = img.w, H = img.h, g = gray(img);
    const rMax = Math.min(cx, W - cx, cy, H - cy) / ppm - 1, step = 0.1;
    const N = Math.floor(rMax / step), P = new Float32Array(N), NA = 540;
    for (let i = 0; i < N; i++) {
      const r = (i * step + 0.6) * ppm;
      let s = 0;
      for (let a = 0; a < NA; a++) {
        const t = a / NA * 2 * Math.PI, x = cx + r * Math.cos(t), y = cy + r * Math.sin(t);
        s += g[(Math.round(y) * W + Math.round(x))] || 0;
      }
      P[i] = s / NA;
    }
    const win = Math.round(1.5 / step), e = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      let s = 0, n = 0;
      for (let j = Math.max(0, i - win); j <= Math.min(N - 1, i + win); j++) { s += P[j]; n++; }
      e[i] = Math.abs(P[i] - s / n);
    }
    let mean = 0; for (const v of e) mean += v; mean /= N;
    const ac = L => { let s = 0, n = 0; for (let i = 0; i + L < N; i++) { s += (e[i] - mean) * (e[i + L] - mean); n++; } return n ? s / n : 0; };
    let bestL = 0, bestV = -1e9;
    const vals = [];
    for (let L = Math.round(2 / step); L <= Math.round(Math.min(16, rMax / 3) / step); L++) { const v = ac(L); vals.push([L, v]); if (v > bestV) { bestV = v; bestL = L; } }
    // kleinste Periode mit fast gleichem Wert (keine Vielfachen wählen)
    for (const [L, v] of vals) {
      const isPeak = (ac(L - 1) <= v && ac(L + 1) <= v);
      if (isPeak && v >= 0.8 * bestV) { bestL = L; break; }
    }
    if (bestV <= 0) return null;
    const w = bestL * step;
    let bp = 0, bs = -1;
    for (let ph = 0; ph < w; ph += 0.05) {
      let s = 0;
      for (let r = ph; r < rMax - 0.6; r += w) {
        const i = Math.round((r - 0.6) / step);
        if (i >= 0 && i < N) s += Math.max(e[i], e[i - 1] || 0, e[i + 1] || 0);
      }
      if (s > bs) { bs = s; bp = ph; }
    }
    let r10 = bp;
    if (r10 < 0.3 * w) r10 += w;
    // Feinanpassung: Linienlagen suchen und Gerade r = r10 + k·w anpassen
    const ks = [], rs = [];
    for (let k = 0; k < 10; k++) {
      const r = r10 + k * w; if (r > rMax - 0.8) break;
      const i0 = Math.round((r - 0.6) / step), win2 = Math.round(0.5 / step);
      let bi = -1, bv = -1;
      for (let i = Math.max(1, i0 - win2); i <= Math.min(N - 2, i0 + win2); i++) if (e[i] > bv) { bv = e[i]; bi = i; }
      if (bi < 0) continue;
      const den = e[bi - 1] - 2 * e[bi] + e[bi + 1], off = den < 0 ? 0.5 * (e[bi - 1] - e[bi + 1]) / den : 0;
      ks.push(k); rs.push((bi + off) * step + 0.6);
    }
    if (ks.length >= 3) {
      const n = ks.length, mk = ks.reduce((a, b) => a + b) / n, mr = rs.reduce((a, b) => a + b) / n;
      let sxy = 0, sxx = 0; for (let i = 0; i < n; i++) { sxy += (ks[i] - mk) * (rs[i] - mr); sxx += (ks[i] - mk) ** 2; }
      const w2 = sxy / sxx, r2 = mr - w2 * mk;
      if (Math.abs(w2 - w) < 0.3 && Math.abs(r2 - r10) < 0.5) return { w: +w2.toFixed(2), r10: +r2.toFixed(2), lines: n };
    }
    return { w: +w.toFixed(2), r10: +r10.toFixed(2), lines: ks.length };
  }

  // Wertung nach Berührungsregel: Lochrand berührt Ringlinie
  function score(dmm, t) {
    const rp = t.cal / 2, eff = dmm - rp;
    if (t.rings && t.rings.length === 10) {
      // tatsächliche Ringgrenzen B[0] (Zehner) … B[9] (Einser); Zehntel innerhalb des jeweiligen Rings
      const B = t.rings;
      let ring = 0, dec = 0;
      if (eff <= B[0]) { ring = 10; dec = 10 + (B[0] - eff) / (B[1] - B[0]); }
      else for (let i = 1; i < 10; i++) if (eff <= B[i]) { ring = 10 - i; dec = ring + (B[i] - eff) / (B[i] - B[i - 1]); break; }
      dec = Math.min(10.9, Math.floor(dec * 10 + 1e-6) / 10);
      if (ring === 0 || dec < 1) dec = 0;
      return { ring, dec };
    }
    let ring;
    if (eff <= t.r10) ring = 10;
    else ring = Math.max(0, 10 - Math.ceil((eff - t.r10) / t.w - 1e-9));
    let dec = 11 - (eff + t.w - t.r10) / t.w;
    dec = Math.min(10.9, Math.floor(dec * 10 + 1e-6) / 10);
    if (ring === 0 || dec < 1) dec = 0;
    return { ring, dec };
  }

  // Helle Karte im Vorschaubild finden: Ecken (Bildkoordinaten)
  function findCard(px, W, H) {
    const g = new Float32Array(W * H), vals = [];
    for (let k = 0; k < W * H; k++) { g[k] = 0.299 * px[k * 4] + 0.587 * px[k * 4 + 1] + 0.114 * px[k * 4 + 2]; if (k % 3 === 0) vals.push(g[k]); }
    const t = otsu(vals), mask = new Uint8Array(W * H);
    for (let k = 0; k < W * H; k++) mask[k] = g[k] > t ? 1 : 0;
    const { lab, comps } = components(mask, W, H);
    let best = null, bd = 1e18;
    for (const c of comps) {
      if (c.area < 0.02 * W * H) continue;
      const mx = (c.x0 + c.x1) / 2 - W / 2, my = (c.y0 + c.y1) / 2 - H / 2, d = mx * mx + my * my;
      if (d < bd) { bd = d; best = c; }
    }
    if (!best) return null;
    let tl = [0, 0, 1e9], tr = [0, 0, -1e9], br = [0, 0, -1e9], bl = [0, 0, 1e9];
    for (let y = best.y0; y <= best.y1; y++) for (let x = best.x0; x <= best.x1; x++) {
      if (lab[y * W + x] !== best.id) continue;
      const s = x + y, d = x - y;
      if (s < tl[2]) tl = [x, y, s]; if (s > br[2]) br = [x + 1, y + 1, s];
      if (d > tr[2]) tr = [x + 1, y, d]; if (d < bl[2]) bl = [x, y + 1, d];
    }
    let cs = [tl, tr, br, bl].map(p => [p[0], p[1]]);
    // Ecken am Bildrand sind unsicher (Karte verschmilzt mit hellem Hintergrund): aus den anderen schätzen
    const bad = cs.map(([x, y]) => x <= 2 || y <= 2 || x >= W - 2 || y >= H - 2);
    const nb = bad.filter(Boolean).length;
    if (nb === 1) {
      const i = bad.indexOf(true), a = cs[(i + 1) % 4], b = cs[(i + 2) % 4], c = cs[(i + 3) % 4];
      cs[i] = [a[0] + c[0] - b[0], a[1] + c[1] - b[1]];
    } else if (nb === 2) {
      const i = [0, 1, 2, 3].find(j => !bad[j] && !bad[(j + 1) % 4]);
      if (i === undefined) return cs;
      const a = cs[i], b = cs[(i + 1) % 4], v = [b[0] - a[0], b[1] - a[1]], p = [v[1], -v[0]]; // senkrecht, zur Karte hin
      const c = cs[(i + 2) % 4], s = (c[0] - a[0]) * p[0] + (c[1] - a[1]) * p[1] < 0 ? -1 : 1;
      cs[(i + 2) % 4] = [b[0] + s * p[0], b[1] + s * p[1]];
      cs[(i + 3) % 4] = [a[0] + s * p[0], a[1] + s * p[1]];
    }
    return cs;
  }

  // Lage der Scheibe: Ringzahlen sind höher als breit; Aufdruck und Halter sitzen unten.
  // Liefert k = Anzahl Vierteldrehungen im Uhrzeigersinn bis aufrecht, oder null ohne klare Hinweise.
  function orientation(img, cx, cy, ppm, opt = {}) {
    const W = img.w, H = img.h, g = gray(img), vals = [];
    for (let y = 0; y < H; y += 4) for (let x = 0; x < W; x += 4) vals.push(g[y * W + x]);
    vals.sort((a, b) => a - b);
    const white = vals[Math.floor(vals.length * 0.8)], thr = white * 0.55;
    const edge = 3 * ppm, mask = new Uint8Array(W * H);
    for (let y = edge; y < H - edge; y++) for (let x = edge; x < W - edge; x++) if (g[y * W + x] < thr) mask[y * W + x] = 1;
    const { comps } = components(mask, W, H);
    let tall = 0, wide = 0;
    for (const c of comps) {
      const bw = (c.x1 - c.x0 + 1) / ppm, bh = (c.y1 - c.y0 + 1) / ppm, big = Math.max(bw, bh), small = Math.min(bw, bh);
      if (big < 1.8 || big > 7 || small < 0.35 || c.area / ((bw * bh) * ppm * ppm) > 0.85) continue;
      if (opt.axis) {
        // nur Zeichen auf den Achsen durch die Mitte (dort stehen die Ringzahlen), keine Linienstücke oder Halterung
        const mx = (c.x0 + c.x1) / 2 / ppm - cx / ppm, my = (c.y0 + c.y1) / 2 / ppm - cy / ppm, r = Math.hypot(mx, my);
        if (Math.min(Math.abs(mx), Math.abs(my)) > 2.5 + 0.1 * r || r < (opt.rMin || 8) || r > (opt.rMax || 66)) continue;
      }
      if (bh >= 1.3 * bw) tall++; else if (bw >= 1.3 * bh) wide++;
    }
    const res = { tall, wide, k: null };
    const need = opt.axis ? 3 : 2;
    if (tall + wide < (opt.axis ? 8 : 6) || (wide < need * tall && tall < need * wide)) return res;
    // Tinte in den Randstreifen (3 bis 14 mm vom Kartenrand)
    const band = (x0, y0, x1, y1) => { let n = 0; for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) n += g[y * W + x] < thr; return n; };
    const a0 = Math.round(3 * ppm), a1 = Math.round(14 * ppm);
    const top = band(a1, a0, W - a1, a1), bottom = band(a1, H - a1, W - a1, H - a0);
    const left = band(a0, a1, a1, H - a1), right = band(W - a1, a1, W - a0, H - a1);
    res.bands = { top, bottom, left, right };
    if (tall > wide) res.k = top > 1.3 * Math.max(1, bottom) ? 2 : 0;
    else res.k = left > right ? 3 : 1;
    return res;
  }

  // ---------- Personenscheibe mit Zonen A/B/C/D ----------
  // Maße in mm, Ursprung Mitte Zone B, y nach unten. Vermessen an der 14×14-Vorlage.
  const ZT = {
    A: { cx: 0, cy: -45.0, hw: 14.2, hh: 17.9, r: 3 },
    B: { cx: 0, cy: 0, hw: 26.9, hh: 27.1, r: 1.5 },
    C: { cx: 0, cy: 41.5, hw: 26.85, hh: 7.1, r: 0.8 },
    D: { cx: 0, cy: 9.45, hw: 38.3, hh: 44.95, r: 6 },
    rings: [[-27.3, -48.6], [27.3, -48.6]], ringR: [9.8, 4.5], cross: 3.6
  };
  function sdBox(u, v, z) {
    const qx = Math.abs(u - z.cx) - (z.hw - z.r), qy = Math.abs(v - z.cy) - (z.hh - z.r);
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - z.r;
  }
  // Abstand zur Zone in mm (negativ = innen)
  function zoneDist(name, u, v) { return sdBox(u, v, ZT[name]); }
  // Zone der Lochmitte bzw. mit Toleranz t (Lochrand berührt)
  function zoneOf(u, v, t = 0) {
    for (const z of ['A', 'B', 'C', 'D']) if (sdBox(u, v, ZT[z]) <= t) return z;
    return '-';
  }
  // Punkte entlang der gedruckten Linien
  function templatePoints(step = 1) {
    const P = [];
    const box = (z, skipTop) => {
      const x0 = z.cx - z.hw, x1 = z.cx + z.hw, y0 = z.cy - z.hh, y1 = z.cy + z.hh;
      for (let x = x0 + z.r; x <= x1 - z.r; x += step) { if (!skipTop || !skipTop(x)) P.push([x, y0]); P.push([x, y1]); }
      for (let y = y0 + z.r; y <= y1 - z.r; y += step) { P.push([x0, y]); P.push([x1, y]); }
    };
    box(ZT.A); box(ZT.B); box(ZT.C); box(ZT.D, x => Math.abs(x) < ZT.A.hw);
    for (const [cx, cy] of ZT.rings) for (const r of ZT.ringR) for (let a = 0; a < 6.283; a += step / r) P.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    for (let y = -ZT.B.hh; y <= ZT.B.hh; y += step) P.push([0, y]);
    for (let x = -ZT.B.hw; x <= ZT.B.hw; x += step) { P.push([x, -ZT.cross]); P.push([x, ZT.cross]); }
    return P;
  }
  // Schablone auf das entzerrte Bild legen: Drehung k (Viertel im Uhrzeigersinn), Lage tx/ty (mm), Maßstab s
  function fitTemplate(img, ppm, card) {
    const W = img.w, g = gray(img), vals = [];
    for (let i = 0; i < g.length; i += 7) vals.push(g[i]);
    vals.sort((a, b) => a - b);
    const white = vals[Math.floor(vals.length * 0.8)] || 200;
    const dk = new Float32Array(g.length);
    for (let i = 0; i < g.length; i++) dk[i] = Math.max(0, Math.min(1, (white - g[i]) / (white * 0.6)));
    // leicht verwischen, damit die Suche einen Fangbereich hat
    const dkb = blur3(blur3(dk, W, img.h), W, img.h);
    const coarse = templatePoints(2.5), fine = templatePoints(0.7);
    const score = (pts, k, s, tx, ty, map) => {
      let sum = 0, n = 0;
      for (const [u, v] of pts) {
        let a = u, b = v;
        for (let i = 0; i < k; i++) { const t = a; a = -b; b = t; }
        const x = Math.round((tx + s * a) * ppm), y = Math.round((ty + s * b) * ppm);
        if (x < 0 || y < 0 || x >= W || y >= img.h) { n++; continue; }
        sum += map[y * W + x]; n++;
      }
      return sum / n;
    };
    let best = { sc: -1 };
    for (let k = 0; k < 4; k++) for (let s = 0.84; s <= 1.17; s += 0.03)
      for (let ty = card / 2 - 18; ty <= card / 2 + 18; ty += 1.5) for (let tx = card / 2 - 18; tx <= card / 2 + 18; tx += 1.5) {
        const sc = score(coarse, k, s, tx, ty, dkb);
        if (sc > best.sc) best = { sc, k, s, tx, ty };
      }
    // Feinsuche
    let b = { ...best, sc: score(fine, best.k, best.s, best.tx, best.ty, dk) };
    for (const [ds, dd] of [[0.012, 0.6], [0.004, 0.2], [0.0015, 0.07]]) {
      const c = { ...b };
      for (let s = c.s - 3 * ds; s <= c.s + 3 * ds + 1e-9; s += ds) for (let ty = c.ty - 3 * dd; ty <= c.ty + 3 * dd + 1e-9; ty += dd) for (let tx = c.tx - 3 * dd; tx <= c.tx + 3 * dd + 1e-9; tx += dd) {
        const sc = score(fine, c.k, s, tx, ty, dk);
        if (sc > b.sc) b = { sc, k: c.k, s, tx, ty };
      }
    }
    // zweitbeste Drehung zum Vergleich (Sicherheit)
    let alt = 0;
    for (let k = 0; k < 4; k++) if (k !== b.k) for (let s = 0.84; s <= 1.17; s += 0.06) for (let ty = card / 2 - 18; ty <= card / 2 + 18; ty += 3) for (let tx = card / 2 - 18; tx <= card / 2 + 18; tx += 3) alt = Math.max(alt, score(coarse, k, s, tx, ty, dkb));
    return { k: b.k, s: +b.s.toFixed(4), tx: +b.tx.toFixed(2), ty: +b.ty.toFixed(2), score: +b.sc.toFixed(3), alt: +alt.toFixed(3), ok: b.sc > 0.25 && b.sc > 1.4 * alt };
  }

  // Ecken im Uhrzeigersinn ab oben links ordnen (verhindert gespiegelte Einrichtung)
  function orderCorners(cs) {
    const cx = cs.reduce((a, p) => a + p[0], 0) / 4, cy = cs.reduce((a, p) => a + p[1], 0) / 4;
    const o = cs.map(p => p.slice()).sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
    let k = 0; o.forEach((p, i) => { if (p[0] + p[1] < o[k][0] + o[k][1]) k = i; });
    return o.slice(k).concat(o.slice(0, k));
  }

  // ---------- Scheibe über die Ringe finden (ohne Ecken) ----------
  // Schwarzen Spiegel im Kamerabild suchen: dunkle, gefüllte, ellipsenförmige Fläche.
  // rgba: ImageData-artig {data, width, height}. Liefert Mitte und Kovarianz in Pixeln sowie,
  // ob die Fläche nur der Spiegel (r1) oder Spiegel samt grauem Ring (r2) ist.
  function findDisc(rgba, r1, r2) {
    const sw = rgba.width, sh = rgba.height, sd = rgba.data;
    const f = Math.max(1, Math.ceil(Math.max(sw, sh) / 480)), W = Math.floor(sw / f), H = Math.floor(sh / f);
    const g = new Float32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let s = 0;
      for (let j = 0; j < f; j++) for (let i = 0; i < f; i++) { const p = ((y * f + j) * sw + x * f + i) * 4; s += 0.299 * sd[p] + 0.587 * sd[p + 1] + 0.114 * sd[p + 2]; }
      g[y * W + x] = s / (f * f);
    }
    const vals = []; for (let k = 0; k < W * H; k += 2) vals.push(g[k]);
    const t = otsu(vals), mask = new Uint8Array(W * H);
    for (let k = 0; k < W * H; k++) if (g[k] < t) mask[k] = 1;
    const { lab, comps } = components(mask, W, H);
    const samp = (x, y) => { const xi = Math.round(x), yi = Math.round(y); return xi < 0 || yi < 0 || xi >= W || yi >= H ? NaN : g[yi * W + xi]; };
    let best = null;
    for (const c of comps) {
      const bw = c.x1 - c.x0 + 1, bh = c.y1 - c.y0 + 1;
      if (c.area < 60 || c.x0 <= 1 || c.y0 <= 1 || c.x1 >= W - 2 || c.y1 >= H - 2 || bw / bh > 2.2 || bh / bw > 2.2) continue;
      // Löcher füllen (helle Ringlinien, Zahlen, Einschüsse), dann Momente
      const X0 = c.x0, Y0 = c.y0, out = new Uint8Array(bw * bh), st = [];
      const isM = i => lab[(Y0 + ((i / bw) | 0)) * W + X0 + (i % bw)] === c.id;
      for (let i = 0; i < bw; i++) st.push(i, (bh - 1) * bw + i);
      for (let j = 0; j < bh; j++) st.push(j * bw, j * bw + bw - 1);
      while (st.length) {
        const i = st.pop(); if (out[i] || isM(i)) continue; out[i] = 1;
        const xx = i % bw, yy = (i / bw) | 0;
        if (xx > 0) st.push(i - 1); if (xx < bw - 1) st.push(i + 1); if (yy > 0) st.push(i - bw); if (yy < bh - 1) st.push(i + bw);
      }
      let n = 0, sx = 0, sy = 0;
      for (let i = 0; i < bw * bh; i++) if (!out[i]) { sx += i % bw; sy += (i / bw) | 0; n++; }
      if (n < 60) continue;
      const mx = sx / n, my = sy / n;
      let cxx = 0, cxy = 0, cyy = 0;
      for (let i = 0; i < bw * bh; i++) if (!out[i]) { const dx = i % bw - mx, dy = ((i / bw) | 0) - my; cxx += dx * dx; cxy += dx * dy; cyy += dy * dy; }
      cxx /= n; cxy /= n; cyy /= n;
      const tr = cxx + cyy, dt = cxx * cyy - cxy * cxy, disc = Math.sqrt(Math.max(0, tr * tr / 4 - dt));
      const l1 = tr / 2 + disc, l2 = tr / 2 - disc;
      if (l2 <= 0) continue;
      const a = 2 * Math.sqrt(l1), b = 2 * Math.sqrt(l2), fill = n / (Math.PI * a * b);
      if (fill < 0.85 || fill > 1.12 || b / a < 0.45) continue;
      // Umgebung prüfen: außen muss es heller werden (grauer Ring, dann weiß)
      const ex = X0 + mx, ey = Y0 + my;
      // Punkt auf der Ellipse in Richtung th, um den Faktor k gestreckt
      const L = [[cxx, cxy], [cxy, cyy]];
      const at = (th, k) => {
        const ux = Math.cos(th), uy = Math.sin(th);
        // Abstand zum Ellipsenrand in Richtung u: 1/sqrt(u^T (4C)^-1 u)
        const inv = 1 / (4 * dt), q = inv * (uy * uy * cxx - 2 * ux * uy * cxy + ux * ux * cyy);
        const r = 1 / Math.sqrt(q);
        return samp(ex + k * r * ux, ey + k * r * uy);
      };
      const prof = [0.55, 0.85, 1.12, 1.6].map(k => { const v = []; for (let a2 = 0; a2 < 24; a2++) { const s = at(a2 / 24 * 6.2832, k); if (!isNaN(s)) v.push(s); } v.sort((p, q) => p - q); return v.length ? v[v.length >> 1] : NaN; });
      const [i55, i85, i112, i160] = prof;
      if (!(i160 > i55 + 40)) continue;
      const score = n * (i160 - i55);
      if (!best || score > best.score) best = { score, ex, ey, cxx, cxy, cyy, i55, i85, i112, i160 };
    }
    if (!best) return { ok: false };
    // Ist die Fläche nur der Spiegel oder Spiegel samt grauem Ring? Beim grauen Ring ist es kurz vor dem Rand schon heller.
    const withGrey = r2 && best.i85 > best.i55 + 0.3 * (best.i160 - best.i55);
    return { ok: true, x: (best.ex + 0.5) * f, y: (best.ey + 0.5) * f, cxx: best.cxx * f * f, cxy: best.cxy * f * f, cyy: best.cyy * f * f, R: withGrey ? r2 : r1, grey: !!withGrey };
  }

  // Symmetrische Wurzel einer 2×2-Matrix [[a,b],[b,c]]
  function sqrt2(a, b, c) {
    const tr = a + c, dt = a * c - b * b, s = Math.sqrt(Math.max(1e-12, dt)), t = Math.sqrt(tr + 2 * s);
    return [(a + s) / t, b / t, b / t, (c + s) / t];
  }

  // Ringe im entzerrten Bild genau einpassen: Ränder von Spiegel (r1) und grauem Ring (r2) entlang von Strahlen messen,
  // daraus die Ellipse und die affine Korrektur bestimmen. Ergebnis: Mitte c (mm) und Matrix M mit q = M·(p − c) in echten mm.
  function ringAffine(img, ppm, cx, cy, r1, r2, lines = []) {
    const W = img.w, H = img.h, g = gray(img), c0x = cx / ppm, c0y = cy / ppm;
    const bil = (x, y) => {
      if (x < 0 || y < 0 || x >= W - 1 || y >= H - 1) return NaN;
      const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0, k = y0 * W + x0;
      return g[k] * (1 - fx) * (1 - fy) + g[k + 1] * fx * (1 - fy) + g[k + W] * (1 - fx) * fy + g[k + W + 1] * fx * fy;
    };
    const edges = (r2 ? [[0.75 * r1, (r1 + r2) / 2, r1], [(r1 + r2) / 2, 1.25 * r2, r2]] : [[0.75 * r1, 1.3 * r1, r1]]).map(([a, b, R]) => [a - 1.5, b + 1.5, R]);
    const NA = 144, step = 0.1, cand = [];
    for (let a = 0; a < NA; a++) {
      const th = a / NA * 6.2832, ux = Math.cos(th), uy = Math.sin(th);
      for (const [ra, rb, R] of edges) {
        const n = Math.round((rb - ra) / step) + 3, P = new Float32Array(n);
        let bad = false;
        for (let j = 0; j < n; j++) { const r = ra + (j - 1) * step, v = bil((c0x + r * ux) * ppm, (c0y + r * uy) * ppm); if (isNaN(v)) { bad = true; break; } P[j] = v; }
        if (bad) continue;
        // Stufenkante: Mittel außen minus Mittel innen über je 1,2 mm. Dünne Ringlinien zählen dabei kaum.
        const cs = new Float64Array(n + 1); for (let j = 0; j < n; j++) cs[j + 1] = cs[j] + P[j];
        const m0 = Math.round(0.3 / step), m1 = Math.round(1.5 / step), D = new Float32Array(n);
        let bj = -1, bd = 0;
        for (let j = m1; j < n - m1; j++) {
          const d = (cs[j + m1 + 1] - cs[j + m0]) / (m1 - m0 + 1) - (cs[j - m0 + 1] - cs[j - m1]) / (m1 - m0 + 1);
          D[j] = d; if (d > bd) { bd = d; bj = j; }
        }
        if (bj < 0 || bj <= m1 || bj >= n - m1 - 1) continue;
        const dl = D[bj - 1], dr = D[bj + 1], den = dl - 2 * bd + dr;
        const off = den < 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (dl - dr) / den)) : 0;
        const r = ra + (bj - 1 + off) * step;
        cand.push({ x: r * ux, y: r * uy, R, d: bd });
      }
    }
    // dünne dunkle Ringlinien auf Weiß: Mitte der Linie ist ohne Versatz messbar und reicht weit nach außen
    for (let a = 0; a < NA; a++) {
      const th = a / NA * 6.2832, ux = Math.cos(th), uy = Math.sin(th);
      for (const R of lines) {
        const hw = 1.8, n = Math.round(2 * hw / step) + 1, P = new Float32Array(n);
        let bad = false;
        for (let j = 0; j < n; j++) { const r = R - hw + j * step, v = bil((c0x + r * ux) * ppm, (c0y + r * uy) * ppm); if (isNaN(v)) { bad = true; break; } P[j] = v; }
        if (bad) continue;
        let bj = -1, bv = 1e9; for (let j = 2; j < n - 2; j++) if (P[j] < bv) { bv = P[j]; bj = j; }
        if (bj < 3 || bj > n - 4) continue;
        const sorted = Array.from(P).sort((p, q) => p - q), white = sorted[(n * 0.7) | 0], depth = white - bv;
        // genau eine schmale Senke: links und rechts davon wieder hell
        if (depth < 25 || P[Math.max(0, bj - 6)] < bv + 0.6 * depth || P[Math.min(n - 1, bj + 6)] < bv + 0.6 * depth) continue;
        const dl = P[bj - 1], dr = P[bj + 1], den = dl - 2 * bv + dr;
        const off = den > 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (dl - dr) / den)) : 0;
        const r = R - hw + (bj + off) * step;
        cand.push({ x: r * ux, y: r * uy, R, d: depth, line: true });
      }
    }
    if (cand.length < 40) return { ok: false };
    const med = arr => { const v = arr.map(c => c.d).sort((a, b) => a - b); return v.length ? v[v.length >> 1] : 0; };
    const dE = med(cand.filter(c => !c.line)), dL = med(cand.filter(c => c.line));
    // Mit Linien: nur die Linien zählen (Kanten von Spiegel und grauem Ring liegen nicht genau auf den Ringmaßen)
    let pts = cand.filter(c => (lines.length ? c.line : !c.line) && c.d > 0.35 * (c.line ? dL : dE));
    let sol = null, rms = 0;
    for (let it = 0; it < 6; it++) {
      if (pts.length < 30) return { ok: false };
      const A = Array.from({ length: 6 }, () => new Float64Array(6)), bb = new Float64Array(6);
      for (const p of pts) {
        const v = [p.x * p.x, 2 * p.x * p.y, p.y * p.y, -2 * p.x, -2 * p.y, 1], rhs = p.R * p.R;
        for (let i = 0; i < 6; i++) { bb[i] += v[i] * rhs; for (let j = 0; j < 6; j++) A[i][j] += v[i] * v[j]; }
      }
      const z = solve(A.map(r => Array.from(r)), Array.from(bb));
      if (!z) return { ok: false };
      let [qxx, qxy, qyy, bx, by] = z, det = qxx * qyy - qxy * qxy;
      if (!(qxx > 0 && det > 0)) return { ok: false };
      let ccx = (qyy * bx - qxy * by) / det, ccy = (qxx * by - qxy * bx) / det;
      // Gauss-Newton ohne freien Versatz: Abstand in der Ellipsenmetrik muss genau dem Sollradius entsprechen
      const resid = (t, p) => { const dx = p.x - t[3], dy = p.y - t[4]; return Math.sqrt(Math.max(1e-9, t[0] * dx * dx + 2 * t[1] * dx * dy + t[2] * dy * dy)) - p.R; };
      let t = [qxx, qxy, qyy, ccx, ccy];
      for (let gi = 0; gi < 8; gi++) {
        const JJ = Array.from({ length: 5 }, () => new Array(5).fill(0)), Jr = new Array(5).fill(0), hs = [1e-5, 1e-5, 1e-5, 1e-4, 1e-4];
        for (const p of pts) {
          const r0 = resid(t, p), J = hs.map((h, i) => { const u = t.slice(); u[i] += h; return (resid(u, p) - r0) / h; });
          for (let i = 0; i < 5; i++) { Jr[i] += J[i] * r0; for (let j = 0; j < 5; j++) JJ[i][j] += J[i] * J[j]; }
        }
        const dlt = solve(JJ, Jr.map(v => -v));
        if (!dlt) break;
        t = t.map((v, i) => v + dlt[i]);
        if (Math.abs(dlt[3]) + Math.abs(dlt[4]) < 1e-4 && Math.abs(dlt[0]) + Math.abs(dlt[2]) < 1e-6) break;
      }
      [qxx, qxy, qyy, ccx, ccy] = t; det = qxx * qyy - qxy * qxy;
      if (!(qxx > 0 && det > 0)) return { ok: false };
      const res = pts.map(p => resid(t, p));
      const ab = res.map(Math.abs).sort((a, b) => a - b), mad = ab[ab.length >> 1] * 1.48;
      rms = Math.sqrt(res.reduce((a, r) => a + r * r, 0) / res.length);
      sol = { qxx, qxy, qyy, ccx, ccy };
      const lim = Math.max(0.25, 3 * mad), keep = pts.filter((p, i) => Math.abs(res[i]) <= lim);
      if (keep.length === pts.length) break;
      pts = keep;
    }
    const M = sqrt2(sol.qxx, sol.qxy, sol.qyy);
    const e1 = (sol.qxx + sol.qyy) / 2, e2 = Math.sqrt(((sol.qxx - sol.qyy) / 2) ** 2 + sol.qxy ** 2);
    const ratio = Math.sqrt((e1 + e2) / (e1 - e2));
    const ok = rms < (lines.length ? 0.35 : 1.0) && pts.length >= 0.4 * cand.filter(c => lines.length ? c.line : !c.line).length && ratio < 1.5;
    return { ok, M, cx: c0x + sol.ccx, cy: c0y + sol.ccy, rms, n: pts.length, of: cand.length, ratio };
  }

  // Gedruckte Ringe vermessen: je Strahl alle Ringgrenzen suchen (helle Linien im Spiegel, Kante Spiegel,
  // Kante grauer Ring, dunkle Linien auf Weiß), dann gemeinsame Ellipsenform, Mitte und je Ring einen Radius anpassen.
  // geo: { r10, w, black, grey }. Maßstab über die inneren Ringe (10, 9, Spiegel) nach Vorgabe.
  // Ergebnis: M (2×2) und Mitte c (mm im Eingangsbild), sodass q = M·(p − c) echte mm sind; B[i] = Radius der Grenze von Ring 10 − i.
  function measureRings(img, ppm, cx, cy, geo) {
    const W = img.w, H = img.h, g = gray(img), c0x = cx / ppm, c0y = cy / ppm;
    const bil = (x, y) => {
      if (x < 0 || y < 0 || x >= W - 1 || y >= H - 1) return NaN;
      const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0, k = y0 * W + x0;
      return g[k] * (1 - fx) * (1 - fy) + g[k + 1] * fx * (1 - fy) + g[k + W] * (1 - fx) * fy + g[k + W + 1] * fx * fy;
    };
    const E = k => geo.B ? geo.B[10 - k] : geo.r10 + (10 - k) * geo.w, black = geo.black || 8, grey = geo.grey || 0, step = 0.1;
    const NA = 120, pts = [];   // {k, x, y}
    const prof = (ux, uy, ra, rb) => { const n = Math.round((rb - ra) / step) + 1, P = new Float32Array(n); for (let j = 0; j < n; j++) { const v = bil((c0x + (ra + j * step) * ux) * ppm, (c0y + (ra + j * step) * uy) * ppm); if (isNaN(v)) return null; P[j] = v; } return P; };
    // schmale Linie (hell: sgn = 1, dunkel: −1) nahe r0 im Fenster ±hw
    const line = (ux, uy, r0, hw, sgn) => {
      const P = prof(ux, uy, r0 - hw - 1, r0 + hw + 1); if (!P) return null;
      const n = P.length, m = Math.round(1 / step);
      let bj = -1, bv = -1e9;
      for (let j = m; j < n - m; j++) { const v = sgn * P[j]; if (v > bv) { bv = v; bj = j; } }
      if (bj <= m || bj >= n - m - 1) return null;
      const a = sgn * P[bj - 6 > 0 ? bj - 6 : 0], b = sgn * P[bj + 6 < n ? bj + 6 : n - 1];
      if (bv - Math.max(a, b) < 20) return null;      // muss sich deutlich abheben, beidseitig
      const dl = sgn * P[bj - 1], dr = sgn * P[bj + 1], den = dl - 2 * bv + dr;
      const off = den < 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (dl - dr) / den)) : 0;
      return r0 - hw - 1 + (bj + off) * step;
    };
    // Stufe dunkel → hell (über je 1,2 mm gemittelt) nahe r0
    const edge = (ux, uy, r0, hw) => {
      const P = prof(ux, uy, r0 - hw - 1.6, r0 + hw + 1.6); if (!P) return null;
      const n = P.length, cs = new Float64Array(n + 1); for (let j = 0; j < n; j++) cs[j + 1] = cs[j] + P[j];
      const m0 = 3, m1 = 15; let bj = -1, bd = 0, D = new Float32Array(n);
      for (let j = m1; j < n - m1; j++) { const d = (cs[j + m1 + 1] - cs[j + m0]) / (m1 - m0 + 1) - (cs[j - m0 + 1] - cs[j - m1]) / (m1 - m0 + 1); D[j] = d; if (d > bd) { bd = d; bj = j; } }
      if (bj <= m1 || bj >= n - m1 - 1 || bd < 25) return null;
      const den = D[bj - 1] - 2 * bd + D[bj + 1], off = den < 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (D[bj - 1] - D[bj + 1]) / den)) : 0;
      return r0 - hw - 1.6 + (bj + off) * step;
    };
    for (let a = 0; a < NA; a++) {
      const th = a / NA * 6.2832, ux = Math.cos(th), uy = Math.sin(th), got = {};
      // Kante des Spiegels zuerst: sie legt den Maßstab dieses Strahls fest
      let rb = edge(ux, uy, E(black), 0.18 * E(black));
      if (rb == null) continue;
      // helle Grenzlinie direkt an der Kante? Dann zählt die Linie
      const lb = line(ux, uy, rb + 0.4, 0.45, 1);
      got[black] = lb != null && lb > rb - 0.2 ? lb : rb;
      const s = got[black] / E(black);
      for (let k = 10; k > black; k--) { const r = line(ux, uy, E(k) * s, 0.25 * (E(k - 1) - E(k)) * s, 1); if (r != null) got[k] = r; }
      let last = got[black], kk = black - 1;
      if (grey && grey === black - 1) { const dw = (E(grey) - E(black)) * s, r = edge(ux, uy, last + dw, 0.3 * dw); if (r != null) { got[grey] = r; last = r; } else last = null; kk = grey - 1; }
      for (let k = kk; k >= 1 && last != null; k--) {
        const dw = (E(k) - E(k + 1)) * s, r = line(ux, uy, last + dw, 0.3 * dw, -1);
        if (r == null) break;
        got[k] = r; last = r;
      }
      for (const k in got) pts.push({ k: +k, x: got[k] * ux, y: got[k] * uy });
    }
    if (pts.length < 200) return { ok: false, why: 'zu wenige Ringpunkte' };
    // Ausgleich: Q = [[a, b],[b, (1 + b²)/a]] (Fläche 1), Mitte, je Ring ein Radius
    const ks = [...new Set(pts.map(p => p.k))].sort((a, b) => b - a), K = ks.length, idx = {};
    ks.forEach((k, i) => idx[k] = i);
    const rad = ks.map(k => { const v = pts.filter(p => p.k === k).map(p => Math.hypot(p.x, p.y)).sort((a, b) => a - b); return v[v.length >> 1]; });
    let t = [1, 0, 0, 0, ...rad];
    const res = (t, p) => { const a = t[0], b = t[1], c = (1 + b * b) / a, dx = p.x - t[2], dy = p.y - t[3]; return Math.sqrt(Math.max(1e-9, a * dx * dx + 2 * b * dx * dy + c * dy * dy)) - t[4 + idx[p.k]]; };
    let use = pts, rms = 0;
    for (let outer = 0; outer < 5; outer++) {
      for (let it = 0; it < 6; it++) {
        const n = 4 + K, JJ = Array.from({ length: n }, () => new Array(n).fill(0)), Jr = new Array(n).fill(0);
        for (const p of use) {
          const r0 = res(t, p), J = new Array(n).fill(0);
          for (let i = 0; i < 4; i++) { const u = t.slice(), h = i < 2 ? 1e-5 : 1e-4; u[i] += h; J[i] = (res(u, p) - r0) / h; }
          J[4 + idx[p.k]] = -1;
          for (let i = 0; i < n; i++) { if (!J[i]) continue; Jr[i] += J[i] * r0; for (let j = 0; j < n; j++) if (J[j]) JJ[i][j] += J[i] * J[j]; }
        }
        for (let i = 0; i < n; i++) JJ[i][i] += 1e-9;
        const d = solve(JJ, Jr.map(v => -v));
        if (!d) return { ok: false, why: 'Ausgleich' };
        t = t.map((v, i) => v + d[i]);
        if (Math.abs(d[2]) + Math.abs(d[3]) < 1e-4) break;
      }
      const r = use.map(p => res(t, p)), ab = r.map(Math.abs).sort((a, b) => a - b), mad = ab[ab.length >> 1] * 1.48;
      rms = Math.sqrt(r.reduce((a, v) => a + v * v, 0) / r.length);
      const lim = Math.max(0.2, 3 * mad), keep = use.filter((p, i) => Math.abs(r[i]) <= lim);
      if (keep.length === use.length) break;
      use = keep;
    }
    // Maßstab aus den inneren Ringen
    let sn = 0, sd = 0;
    for (const k of ks) if (k >= black) { const rho = t[4 + idx[k]]; sn += rho * E(k); sd += rho * rho; }
    if (!sd) return { ok: false, why: 'innere Ringe fehlen' };
    const lam = sn / sd, a = t[0], b = t[1], c = (1 + b * b) / a, Mq = sqrt2(a, b, c).map(v => v * lam);
    const B = []; for (let k = 10; k >= 1; k--) B.push(idx[k] != null ? t[4 + idx[k]] * lam : null);
    const cnt = k => use.filter(p => p.k === k).length;
    const need = [10, 9, black, grey].filter(Boolean), outerOk = [1, 2, 3, 4, 5, 6].filter(k => k < (grey || black) && cnt(k) >= 0.35 * NA).length;
    const ok = rms * lam < 0.3 && need.every(k => cnt(k) >= 0.35 * NA) && outerOk >= Math.min(4, (grey || black) - 1) && B.every((v, i) => v != null && (i === 0 || v > B[i - 1] + 1));
    // Form (Entzerrung) ist schon bei etwas größerer Streuung brauchbar, die Ringmaße erst bei kleiner
    const shape = rms * lam < 0.6 && need.every(k => cnt(k) >= 0.35 * NA) && outerOk >= 2;
    return { ok, shape, M: Mq, cx: c0x + t[2], cy: c0y + t[3], B, rms: rms * lam, n: use.length, counts: Object.fromEntries(ks.map(k => [k, cnt(k)])), why: ok ? '' : 'Ringe nicht vollständig' };
  }

  return { measureRings, findDisc, ringAffine, sqrt2, ZT, zoneDist, zoneOf, templatePoints, fitTemplate, orientation, orderCorners, homography, apply, mul, warp, gray, normalize, align, refine, blurImg, detect, findCenter, fitRings, score, findCard, diskOffsets };
})();
if (typeof module !== 'undefined') module.exports = Core;
