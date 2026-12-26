// Crack initiation and propagation.
//
// The criterion is the separation tensor of O'Brien & Hodgins (1999, eqs.
// 28-32). For each element the elastic stress is split into its tensile and
// compressive parts,
//
//     S+ = sum_i max(0, l_i) n_i n_i^T        S- = S - S+
//
// which give the tensile and compressive force f+, f- the element exerts on
// each of its nodes. At a node, with {f+}, {f-} the sets of element forces and
// f+, f- (no braces) their sums,
//
//     sep = 1/2 ( -m(f+) + sum m({f+}) + m(f-) - sum m({f-}) ),   m(a) = a a^T/|a|
//
// If the largest eigenvalue of sep exceeds the toughness, the material fails
// at that node along the plane normal to the corresponding eigenvector.
//
// Two things differ from the paper, both for the sake of interactive rates:
//
//  1. sep has units of force and therefore grows with element size. We divide
//     its eigenvalue by A(d) = 1/6 sum_e |a_e . d|, a_e being the area vector
//     of the face opposite the node in element e. For a uniform uniaxial
//     tension T along d this gives exactly T on any mesh, so toughness is a
//     tensile strength in Pa.
//
//  2. The paper splits the elements the plane passes through and re-meshes
//     locally. That creates arbitrarily small elements, which is fatal for an
//     explicit time step. Following Parker & O'Brien (2009), the crack is
//     instead snapped to existing element faces: each element around the node
//     goes to the side of the plane its centroid is on. The node is duplicated
//     and no element is ever created or reshaped.

//
// Reuse a node's previous result if the stresses around it have barely
// changed. Each element keeps a reference stress. When its stress moves by
// more than `skipEta` times the local strength, the reference is renewed and
// the move charged to the four nodes. A node is tested again when its last
// ratio plus `skipGain` times the average movement could reach 1. This is a
// heuristic because the opening direction and projected area can vary.
// Small rings are always tested, and cached results expire after `skipMax`
// passes or when a crack changes the ring. See pass().

import { maxEigen } from './eig3.js';
import { TP, HOT_FRACTION } from './world.js';

const MAXC = 64; // most fracture cells around one node the graph cut handles
const ACC = 12; // per candidate: f+ (3), f- (3), sum of m(f+) - m(f-) (6)

export class Fracture {
  constructor(world, opts = {}) {
    this.w = world;
    world.fracture = this;
    const N = world.maxNodes, T = world.nTets;

    // Optional bound on the number of cracks initiated in a single pass.
    this.maxSplitsPerPass = opts.maxSplitsPerPass ?? 1e9;
    this.retryDelay = opts.retryDelay ?? 6;   // passes to wait after a plane that separates nothing
    // Graph-cut weights (see _chooseSides): cost of opening a face that lies
    // exactly in the fracture plane, relative to its area, and the weight of
    // a cell ending up on the wrong side of the plane.
    this.cutFloor = opts.cutFloor ?? 0.5;
    this.sideWeight = opts.sideWeight ?? 1.0;
    // Heuristic screening of nodes whose stresses have changed little.
    this.skip = opts.skip ?? true;
    this.skipEta = opts.skipEta ?? 0.03;      // stress move, as a fraction of the toughness, that renews an element's reference
    this.skipGain = opts.skipGain ?? 3;       // how much a node's ratio is taken to rise per unit of mean stress move
    this.skipMax = opts.skipMax ?? 32;        // passes after which a node is tested regardless
    this.skipMinRing = opts.skipMinRing ?? 6; // nodes with fewer elements are always tested: their ratio is too touchy

    this.passId = 0;
    this.nodeStamp = new Int32Array(N);
    this.nodeSlot = new Int32Array(N).fill(-1);
    this.blockStamp = new Int32Array(N);
    this.failUntil = new Int32Array(N);
    this.pinchStamp = new Int32Array(N);
    this.tetStamp = new Int32Array(T);
    this.lastEval = new Int32Array(N);        // pass of the node's last test (0: never, or its ring has changed since)
    this.lastRatio = new Float32Array(N);     // what that test found
    this.drift = new Float32Array(N);         // stress moves charged to the node since, in units of toughness
    this.dead = new Uint8Array(N);            // the node's elements are all of one cell: it can never split
    this.refPass = new Int32Array(T);         // 0 until the element has a reference stress
    this.ref = new Float32Array(6 * T);       // the element's reference stress
    this.cache = new Float64Array(15 * 256);  // F and S of the elements in work
    this.candRing = new Int32Array(256);      // elements at each candidate
    this.tetLocal = new Int32Array(T);
    this.tetLocalStamp = new Int32Array(T);
    this.localStamp = 0;

    this.cand = new Int32Array(256);
    this.test = new Int32Array(256);
    this.acc = new Float64Array(256 * ACC);
    this.need = new Int32Array(T);
    this.selNode = new Int32Array(256);
    this.selRatio = new Float64Array(256);
    this.selDir = new Float64Array(256 * 3);
    this.selOrder = [];

    // scratch for one node's ring of elements
    this.ringCap = 128;
    this._allocRing();
    this.pinch = new Int32Array(1024);
    this.cellLocal = new Int32Array(world.nCells);
    this.cellLocalStamp = new Int32Array(world.nCells);
    this.cutCellId = new Int32Array(MAXC);
    this.cellArea = new Float64Array(world.nCells);
    this.cutCap = new Float64Array((MAXC + 2) * (MAXC + 2));
    this.cutParent = new Int32Array(MAXC + 2);
    this.cutQueue = new Int32Array(MAXC + 2);
    this.newNodes = new Int32Array(256);
    this.nNew = 0;

    this._sp = new Float64Array(3);
    this._dir = new Float64Array(3);

    // Positions of recent failures, for the renderer (dust, sound, ...).
    this.events = [];
    this.maxEvents = 512;

    // Diagnostics of the last pass.
    this.lastCandidates = 0;
    this.lastTested = 0;
    this.lastSplits = 0;
    this.lastMaxRatio = 0;
    this.stats = { passes: 0, candidates: 0, tested: 0, failed: 0 };
  }

