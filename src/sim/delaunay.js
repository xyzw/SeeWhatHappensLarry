// 2D Delaunay triangulation and blue-noise point sampling.
//
// Cracks in frakture can only run along element faces (see fracture.js), so
// the mesh must not have preferred directions: a structured grid would make
// every crack follow grid lines. We therefore build walls from a Poisson-disk
// point set triangulated with Delaunay, which is statistically isotropic.

/**
 * Bowyer-Watson Delaunay triangulation with an x-sweep.
 * @param {Float64Array} pts  flat [x0,y0,x1,y1,...]
 * @returns {Int32Array} flat CCW triangles [a,b,c,...]
 */
export function delaunay(pts) {
  const n = pts.length >> 1;
  if (n < 3) return new Int32Array(0);

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = pts[2 * i], y = pts[2 * i + 1];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  const dmax = Math.max(maxX - minX, maxY - minY);
  const midX = 0.5 * (minX + maxX), midY = 0.5 * (minY + maxY);

  // Point coordinates plus the three vertices of a far-away super-triangle.
  const px = new Float64Array(n + 3), py = new Float64Array(n + 3);
  for (let i = 0; i < n; i++) { px[i] = pts[2 * i]; py[i] = pts[2 * i + 1]; }
  const BIG = 64;
  px[n] = midX - BIG * dmax;     py[n] = midY - BIG * dmax * 0.5;
  px[n + 1] = midX;              py[n + 1] = midY + BIG * dmax;
  px[n + 2] = midX + BIG * dmax; py[n + 2] = midY - BIG * dmax * 0.5;

  const order = new Int32Array(n);
  for (let i = 0; i < n; i++) order[i] = i;
  order.sort((a, b) => (px[a] - px[b]) || (py[a] - py[b]));

  // Open triangles (may still be invalidated by points further right).
  let cap = 64;
  let ta = new Int32Array(cap), tb = new Int32Array(cap), tc = new Int32Array(cap);
  let ccx = new Float64Array(cap), ccy = new Float64Array(cap), cr2 = new Float64Array(cap);
  let nOpen = 0;
  const done = []; // closed triangles, flat

  function grow() {
    cap *= 2;
    const g = (old, T) => { const a = new T(cap); a.set(old); return a; };
    ta = g(ta, Int32Array); tb = g(tb, Int32Array); tc = g(tc, Int32Array);
    ccx = g(ccx, Float64Array); ccy = g(ccy, Float64Array); cr2 = g(cr2, Float64Array);
  }

  function addTri(a, b, c) {
    if (nOpen === cap) grow();
    const ax = px[a], ay = py[a];
    const bx = px[b] - ax, by = py[b] - ay;
    const cx = px[c] - ax, cy = py[c] - ay;
    const d = 2 * (bx * cy - by * cx);
    const b2 = bx * bx + by * by, c2 = cx * cx + cy * cy;
    const ux = (cy * b2 - by * c2) / d;
    const uy = (bx * c2 - cx * b2) / d;
    ta[nOpen] = a; tb[nOpen] = b; tc[nOpen] = c;
    ccx[nOpen] = ax + ux; ccy[nOpen] = ay + uy; cr2[nOpen] = ux * ux + uy * uy;
    nOpen++;
  }

  addTri(n, n + 1, n + 2);

  let edges = new Int32Array(256);
  for (let oi = 0; oi < n; oi++) {
    const p = order[oi];
    const x = px[p], y = py[p];
    let ne = 0;
    for (let t = nOpen - 1; t >= 0; t--) {
      const dx = x - ccx[t];
      const dx2 = dx * dx;
      let remove = false;
      if (dx > 0 && dx2 > cr2[t]) {
        // Entirely to the left of the sweep line: final.
        done.push(ta[t], tb[t], tc[t]);
        remove = true;
      } else {
        const dy = y - ccy[t];
        if (dx2 + dy * dy < cr2[t]) {
          if (ne + 6 > edges.length) { const e2 = new Int32Array(edges.length * 2); e2.set(edges); edges = e2; }
          edges[ne++] = ta[t]; edges[ne++] = tb[t];
          edges[ne++] = tb[t]; edges[ne++] = tc[t];
          edges[ne++] = tc[t]; edges[ne++] = ta[t];
          remove = true;
        }
      }
      if (remove) {
        nOpen--;
        ta[t] = ta[nOpen]; tb[t] = tb[nOpen]; tc[t] = tc[nOpen];
        ccx[t] = ccx[nOpen]; ccy[t] = ccy[nOpen]; cr2[t] = cr2[nOpen];
      }
    }
    // Edges shared by two removed triangles are interior to the cavity.
    for (let i = 0; i < ne; i += 2) {
      const a = edges[i], b = edges[i + 1];
      if (a < 0) continue;
      let dup = false;
      for (let j = i + 2; j < ne; j += 2) {
        if (edges[j] === b && edges[j + 1] === a) { edges[j] = -1; dup = true; break; }
        if (edges[j] === a && edges[j + 1] === b) { edges[j] = -1; dup = true; break; }
      }
      if (!dup) addTri(a, b, p);
    }
  }
  for (let t = 0; t < nOpen; t++) done.push(ta[t], tb[t], tc[t]);

  // Drop triangles touching the super-triangle and enforce CCW winding.
  const out = [];
  for (let i = 0; i < done.length; i += 3) {
    let a = done[i], b = done[i + 1], c = done[i + 2];
    if (a >= n || b >= n || c >= n) continue;
    const area2 = (px[b] - px[a]) * (py[c] - py[a]) - (py[b] - py[a]) * (px[c] - px[a]);
    if (area2 < 0) { const t = b; b = c; c = t; }
    out.push(a, b, c);
  }
  return Int32Array.from(out);
}