  _allocRing() {
    const c = this.ringCap;
    this.ringCorner = new Int32Array(c);
    this.ringSide = new Int8Array(c);
    this.ringParent = new Int32Array(c);
    this.ringVol = new Float64Array(c);
    this.ringNode = new Int32Array(c);
    this.ringCell = new Int32Array(c);
  }

  /**
   * Normalised separation stress at a node for the current configuration,
   * using every element attached to it. Returns the tensile stress in Pa and
   * writes the plane normal to outDir. Used by tests and the stress display;
   * the fracture pass computes the same quantity in bulk.
   */
  nodeSeparation(n, outDir) {
    const w = this.w;
    const acc = this.acc;
    acc.fill(0, 0, ACC);
    for (let c = w.nodeHead[n]; c >= 0; c = w.cornerNext[c]) {
      const t = c >> 2, k = c & 3;
      this._stress(t, this.cache, 0);
      this._forces(t, this.cache, 0, k === 0 ? 0 : -1, k === 1 ? 0 : -1, k === 2 ? 0 : -1, k === 3 ? 0 : -1);
    }
    return this._evaluate(n, 0, outDir);
  }

  /** Deformation gradient F (9) and elastic stress S (6) of element t, written to c[o..o+15). */
  _stress(t, c, o) {
    const w = this.w;
    const x = w.x, tet = w.tet, Bm = w.Bm, tp = w.tp, ep = w.ep;
    const t4 = t << 2;
    const i0 = tet[t4] * 3, i1 = tet[t4 + 1] * 3, i2 = tet[t4 + 2] * 3, i3 = tet[t4 + 3] * 3;
    const x0 = x[i0], y0 = x[i0 + 1], z0 = x[i0 + 2];
    const d1x = x[i1] - x0, d1y = x[i1 + 1] - y0, d1z = x[i1 + 2] - z0;
    const d2x = x[i2] - x0, d2y = x[i2 + 1] - y0, d2z = x[i2 + 2] - z0;
    const d3x = x[i3] - x0, d3y = x[i3 + 1] - y0, d3z = x[i3 + 2] - z0;
    const o9 = t * 9;
    const b00 = Bm[o9], b01 = Bm[o9 + 1], b02 = Bm[o9 + 2];
    const b10 = Bm[o9 + 3], b11 = Bm[o9 + 4], b12 = Bm[o9 + 5];
    const b20 = Bm[o9 + 6], b21 = Bm[o9 + 7], b22 = Bm[o9 + 8];
    const Fxx = d1x * b00 + d2x * b10 + d3x * b20, Fxy = d1x * b01 + d2x * b11 + d3x * b21, Fxz = d1x * b02 + d2x * b12 + d3x * b22;
    const Fyx = d1y * b00 + d2y * b10 + d3y * b20, Fyy = d1y * b01 + d2y * b11 + d3y * b21, Fyz = d1y * b02 + d2y * b12 + d3y * b22;
    const Fzx = d1z * b00 + d2z * b10 + d3z * b20, Fzy = d1z * b01 + d2z * b11 + d3z * b21, Fzz = d1z * b02 + d2z * b12 + d3z * b22;
    const o6 = t * 6;
    const Exx = 0.5 * (Fxx * Fxx + Fyx * Fyx + Fzx * Fzx - 1) - ep[o6];
    const Eyy = 0.5 * (Fxy * Fxy + Fyy * Fyy + Fzy * Fzy - 1) - ep[o6 + 1];
    const Ezz = 0.5 * (Fxz * Fxz + Fyz * Fyz + Fzz * Fzz - 1) - ep[o6 + 2];
    const Exy = 0.5 * (Fxx * Fxy + Fyx * Fyy + Fzx * Fzy) - ep[o6 + 3];
    const Eyz = 0.5 * (Fxy * Fxz + Fyy * Fyz + Fzy * Fzz) - ep[o6 + 4];
    const Ezx = 0.5 * (Fxz * Fxx + Fyz * Fyx + Fzz * Fzx) - ep[o6 + 5];
    const op = t * TP;
    const lam = tp[op], mu2 = 2 * tp[op + 1];
    const lt = lam * (Exx + Eyy + Ezz);
    c[o] = Fxx; c[o + 1] = Fxy; c[o + 2] = Fxz;
    c[o + 3] = Fyx; c[o + 4] = Fyy; c[o + 5] = Fyz;
    c[o + 6] = Fzx; c[o + 7] = Fzy; c[o + 8] = Fzz;
    c[o + 9] = lt + mu2 * Exx; c[o + 10] = lt + mu2 * Eyy; c[o + 11] = lt + mu2 * Ezz;
    c[o + 12] = mu2 * Exy; c[o + 13] = mu2 * Eyz; c[o + 14] = mu2 * Ezx;
    const branch = w.maxwell && w.maxwell[w.tetBody[t]];
    if (branch) {
      const h = branch.sample(t, w, Exx, Eyy, Ezz, Exy, Eyz, Ezx);
      const k = mu2 * branch.fraction;
      for (let j = 0; j < 6; j++) c[o + 9 + j] -= k * h[j];
    }
  }

  /** Accumulate forces from F and S at c[o]. A negative slot skips that corner. */
  _forces(t, c, o, s0, s1, s2, s3) {
    const w = this.w, Bm = w.Bm;
    const o9 = t * 9;
    const b00 = Bm[o9], b01 = Bm[o9 + 1], b02 = Bm[o9 + 2];
    const b10 = Bm[o9 + 3], b11 = Bm[o9 + 4], b12 = Bm[o9 + 5];
    const b20 = Bm[o9 + 6], b21 = Bm[o9 + 7], b22 = Bm[o9 + 8];
    const Fxx = c[o], Fxy = c[o + 1], Fxz = c[o + 2];
    const Fyx = c[o + 3], Fyy = c[o + 4], Fyz = c[o + 5];
    const Fzx = c[o + 6], Fzy = c[o + 7], Fzz = c[o + 8];
    const Sxx = c[o + 9], Syy = c[o + 10], Szz = c[o + 11], Sxy = c[o + 12], Syz = c[o + 13], Szx = c[o + 14];
    const vol = w.tp[t * TP + 6];

    // P = F S (total elastic)
    const Pxx = Fxx * Sxx + Fxy * Sxy + Fxz * Szx, Pxy = Fxx * Sxy + Fxy * Syy + Fxz * Syz, Pxz = Fxx * Szx + Fxy * Syz + Fxz * Szz;
    const Pyx = Fyx * Sxx + Fyy * Sxy + Fyz * Szx, Pyy = Fyx * Sxy + Fyy * Syy + Fyz * Syz, Pyz = Fyx * Szx + Fyy * Syz + Fyz * Szz;
    const Pzx = Fzx * Sxx + Fzy * Sxy + Fzz * Szx, Pzy = Fzx * Sxy + Fzy * Syy + Fzz * Syz, Pzz = Fzx * Szx + Fzy * Syz + Fzz * Szz;
    const nv = -vol;
    // total elastic force on nodes 1..3
    const g1x = nv * (Pxx * b00 + Pxy * b01 + Pxz * b02), g1y = nv * (Pyx * b00 + Pyy * b01 + Pyz * b02), g1z = nv * (Pzx * b00 + Pzy * b01 + Pzz * b02);
    const g2x = nv * (Pxx * b10 + Pxy * b11 + Pxz * b12), g2y = nv * (Pyx * b10 + Pyy * b11 + Pyz * b12), g2z = nv * (Pzx * b10 + Pzy * b11 + Pzz * b12);
    const g3x = nv * (Pxx * b20 + Pxy * b21 + Pxz * b22), g3y = nv * (Pyx * b20 + Pyy * b21 + Pyz * b22), g3z = nv * (Pzx * b20 + Pzy * b21 + Pzz * b22);
    // Test for a semidefinite stress using the characteristic polynomial.
    // Its eigenvalues have the same sign (allowing zeros) iff the sum of
    // pairwise products and the product of trace and determinant are >= 0.
    let p1x, p1y, p1z, p2x, p2y, p2z, p3x, p3y, p3z;
    const tr = Sxx + Syy + Szz;
    const minor = Syy * Szz - Syz * Syz;
    const pairs = Sxx * (Syy + Szz) - Sxy * Sxy - Szx * Szx + minor;
    const det = Sxx * minor - Sxy * (Sxy * Szz - Syz * Szx) + Szx * (Sxy * Syz - Syy * Szx);
    if (pairs >= 0 && tr * det >= 0) {
      if (tr > 0) {
        p1x = g1x; p1y = g1y; p1z = g1z;
        p2x = g2x; p2y = g2y; p2z = g2z;
        p3x = g3x; p3y = g3y; p3z = g3z;
      } else p1x = p1y = p1z = p2x = p2y = p2z = p3x = p3y = p3z = 0;
    } else {
      // For mixed signs one part has rank one. A positive determinant
      // means one tensile direction, a negative one means one compressive
      // direction. With a zero eigenvalue either part is rank one.
      const sp = this._sp;
      const tensile = det > 0;
      const ev = tensile ? maxEigen(Sxx, Syy, Szz, Sxy, Syz, Szx, sp)
                         : -maxEigen(-Sxx, -Syy, -Szz, -Sxy, -Syz, -Szx, sp);
      // Apply the projector directly: -V F (lambda n n^T) grad N.
      const nx = sp[0], ny = sp[1], nz = sp[2];
      const scale = nv * ev;
      const fx = scale * (Fxx * nx + Fxy * ny + Fxz * nz);
      const fy = scale * (Fyx * nx + Fyy * ny + Fyz * nz);
      const fz = scale * (Fzx * nx + Fzy * ny + Fzz * nz);
      const d1 = nx * b00 + ny * b01 + nz * b02;
      const d2 = nx * b10 + ny * b11 + nz * b12;
      const d3 = nx * b20 + ny * b21 + nz * b22;
      if (tensile) {
        p1x = fx * d1; p1y = fy * d1; p1z = fz * d1;
        p2x = fx * d2; p2y = fy * d2; p2z = fz * d2;
        p3x = fx * d3; p3y = fy * d3; p3z = fz * d3;
      } else {
        p1x = g1x - fx * d1; p1y = g1y - fy * d1; p1z = g1z - fz * d1;
        p2x = g2x - fx * d2; p2y = g2y - fy * d2; p2z = g2z - fz * d2;
        p3x = g3x - fx * d3; p3y = g3y - fy * d3; p3z = g3z - fz * d3;
      }
    }

    if (s0 >= 0) this._add(s0, -(p1x + p2x + p3x), -(p1y + p2y + p3y), -(p1z + p2z + p3z), -(g1x + g2x + g3x), -(g1y + g2y + g3y), -(g1z + g2z + g3z));
    if (s1 >= 0) this._add(s1, p1x, p1y, p1z, g1x, g1y, g1z);
    if (s2 >= 0) this._add(s2, p2x, p2y, p2z, g2x, g2y, g2z);
    if (s3 >= 0) this._add(s3, p3x, p3y, p3z, g3x, g3y, g3z);
  }