/**
 * Bridson Poisson-disk sampling of the open rectangle, seeded from a set of
 * fixed points (the boundary samples) which are kept as-is.
 * @returns {number[]} flat [x,y,...] of fixed points followed by new points
 */
export function poissonDisk(x0, y0, x1, y1, r, rng, fixed, margin, tries = 30, scale = null) {
  const cell = r / Math.SQRT2;
  const gw = Math.max(1, Math.ceil((x1 - x0) / cell) + 1);
  const gh = Math.max(1, Math.ceil((y1 - y0) / cell) + 1);
  const grid = new Int32Array(gw * gh).fill(-1);
  const pts = [];
  const active = [], sizes = [];
  const r2 = r * r;
  const ix0 = x0 + margin, ix1 = x1 - margin, iy0 = y0 + margin, iy1 = y1 - margin;

  const put = (x, y) => {
    const id = pts.length >> 1;
    pts.push(x, y);
    if (scale) sizes.push(scale(x, y));
    const gx = Math.min(gw - 1, Math.max(0, Math.floor((x - x0) / cell)));
    const gy = Math.min(gh - 1, Math.max(0, Math.floor((y - y0) / cell)));
    grid[gy * gw + gx] = id;
    active.push(id);
  };
  const fits = (x, y, size) => {
    // Bins are sized for the finest spacing. In graded meshes exclude the
    // average of the two local radii for an even transition between them.
    const reach = scale ? Math.ceil(.5 * (size + scale.max) * Math.SQRT2) : 2;
    const gx = Math.floor((x - x0) / cell), gy = Math.floor((y - y0) / cell);
    const ax = Math.max(0, gx - reach), bx = Math.min(gw - 1, gx + reach);
    const ay = Math.max(0, gy - reach), by = Math.min(gh - 1, gy + reach);
    for (let j = ay; j <= by; j++) {
      for (let i = ax; i <= bx; i++) {
        const id = grid[j * gw + i];
        if (id < 0) continue;
        const dx = pts[2 * id] - x, dy = pts[2 * id + 1] - y;
        const min2 = scale ? r2 * (.5 * (size + sizes[id])) ** 2 : r2;
        if (dx * dx + dy * dy < min2) return false;
      }
    }
    return true;
  };

  for (let i = 0; i < fixed.length; i += 2) put(fixed[i], fixed[i + 1]);
  if (active.length === 0) put(ix0 + rng() * (ix1 - ix0), iy0 + rng() * (iy1 - iy0));

  while (active.length > 0) {
    const ai = Math.floor(rng() * active.length);
    const id = active[ai];
    const bx = pts[2 * id], by = pts[2 * id + 1];
    let placed = false;
    for (let k = 0; k < tries; k++) {
      const ang = rng() * 6.283185307179586;
      const rad = r * (scale ? sizes[id] : 1) * (1 + rng());
      const x = bx + rad * Math.cos(ang), y = by + rad * Math.sin(ang);
      if (x < ix0 || x > ix1 || y < iy0 || y > iy1) continue;
      const size = scale ? scale(x, y) : 1;
      if (scale && Math.min(x-x0, x1-x, y-y0, y1-y) < margin * size) continue;
      if (!fits(x, y, size)) continue;
      put(x, y);
      placed = true;
      break;
    }
    if (!placed) { active[ai] = active[active.length - 1]; active.pop(); }
  }
  return pts;
}