  /** Accumulate one element's tensile force p and total force g at a slot. */
  _add(s, px, py, pz, gx, gy, gz) {
    const a = this.acc, o = s * ACC;
    a[o] += px; a[o + 1] += py; a[o + 2] += pz;
    const pl = Math.sqrt(px * px + py * py + pz * pz);
    const ip = pl > 1e-300 ? 1 / pl : 0;
    const mx = gx - px, my = gy - py, mz = gz - pz;
    a[o + 3] += mx; a[o + 4] += my; a[o + 5] += mz;
    const ml = Math.sqrt(mx * mx + my * my + mz * mz);
    const im = ml > 1e-300 ? 1 / ml : 0;
    a[o + 6] += px * px * ip - mx * mx * im;
    a[o + 7] += py * py * ip - my * my * im;
    a[o + 8] += pz * pz * ip - mz * mz * im;
    a[o + 9] += px * py * ip - mx * my * im;
    a[o + 10] += py * pz * ip - my * mz * im;
    a[o + 11] += pz * px * ip - mz * mx * im;
  }

  /** Separation tensor of slot s -> normalised tensile stress and direction. */
  _evaluate(n, s, outDir) {
    const a = this.acc, o = s * ACC;
    let xx = a[o + 6], yy = a[o + 7], zz = a[o + 8];
    let xy = a[o + 9], yz = a[o + 10], zx = a[o + 11];
    const px = a[o], py = a[o + 1], pz = a[o + 2];
    const pl = Math.sqrt(px * px + py * py + pz * pz);
    if (pl > 1e-300) {
      const ip = 1 / pl;
      xx -= px * px * ip; yy -= py * py * ip; zz -= pz * pz * ip;
      xy -= px * py * ip; yz -= py * pz * ip; zx -= pz * px * ip;
    }
    const mx = a[o + 3], my = a[o + 4], mz = a[o + 5];
    const ml = Math.sqrt(mx * mx + my * my + mz * mz);
    if (ml > 1e-300) {
      const im = 1 / ml;
      xx += mx * mx * im; yy += my * my * im; zz += mz * mz * im;
      xy += mx * my * im; yz += my * mz * im; zx += mz * mx * im;
    }
    const ev = 0.5 * maxEigen(xx, yy, zz, xy, yz, zx, outDir);
    if (!(ev > 0)) return 0;
    const area = this._starArea(n, outDir[0], outDir[1], outDir[2]);
    return area > 0 ? ev / area : 0;
  }

  /** A(d) = 1/6 sum over elements at n of |a_opp . d| (current configuration). */
  _starArea(n, dx, dy, dz) {
    const w = this.w, x = w.x, tet = w.tet;
    let sum = 0;
    for (let c = w.nodeHead[n]; c >= 0; c = w.cornerNext[c]) {
      const t4 = c & ~3, k = c & 3;
      const a = 3 * tet[t4 + ((k + 1) & 3)], b = 3 * tet[t4 + ((k + 2) & 3)], e = 3 * tet[t4 + ((k + 3) & 3)];
      const ux = x[b] - x[a], uy = x[b + 1] - x[a + 1], uz = x[b + 2] - x[a + 2];
      const vx = x[e] - x[a], vy = x[e + 1] - x[a + 1], vz = x[e + 2] - x[a + 2];
      const s = (uy * vz - uz * vy) * dx + (uz * vx - ux * vz) * dy + (ux * vy - uy * vx) * dz;
      sum += Math.abs(s);
    }
    return sum / 12;   // 1/2 for the triangle area, 1/6 from the derivation
  }

  /** Test the nodes next to hot elements that could have failed, and split those that have. */
  pass() {
    const w = this.w;
    const pass = ++this.passId;
    const tet = w.tet, hot = w.hotList, nHot = w.nHot;
    const stamp = this.nodeStamp, slot = this.nodeSlot;
    const dead = this.dead;

    // 1. candidate nodes
    let nc = 0;
    for (let h = 0; h < nHot; h++) {
      // The hot list is from the previous force pass. A component may
      // have frozen since then, taking all its nodes out of the FEM solve.
      const t = hot[h];
      if (!w.tetAlive[t] || !w.tetActive[t]) continue;
      const t4 = t << 2;
      for (let k = 0; k < 4; k++) {
        const n = tet[t4 + k];
        if (stamp[n] === pass) continue;
        stamp[n] = pass;
        if (dead[n] || this.failUntil[n] > pass) continue;
        if (nc === this.cand.length) this._growCand();
        this.cand[nc++] = n;
      }
    }
    this.lastCandidates = nc;
    this.lastTested = 0;
    this.lastSplits = 0;
    this.lastMaxRatio = 0;
    this.stats.passes++;
    this.stats.candidates += nc;
    if (nc === 0) return 0;

    // 2. the elements attached to the candidates, each one once
    const need = this.need, tstamp = this.tetStamp, ring = this.candRing;
    const tetCell = w.tetCell;
    let nNeed = 0;
    for (let i = 0; i < nc; i++) {
      const n = this.cand[i];
      const firstCell = tetCell[w.nodeHead[n] >> 2];
      let deg = 0, multi = 0;
      for (let c = w.nodeHead[n]; c >= 0; c = w.cornerNext[c]) {
        const t = c >> 2;
        if (tstamp[t] !== pass) { tstamp[t] = pass; need[nNeed++] = t; }
        deg++;
        multi |= tetCell[t] ^ firstCell;
      }
      ring[i] = deg;
      // Elements of one cell never part, so a node that has only one cell
      // left cannot split, now or later. The OR above stays zero exactly
      // when every cell matches the first one.
      if (!multi) dead[n] = 1;
    }

    // 3. their stresses; charge what has moved to the nodes
    if (15 * nNeed > this.cache.length) this.cache = new Float64Array(15 * Math.max(nNeed, 2 * (this.cache.length / 15)));
    const cache = this.cache, ref = this.ref, refPass = this.refPass, drift = this.drift, tp = w.tp;
    const skip = this.skip;
    const eta2 = (this.skipEta / HOT_FRACTION) * (this.skipEta / HOT_FRACTION);
    for (let i = 0; i < nNeed; i++) {
      const t = need[i], o = 15 * i;
      this._stress(t, cache, o);
      if (!skip) continue;
      const r = 6 * t;
      const sxx = cache[o + 9], syy = cache[o + 10], szz = cache[o + 11], sxy = cache[o + 12], syz = cache[o + 13], szx = cache[o + 14];
      if (refPass[t] !== 0) {
        const a = sxx - ref[r], b = syy - ref[r + 1], c = szz - ref[r + 2], e = sxy - ref[r + 3], f = syz - ref[r + 4], g = szx - ref[r + 5];
        const d2 = a * a + b * b + c * c + 2 * (e * e + f * f + g * g);
        const th = tp[TP * t + 7];             // HOT_FRACTION x the lowest strength among the element's nodes
        if (d2 <= eta2 * th * th) continue;
        const d = Math.sqrt(d2) * HOT_FRACTION / th;
        const t4 = t << 2;
        drift[tet[t4]] += d; drift[tet[t4 + 1]] += d; drift[tet[t4 + 2]] += d; drift[tet[t4 + 3]] += d;
      }
      refPass[t] = pass;
      ref[r] = sxx; ref[r + 1] = syy; ref[r + 2] = szz; ref[r + 3] = sxy; ref[r + 4] = syz; ref[r + 5] = szx;
    }

    // 4. which candidates need the test. A node last found at ratio r, whose
    //    elements have since moved by `drift` in all (each within skipEta of
    //    its reference then and now), is left alone while
    //    r + skipGain (2 skipEta + drift / elements) < 1.
    const lastEval = this.lastEval, lastRatio = this.lastRatio;
    // Pack the tested slots. On ductile plates most candidates remain
    // below threshold, so only a small prefix of acc needs clearing.
    // Give slots only to tested nodes and clear them in step 6. This saves
    // checking four node stamps for every element in the force loop.
    const test = this.test;
    const gain = this.skipGain, slack = 1 - 2 * gain * this.skipEta, maxAge = this.skipMax, minRing = this.skipMinRing;
    let nTest = 0;
    for (let i = 0; i < nc; i++) {
      const n = this.cand[i];
      if (dead[n]) continue;
      const le = lastEval[n];
      if (skip && le !== 0 && ring[i] >= minRing && pass - le < maxAge && lastRatio[n] + gain * drift[n] / ring[i] < slack) {
        if (lastRatio[n] > this.lastMaxRatio) this.lastMaxRatio = lastRatio[n];
      } else {
        slot[n] = nTest;
        test[nTest++] = n;
      }
    }
    this.lastTested = nTest;
    this.stats.tested += nTest;
    if (nTest === 0) return 0;

    // 5. forces of every element that has a node under test
    this.acc.fill(0, 0, nTest * ACC);
    for (let i = 0; i < nNeed; i++) {
      const t = need[i], t4 = t << 2;
      const n0 = tet[t4], n1 = tet[t4 + 1], n2 = tet[t4 + 2], n3 = tet[t4 + 3];
      const s0 = slot[n0], s1 = slot[n1], s2 = slot[n2], s3 = slot[n3];
      // Only four negative slots leave the sign bit set.
      if ((s0 & s1 & s2 & s3) >= 0) this._forces(t, cache, 15 * i, s0, s1, s2, s3);
    }

    // 6. evaluate the separation tensor at each of them
    let ns = 0;
    const dir = this._dir;
    for (let i = 0; i < nTest; i++) {
      const n = test[i];
      slot[n] = -1;
      const sigma = this._evaluate(n, i, dir);
      const ratio = sigma / (w.nodeTip[n] ? w.nodeTough[n] * w.bodyTipFactor[w.nodeBody[n]] : w.nodeTough[n]);
      lastEval[n] = pass; lastRatio[n] = ratio; drift[n] = 0;
      if (ratio > this.lastMaxRatio) this.lastMaxRatio = ratio;
      if (ratio > 1) {
        if (ns === this.selNode.length) this._growSel();
        this.selNode[ns] = n; this.selRatio[ns] = ratio;
        this.selDir[3 * ns] = dir[0]; this.selDir[3 * ns + 1] = dir[1]; this.selDir[3 * ns + 2] = dir[2];
        ns++;
      }
    }
    this.stats.failed += ns;
    if (ns === 0) return 0;

    // 7. fail the most overloaded nodes first. A node whose neighbourhood was
    //    just changed is left for the next pass, when stresses have been
    //    recomputed around the new crack.
    const order = this.selOrder;
    order.length = ns;
    for (let i = 0; i < ns; i++) order[i] = i;
    const ratios = this.selRatio;
    order.sort((a, b) => ratios[b] - ratios[a]);
    let splits = 0;
    for (let oi = 0; oi < ns && splits < this.maxSplitsPerPass; oi++) {
      const s = order[oi];
      const n = this.selNode[s];
      if (this.blockStamp[n] === pass) continue;
      const made = this.splitNode(n, this.selDir[3 * s], this.selDir[3 * s + 1], this.selDir[3 * s + 2], pass);
      if (made > 0) {
        splits++;
        if (this.events.length < this.maxEvents) {
          this.events.push(w.x[3 * n], w.x[3 * n + 1], w.x[3 * n + 2], this.selRatio[s], w.nodeBody[n]);
        }
      } else {
        this.failUntil[n] = pass + this.retryDelay;
      }
    }
    this.lastSplits = splits;
    return splits;
  }