// Normalised spacing shared by flat plates and unrolled curved panes.
export function focusedScale(h, focus, growth = .15) {
  const {aim, radius, outer} = focus;
  if (!(h > 0 && outer >= h && radius > 0 && aim?.length === 2 && aim.every(Number.isFinite))) {
    throw new RangeError('Invalid mesh focus');
  }
  // Grow the spacing gradually beyond the initial impact patch.
  const scale = (x,y) => Math.min(outer/h, 1 + growth/h * Math.max(0, Math.hypot(x-aim[0], y-aim[1]) - radius));
  scale.max = outer/h;
  return scale;
}

/**
 * Isotropic, well-shaped triangulation of an axis-aligned rectangle with
 * target edge length h. Boundary samples follow the local spacing;
 * interior samples are blue noise relaxed by a few Laplacian sweeps.
 * @returns {{pts: Float64Array, tris: Int32Array, nBoundary: number}}
 */
export function triangulateRect(x0, y0, x1, y1, h, rng, relaxIters = 4, focus = null) {
  const w = x1 - x0, ht = y1 - y0;
  const fixed = [];
  let scale = null;
  if (focus) {
    scale = focusedScale(h, focus);
    // Distribute boundary points uniformly in integral(ds / h(s)). This
    // also handles a shot right next to an edge or corner of the plate.
    const side = (x,y,dx,dy) => {
      const length = Math.hypot(dx,dy), n = Math.ceil(4 * length/h);
      const s = new Float64Array(n+1);
      for (let i = 0; i < n; i++) {
        const t = (i+.5)/n;
        s[i+1] = s[i] + length / (n * h * scale(x+t*dx,y+t*dy));
      }
      const count = Math.max(1, Math.round(s[n]));
      for (let j = 0, i = 0; j < count; j++) {
        const goal = j*s[n]/count;
        while (s[i+1] < goal) i++;
        const t = (i + (goal-s[i])/(s[i+1]-s[i]))/n;
        fixed.push(x+t*dx, y+t*dy);
      }
    };
    side(x0,y0,w,0); side(x1,y0,0,ht); side(x1,y1,-w,0); side(x0,y1,0,-ht);
  } else {
    const nx = Math.max(1, Math.round(w / h)), ny = Math.max(1, Math.round(ht / h));
    for (let i = 0; i < nx; i++) fixed.push(x0 + (w * i) / nx, y0);
    for (let j = 0; j < ny; j++) fixed.push(x1, y0 + (ht * j) / ny);
    for (let i = 0; i < nx; i++) fixed.push(x1 - (w * i) / nx, y1);
    for (let j = 0; j < ny; j++) fixed.push(x0, y1 - (ht * j) / ny);
  }
  const nBoundary = fixed.length >> 1;

  const flat = poissonDisk(x0, y0, x1, y1, 0.74 * h, rng, fixed, 0.6 * h, 30, scale);
  const pts = Float64Array.from(flat);
  const n = pts.length >> 1;
  const area = w * ht;

  let tris = delaunay(pts);
  const sx = new Float64Array(n), sy = new Float64Array(n), cnt = new Int32Array(n);
  for (let it = 0; it < relaxIters; it++) {
    sx.fill(0); sy.fill(0); cnt.fill(0);
    for (let t = 0; t < tris.length; t += 3) {
      for (let e = 0; e < 3; e++) {
        const a = tris[t + e], b = tris[t + ((e + 1) % 3)];
        sx[a] += pts[2 * b]; sy[a] += pts[2 * b + 1]; cnt[a]++;
        sx[b] += pts[2 * a]; sy[b] += pts[2 * a + 1]; cnt[b]++;
      }
    }
    for (let i = nBoundary; i < n; i++) {
      if (cnt[i] === 0) continue;
      // Under-relaxed so the point set stays irregular.
      pts[2 * i] += 0.7 * (sx[i] / cnt[i] - pts[2 * i]);
      pts[2 * i + 1] += 0.7 * (sy[i] / cnt[i] - pts[2 * i + 1]);
    }
    tris = delaunay(pts);
  }

  // The triangulation must tile the rectangle exactly.
  let sum = 0;
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t], b = tris[t + 1], c = tris[t + 2];
    sum += 0.5 * ((pts[2 * b] - pts[2 * a]) * (pts[2 * c + 1] - pts[2 * a + 1]) -
                  (pts[2 * b + 1] - pts[2 * a + 1]) * (pts[2 * c] - pts[2 * a]));
  }
  if (Math.abs(sum - area) > 1e-9 * area) {
    throw new Error(`triangulateRect: triangulation does not tile the rectangle (area ${sum} vs ${area})`);
  }
  return { pts, tris, nBoundary };
}