  _growCand() {
    const c = new Int32Array(this.cand.length * 2); c.set(this.cand); this.cand = c;
    this.acc = new Float64Array(this.cand.length * ACC);
    this.candRing = new Int32Array(this.cand.length);
    this.test = new Int32Array(this.cand.length);
  }

  _growSel() {
    const n = this.selNode.length * 2;
    const a = new Int32Array(n); a.set(this.selNode); this.selNode = a;
    const r = new Float64Array(n); r.set(this.selRatio); this.selRatio = r;
    const d = new Float64Array(3 * n); d.set(this.selDir); this.selDir = d;
  }

  /** Gather the corners (tet*4 + local index) of all elements at node n. */
  _gatherRing(n) {
    const w = this.w;
    let cnt = 0;
    for (let c = w.nodeHead[n]; c >= 0; c = w.cornerNext[c]) {
      if (cnt === this.ringCap) {
        const old = this.ringCorner;
        this.ringCap *= 2;
        this._allocRing();
        this.ringCorner.set(old);
      }
      this.ringCorner[cnt++] = c;
    }
    return cnt;
  }

  /**
   * Split node n by the plane through it with (world-space) normal d.
   * Returns the number of nodes created (0 if the plane separates nothing).
   */
  splitNode(n, dx, dy, dz, pass = 0) {
    const w = this.w, x = w.x, tet = w.tet;
    const cnt = this._gatherRing(n);
    if (cnt < 2) return 0;
    if (!this._chooseSides(n, cnt, dx, dy, dz)) return 0;

    // Everything that touched n is off limits for the rest of this pass,
    // and what was known about those nodes no longer holds.
    {
      const block = this.blockStamp, le = this.lastEval;
      for (let i = 0; i < cnt; i++) {
        const t4 = this.ringCorner[i] & ~3;
        const a = tet[t4], b = tet[t4 + 1], c = tet[t4 + 2], e = tet[t4 + 3];
        le[a] = 0; le[b] = 0; le[c] = 0; le[e] = 0;
        if (pass > 0) { block[a] = pass; block[b] = pass; block[c] = pass; block[e] = pass; }
      }
    }

    this.nPinch = 0;
    this.pinchId = (this.pinchId | 0) + 1;
    this.nNew = 0;
    const made = this._partition(n, cnt, true);
    if (made === 0) return 0;
    // n and its copies now lie on the crack surface, not on its front.
    const splits = Math.min(255, w.nodeSplits[n] + 1);
    w.nodeSplits[n] = splits; w.nodeTip[n] = 0;
    for (let i = 0; i < this.nNew; i++) { w.nodeSplits[this.newNodes[i]] = splits; w.nodeTip[this.newNodes[i]] = 0; }
    // The untouched nodes on the rim of the opened faces are the new crack
    // front: a crack concentrates stress at its tip far more than a mesh of
    // constant-strain elements can resolve, so they fail at a reduced load.
    for (let i = 0; i < this.nPinch; i++) {
      const a = this.pinch[i];
      this.lastEval[a] = 0;
      if (w.nodeSplits[a] !== 0 || w.nodeTip[a]) continue;
      w.nodeTip[a] = 1;
      // elements at the tip must be screened against the reduced toughness
      const hot = HOT_FRACTION * w.nodeTough[a] * w.bodyTipFactor[w.nodeBody[a]];
      for (let c = w.nodeHead[a]; c >= 0; c = w.cornerNext[c]) {
        const o = TP * (c >> 2) + 7;
        if (w.tp[o] > hot) w.tp[o] = hot;
      }
    }

    // Nodes on the rim of the new crack may now join two groups of elements
    // that share no face: a zero-thickness hinge. Separate those too.
    let extra = 0;
    for (let i = 0; i < this.nPinch; i++) {
      const a = this.pinch[i];
      const c2 = this._gatherRing(a);
      if (c2 < 2) continue;
      const first = this.nNew;
      const r = this._partition(a, c2, false);
      if (r === 0) continue;
      extra += r;
      // the crack has passed right through a: it is surface now, not front
      const sp = Math.min(255, w.nodeSplits[a] + 1);
      w.nodeSplits[a] = sp; w.nodeTip[a] = 0;
      for (let j = first; j < this.nNew; j++) { w.nodeSplits[this.newNodes[j]] = sp; w.nodeTip[this.newNodes[j]] = 0; }
    }
    w.stats.splits++;
    w.stats.newNodes += made + extra;
    w.topologyVersion++;
    return made + extra;
  }

  /**
   * Decide which side of the crack each element around n goes to.
   *
   * A plain "which side of the plane is the centroid on" test ignores cracks
   * that already reach n, and so leaves a stub of new crack behind the tip
   * each time a crack advances. Instead the ring is cut by a small graph cut
   * over its fracture cells:
   *
   *   E = sum over newly opened faces  A_f (cutFloor + sin^2(angle to plane))
   *     + sum over cells on the far side of the plane  A_c |c_hat . d|
   *
   * Faces that are already open cost nothing, so an advancing crack extends
   * the existing surface, and a through-thickness crack finishes the wall it
   * started. Peeling off a sliver costs more than leaving it, so the cut also
   * refuses to shed single cells. Returns false if nothing should separate.
   */
  _chooseSides(n, cnt, dx, dy, dz) {
    const w = this.w, x = w.x, tet = w.tet, tetNbr = w.tetNbr;
    const corner = this.ringCorner, ringCell = this.ringCell;
    const cellStart = w.cellStart, cellSize = w.cellSize, tetCell = w.tetCell;
    const px = x[3 * n], py = x[3 * n + 1], pz = x[3 * n + 2];
    const local = this.tetLocal, lstamp = this.tetLocalStamp;
    const stampId = ++this.localStamp;
    const cl = this.cellLocal, cls = this.cellLocalStamp;

    // local cell numbering
    let m = 0;
    for (let i = 0; i < cnt; i++) {
      const t = corner[i] >> 2;
      local[t] = i; lstamp[t] = stampId;
      const c = tetCell[t];
      if (cls[c] !== stampId) {
        cls[c] = stampId; cl[c] = m;
        if (m < MAXC) this.cutCellId[m] = c;
        m++;
      }
      ringCell[i] = cl[c];
    }
    if (m < 2) return false;

    if (m > MAXC) {
      // Too many cells for the cut: fall back to the plain plane test.
      let pos = 0;
      for (let i = 0; i < cnt; i++) {
        const side = this._cellSide(tetCell[corner[i] >> 2], px, py, pz, dx, dy, dz) >= 0 ? 1 : 0;
        this.ringSide[i] = side; pos += side;
      }
      return pos > 0 && pos < cnt;
    }

    const N = m + 2, S = m, T = m + 1;
    const cap = this.cutCap;
    cap.fill(0, 0, N * N);

    // unary terms: preference of each cell for its side of the plane
    let scale = 0;
    for (let j = 0; j < m; j++) {
      const c = this.cutCellId[j];
      const first = cellStart[c], k = cellSize[c];
      let cx = 0, cy = 0, cz = 0;
      for (let q = 0; q < k; q++) {
        const t4 = (first + q) << 2;
        const a = 3 * tet[t4], b = 3 * tet[t4 + 1], e = 3 * tet[t4 + 2], g = 3 * tet[t4 + 3];
        cx += x[a] + x[b] + x[e] + x[g];
        cy += x[a + 1] + x[b + 1] + x[e + 1] + x[g + 1];
        cz += x[a + 2] + x[b + 2] + x[e + 2] + x[g + 2];
      }
      const inv = 1 / (4 * k);
      cx = cx * inv - px; cy = cy * inv - py; cz = cz * inv - pz;
      const len = Math.sqrt(cx * cx + cy * cy + cz * cz);
      const sgn = len > 0 ? (cx * dx + cy * dy + cz * dz) / len : 0;
      // The cell's reference volume is invariant even after splits.
      let area = this.cellArea[c];
      if (!area) {
        let vol = 0;
        for (let q = 0; q < k; q++) vol += w.tp[TP * (first + q) + 6];
        this.cellArea[c] = area = Math.cbrt(vol * vol);
      }
      const u = this.sideWeight * area * sgn;
      if (u > 0) cap[S * N + j] = u; else cap[j * N + T] = -u;
      scale += area;
    }

    // pairwise terms: cost of opening each intact face between two cells
    const floor = this.cutFloor;
    for (let i = 0; i < cnt; i++) {
      const c = corner[i], t4 = c & ~3, k = c & 3, t = c >> 2;
      for (let f = 0; f < 4; f++) {
        if (f === k) continue;
        const u = tetNbr[t4 + f];
        if (u < t || lstamp[u] !== stampId) continue;       // each face once (u > t), ring only
        const ci = ringCell[i], cj = ringCell[local[u]];
        if (ci === cj) continue;
        const a = 3 * tet[t4 + ((f + 1) & 3)], b = 3 * tet[t4 + ((f + 2) & 3)], e = 3 * tet[t4 + ((f + 3) & 3)];
        const ux = x[b] - x[a], uy = x[b + 1] - x[a + 1], uz = x[b + 2] - x[a + 2];
        const vx = x[e] - x[a], vy = x[e + 1] - x[a + 1], vz = x[e + 2] - x[a + 2];
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const a2 = Math.sqrt(nx * nx + ny * ny + nz * nz);        // twice the area
        if (a2 < 1e-300) continue;
        const cs = (nx * dx + ny * dy + nz * dz) / a2;
        const cost = 0.5 * a2 * (floor + 1 - cs * cs);
        cap[ci * N + cj] += cost; cap[cj * N + ci] += cost;
      }
    }

    // max flow S -> T (Edmonds-Karp on the dense matrix; N is at most 66)
    const par = this.cutParent, queue = this.cutQueue;
    const tiny = 1e-12 * scale;
    for (let guard = 0; guard < 4096; guard++) {
      for (let j = 0; j < N; j++) par[j] = -1;
      par[S] = S;
      let qh = 0, qt = 0;
      queue[qt++] = S;
      while (qh < qt && par[T] < 0) {
        const a = queue[qh++], row = a * N;
        for (let b = 0; b < N; b++) {
          if (par[b] < 0 && cap[row + b] > tiny) { par[b] = a; queue[qt++] = b; }
        }
      }
      if (par[T] < 0) break;
      let bottleneck = Infinity;
      for (let b = T; b !== S; b = par[b]) { const c = cap[par[b] * N + b]; if (c < bottleneck) bottleneck = c; }
      for (let b = T; b !== S; b = par[b]) { cap[par[b] * N + b] -= bottleneck; cap[b * N + par[b]] += bottleneck; }
    }
    // cells still reachable from S are on the positive side (par[] holds the last BFS)
    let pos = 0;
    for (let i = 0; i < cnt; i++) {
      const side = par[ringCell[i]] >= 0 ? 1 : 0;
      this.ringSide[i] = side; pos += side;
    }
    return pos > 0 && pos < cnt;
  }

  /** Signed distance sum of a cell's centroid from the plane (p, d). */
  _cellSide(cell, px, py, pz, dx, dy, dz) {
    const w = this.w, x = w.x, tet = w.tet;
    const first = w.cellStart[cell], m = w.cellSize[cell];
    let s = 0;
    for (let q = 0; q < m; q++) {
      const t4 = (first + q) << 2;
      const a = 3 * tet[t4], b = 3 * tet[t4 + 1], c = 3 * tet[t4 + 2], e = 3 * tet[t4 + 3];
      s += (0.25 * (x[a] + x[b] + x[c] + x[e]) - px) * dx
         + (0.25 * (x[a + 1] + x[b + 1] + x[c + 1] + x[e + 1]) - py) * dy
         + (0.25 * (x[a + 2] + x[b + 2] + x[c + 2] + x[e + 2]) - pz) * dz;
    }
    return s;
  }

  /**
   * Partition the ring of node n (already gathered) into groups that are
   * connected through faces containing n, optionally forbidding connections
   * across the split plane. The largest group keeps n, every other group gets
   * a new node, and the faces between different groups become crack surface.
   */
  _partition(n, cnt, useSide) {
    const w = this.w, tet = w.tet, tetNbr = w.tetNbr;
    const corner = this.ringCorner, side = this.ringSide, parent = this.ringParent;
    const local = this.tetLocal, lstamp = this.tetLocalStamp;
    const stampId = ++this.localStamp;
    for (let i = 0; i < cnt; i++) {
      const t = corner[i] >> 2;
      local[t] = i; lstamp[t] = stampId; parent[i] = i;
    }
    const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
    for (let i = 0; i < cnt; i++) {
      const c = corner[i], t4 = c & ~3, k = c & 3;
      for (let f = 0; f < 4; f++) {
        if (f === k) continue;
        const u = tetNbr[t4 + f];
        if (u < 0 || lstamp[u] !== stampId) continue;
        const j = local[u];
        if (useSide && side[i] !== side[j]) continue;
        const ri = find(i), rj = find(j);
        if (ri !== rj) parent[ri] = rj;
      }
    }
    // group volumes
    const vol = this.ringVol;
    for (let i = 0; i < cnt; i++) vol[i] = 0;
    let groups = 0;
    for (let i = 0; i < cnt; i++) {
      const r = find(i);
      if (r === i) groups++;
      vol[r] += w.tp[TP * (corner[i] >> 2) + 6];
    }
    if (groups < 2) return 0;
    let keep = -1, best = -1;
    for (let i = 0; i < cnt; i++) if (parent[i] === i && vol[i] > best) { best = vol[i]; keep = i; }

    if (w.nNodes + groups - 1 > w.maxNodes) throw new Error('Fracture exceeded the mesh node capacity');

    // new node per group
    const ringNode = this.ringNode;
    for (let i = 0; i < cnt; i++) {
      if (parent[i] !== i) continue;
      ringNode[i] = i === keep ? n : this._cloneNode(n);
    }

    // open the faces between groups and remember their rim nodes
    for (let i = 0; i < cnt; i++) {
      const c = corner[i], t4 = c & ~3, k = c & 3;
      const ri = find(i);
      for (let f = 0; f < 4; f++) {
        if (f === k) continue;
        const u = tetNbr[t4 + f];
        if (u < 0 || lstamp[u] !== stampId) continue;
        if (find(local[u]) === ri) continue;
        tetNbr[t4 + f] = -1;
        w.faceCrack[t4 + f] = 1;
        for (let q = 0; q < 4; q++) {
          if (q === f || q === k) continue;
          const a = tet[t4 + q];
          if (this.pinchStamp[a] !== this.pinchId) {
            this.pinchStamp[a] = this.pinchId;
            if (this.nPinch === this.pinch.length) { const p = new Int32Array(this.pinch.length * 2); p.set(this.pinch); this.pinch = p; }
            this.pinch[this.nPinch++] = a;
          }
        }
      }
    }

    // re-point corners and rebuild the corner lists
    w.nodeHead[n] = -1;
    for (let i = cnt - 1; i >= 0; i--) {
      const c = corner[i];
      const m = ringNode[find(i)];
      tet[c] = m;
      w.cornerNext[c] = w.nodeHead[m];
      w.nodeHead[m] = c;
    }
    for (let i = 0; i < cnt; i++) if (parent[i] === i) { w._updateNodeMass(ringNode[i]); this.lastEval[ringNode[i]] = 0; }
    return groups - 1;
  }

  _cloneNode(n) {
    const w = this.w;
    const m = w.nNodes++;
    const a = 3 * n, b = 3 * m;
    w.x[b] = w.x[a]; w.x[b + 1] = w.x[a + 1]; w.x[b + 2] = w.x[a + 2];
    w.v[b] = w.v[a]; w.v[b + 1] = w.v[a + 1]; w.v[b + 2] = w.v[a + 2];
    w.X[b] = w.X[a]; w.X[b + 1] = w.X[a + 1]; w.X[b + 2] = w.X[a + 2];
    w.f[b] = 0; w.f[b + 1] = 0; w.f[b + 2] = 0;
    w.clamped[m] = w.clamped[n];
    w.nodeGrav[m] = w.nodeGrav[n];
    w.nodeTough[m] = w.nodeTough[n];
    w.nodeBody[m] = w.nodeBody[n];
    w.nodeOrigin[m] = w.nodeOrigin[n];
    w.nodeTip[m] = w.nodeTip[n];
    w.nodeSplits[m] = w.nodeSplits[n];
    w.nodeHead[m] = -1;
    if (this.nNew < this.newNodes.length) this.newNodes[this.nNew++] = m;
    w.nodeActive[m] = w.nodeActive[n];
    if (w.nodeActive[m]) w.activeNodes[w.nActiveNodes++] = m;
    if (w.fragments) w.fragments.onNodeCloned(n, m);
    return m;
  }
}
