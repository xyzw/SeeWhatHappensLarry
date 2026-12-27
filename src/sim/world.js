// The simulation state and the explicit finite-element time step.
//
// Continuum model (O'Brien & Hodgins 1999, eqs. 1-27; O'Brien et al. 2002,
// eqs. 1-5), on linear tetrahedra with lumped masses:
//
//   F      = Ds Dm^-1                      deformation gradient
//   E      = (F^T F - I) / 2               Green strain          (*)
//   E_e    = E - E_p                       elastic strain
//   S      = lambda tr(E_e) I + 2 mu E_e   elastic stress
//          - 2 mu alpha H                  optional shear relaxation
//          + phi tr(dE/dt) I + 2 psi dE/dt viscous stress
//   f_a    = -vol F S grad N_a             nodal forces
//
// H is the dashpot strain in a Maxwell branch carrying fraction alpha of
// the instantaneous shear modulus. The bulk modulus is unchanged.
//
// (*) The papers write eps = F^T F - I and carry the missing 1/2 in the force
//     (their -vol/2). The forces are identical; only gamma1 and gamma2 pick up
//     a factor of two, which is applied when a material is loaded.
//
// Everything is stored in flat typed arrays. Symmetric tensors are stored as
// (xx, yy, zz, xy, yz, zx).

import { symEigenvalues } from './eig3.js';
import { lame } from './materials.js';
import { hash01 } from './rng.js';

// Per-tet parameter record (stride TP).
export const TP = 9;
export const TP_LAM = 0, TP_MU = 1, TP_PHI = 2, TP_PSI = 3, TP_YIELD = 4, TP_LIMIT = 5, TP_VOL = 6, TP_HOT = 7, TP_GATE = 8;

// The time step follows the deformation (see World._stableDt). Stretching an
// element raises its highest frequency: by the stretch itself, because the
// forces act along the deformed edges, and by the tension it carries. Elastic
// strains too small to change that frequency by more than a percent are not
// looked at; STRAIN_GATE is the allowance made for them.
const STRAIN_GATE = 0.02;
// Spacing of the fracture tests, in units of the reference element's own
// stability limit (see `fractureTau` in finalize()).
const FRACTURE_CADENCE = 2.4;

// Screening for the fracture test. Evaluating the separation tensor is far
// more expensive than a force evaluation, so it is only done at nodes that
// touch a "hot" element: one whose largest principal stress could exceed
// HOT_FRACTION of the lowest toughness of its nodes. (The nodal separation
// stress behaves like an area-weighted mean of the element tensile stresses
// around the node, so it does not reach the toughness unless some element
// comes close to it.) Purely
// compressive states can also separate a node, but only weakly, and are
// screened at HOT_COMPRESSIVE times that level.
export const HOT_FRACTION = 0.7;
const HOT_COMPRESSIVE = 3;

export class World {
  constructor(opts = {}) {
    this.gravity = opts.gravity ?? 9.81;
    this.groundY = opts.groundY ?? 0;
    this.groundFriction = opts.groundFriction ?? 0.5;
    this.groundRestitution = opts.groundRestitution ?? 0.15;
    this.safety = opts.safety ?? 0.9;
    this.filteredDamping = opts.filteredDamping ?? true;
    this.massScaleBudget = opts.massScaleBudget ?? 0.02;
    // [s] between fracture tests; 0 = from the mesh and the material (see finalize)
    this.fractureTime = opts.fractureTime ?? 0;
    this.fractureEnabled = opts.fractureEnabled ?? true;

    this._pending = [];
    this.bodies = [];
    this.balls = [];
    this.time = 0;
    this.stepCount = 0;
    this.dt = 0;
    this.fracture = null;   // set by Fracture
    this.fragments = null;  // set by Fragments
    this.topologyVersion = 0;
    this.strainMax = 0;     // largest scaled stiffness increase in the last force pass
    this.dtLast = 0;        // length of the step just taken
    this.lastFemStep = 0;
    this._fractureWait = 0;
    this._nextFractureTime = 0;
    this.stats = { splits: 0, newNodes: 0, eroded: 0 };
  }

  /**
   * @param {object} o
   * @param {{X:Float64Array, tets:Int32Array}} o.mesh
   * @param {object} o.material  see materials.js
   * @param {number[]} [o.offset]
   * @param {(x:number,y:number,z:number,index:number)=>boolean} [o.clamp] nodes held fixed
   */
  addBody(o) {
    if (this.dt) throw new Error('addBody after finalize');
    this._pending.push({ offset: [0, 0, 0], clamp: null, name: `body${this._pending.length}`, ...o });
    return this._pending.length - 1;
  }

  addBall({ radius, mass, pos, vel = [0, 0, 0], restitution = 0.1, friction = 0.25 }) {
    const b = {
      radius, mass, invMass: 1 / mass, restitution, friction,
      pos: Float64Array.from(pos), vel: Float64Array.from(vel),
      // rolling orientation is tracked for rendering only
      spin: new Float64Array(3),
      live: true,
      hits: 0,
      held: false,          // resting on a rigid piece (kept up to date by Fragments)
      push: 0,              // normal impulse exchanged with deformable nodes since Fragments last looked [N s]
      force: 0,             // ... and the contact force that amounts to, smoothed [N]
    };
    this.balls.push(b);
    return b;
  }

  finalize({impulseOnly=false}={}) {
    let N0 = 0, T = 0, maxNodes = 0;
    for (const {mesh} of this._pending) {
      N0 += mesh.X.length / 3;
      T += mesh.tets.length / 4;
      maxNodes += mesh.cells && mesh.maxSplitNodes ? mesh.maxSplitNodes : mesh.tets.length;
    }
    this.maxNodes = maxNodes;
    this.nNodes = N0;
    this.nTets = T;
    this.nNodes0 = N0;

    // --- node arrays ---
    this.x = new Float64Array(3 * maxNodes);
    this.v = new Float64Array(3 * maxNodes);
    this.f = new Float64Array(3 * maxNodes);
    this.X = new Float64Array(3 * maxNodes);
    this.mass = new Float64Array(maxNodes);
    this.invMass = new Float64Array(maxNodes);
    this.clamped = new Uint8Array(maxNodes);
    this.nodeGrav = new Float64Array(maxNodes);     // 1 if gravity acts on the node
    this.nodeTough = new Float64Array(maxNodes);    // toughness tau [Pa]
    this.nodeBody = new Int16Array(maxNodes);
    this.nodeHead = new Int32Array(maxNodes).fill(-1);
    this.nodeActive = new Uint8Array(maxNodes);
    this.nodeOrigin = new Int32Array(maxNodes);     // original node this one was split from
    this.nodeTip = new Uint8Array(maxNodes);        // 1 if the node sits on a crack front
    this.nodeSplits = new Uint8Array(maxNodes);     // how often this node's lineage has been split

    // --- tet arrays ---
    this.tet = new Int32Array(4 * T);
    this.Bm = new Float64Array(9 * T);
    this.tp = new Float64Array(TP * T);
    this.ep = new Float64Array(6 * T);              // plastic strain E_p
    this.maxwell = null;                           // optional relaxation history per body
    this.sNorm2 = new Float64Array(T);              // |S_elastic|_F^2 from the last force pass
    this.rateMemory = new Float64Array(6 * T);
    this.rateStep = new Int32Array(T).fill(-1);
    this.cellRatio = new Float64Array(T);
    this.tetMassQ = new Float64Array(T);            // (scaled) mass contributed to each of its nodes
    this.tetBody = new Int16Array(T);
    this.tetCell = new Int32Array(T);               // fracture cell (tets of a cell never separate)
    this.cellStart = new Int32Array(T);             // first tet of each cell (cells are contiguous)
    this.cellSize = new Int32Array(T);
    this.nCells = 0;
    this.tetNbr = new Int32Array(4 * T).fill(-1);   // neighbour across the face opposite corner k
    this.faceCrack = new Uint8Array(4 * T);         // 1 if that face was opened by fracture
    this.cornerNext = new Int32Array(4 * T).fill(-1);
    this.tetActive = new Uint8Array(T);
    this.tetAlive = new Uint8Array(T).fill(1);

    this.activeTets = new Int32Array(T);
    this.nActiveTets = 0;
    this.activeNodes = new Int32Array(maxNodes);
    this.nActiveNodes = 0;
    this.hotList = new Int32Array(T);
    this.nHot = 0;
    this.collectHot = false;

    let nOff = 0, tOff = 0;
    let dtMin = Infinity, tauMin = Infinity;
    this.bodyTipFactor = new Float64Array(this._pending.length);
    this.bodies = [];
    const scratch = { local: new Int32Array(N0).fill(-1), cap: 0 };
    for (let bi = 0; bi < this._pending.length; bi++) {
      const pb = this._pending[bi];
      const mat = pb.material;
      const { lambda, mu } = lame(mat.young, mat.poisson);
      const X = pb.mesh.X, tets = pb.mesh.tets;
      const n = X.length / 3, nt = tets.length / 4;
      const tough = mat.toughness;
      const tvar = mat.toughnessVar ?? 0;
      for (let i = 0; i < n; i++) {
        const gi = nOff + i;
        const px = X[3 * i] + pb.offset[0], py = X[3 * i + 1] + pb.offset[1], pz = X[3 * i + 2] + pb.offset[2];
        this.X[3 * gi] = this.x[3 * gi] = px;
        this.X[3 * gi + 1] = this.x[3 * gi + 1] = py;
        this.X[3 * gi + 2] = this.x[3 * gi + 2] = pz;
        this.clamped[gi] = pb.clamp && pb.clamp(X[3 * i], X[3 * i + 1], X[3 * i + 2], i) ? 1 : 0;
        this.nodeBody[gi] = bi;
        this.nodeOrigin[gi] = gi;
        this.nodeTough[gi] = tough * (1 + tvar * (2 * hash01(gi, 977 + bi) - 1));
      }
      // elements
      const tipFactor = mat.tipFactor ?? 1;
      this.bodyTipFactor[bi] = tipFactor;
      // stress above which an element's stretch is looked at, see STRAIN_GATE
      const gate = STRAIN_GATE / (1 / mu + 1 / (lambda + 2 * mu));
      let prevCell = -1;
      const cell0 = this.nCells;
      // An engine may reuse its immutable rest mesh across resets. The
      // spectra depend on the mesh and elastic constants, never damage,
      // plastic history, damping, mass budget or the time step.
      const prev = pb.spectrumCache?.last;
      const reuse = prev && prev.mesh === pb.mesh && prev.lambda === lambda && prev.mu === mu && prev.rho === mat.density;
      const omega2 = reuse ? prev.omega2 : new Float64Array(nt);
      for (let t = 0; t < nt; t++) {
        const gt = tOff + t;
        for (let k = 0; k < 4; k++) this.tet[4 * gt + k] = tets[4 * t + k] + nOff;
        const vol = this._initTetShape(gt);
        if (!(vol > 0)) throw new Error(`body ${bi}: tet ${t} has non-positive volume ${vol}`);
        const o = TP * gt;
        this.tp[o + TP_LAM] = lambda;
        this.tp[o + TP_MU] = mu;
        this.tp[o + TP_YIELD] = 0.5 * (mat.gamma1 ?? 0);
        this.tp[o + TP_LIMIT] = 0.5 * (mat.gamma2 ?? 0);
        this.tp[o + TP_VOL] = vol;
        this.tp[o + TP_HOT] = HOT_FRACTION * Math.min(
          this.nodeTough[this.tet[4 * gt]], this.nodeTough[this.tet[4 * gt + 1]],
          this.nodeTough[this.tet[4 * gt + 2]], this.nodeTough[this.tet[4 * gt + 3]]);
        this.tp[o + TP_GATE] = gate * gate;
        this.tetBody[gt] = bi;
        // fracture cells (contiguous runs of tets); default: every tet its own cell
        const localCell = pb.mesh.cells ? pb.mesh.cells[t] : t;
        if (t === 0 || localCell !== prevCell) {
          this.cellStart[this.nCells] = gt; this.cellSize[this.nCells] = 0; this.nCells++;
          prevCell = localCell;
        }
        this.tetCell[gt] = this.nCells - 1;
        this.cellSize[this.nCells - 1]++;
        if (!impulseOnly && !reuse) omega2[t] = elementOmega2(this.Bm, 9 * gt, lambda, mu, mat.density);
      }

      // The impact graph uses true prism masses. No explicit FEM steps
      // means no vibration spectrum, mass scaling, or CFL bound to build.
      if (impulseOnly) {
        let mass=0;
        for(let t=tOff;t<tOff+nt;t++) {
          const m=mat.density*this.tp[t*TP+TP_VOL];
          this.tetMassQ[t]=.25*m;
          mass+=m;
        }
        this.bodies.push({index:bi,material:mat,lambda,mu,mass,addedMass:0});
        nOff+=n; tOff+=nt;
        dtMin=tauMin=0;
        continue;
      }

      // Young's modulus is instantaneous. The same high-frequency spectrum
      // bounds the standard linear solid, including the unrelaxed branch.
      if (mat.relaxation > 0 && mat.relaxTime > 0 &&
          Number.isFinite(mat.relaxation) && Number.isFinite(mat.relaxTime)) {
        if (!this.maxwell) this.maxwell = [];
        this.maxwell[bi] = new MaxwellBranch(tOff, nt, Math.min(.95, mat.relaxation), mat.relaxTime);
      }

      // Reference frequency for the damping: that of the stiffest elements,
      // leaving aside the worst tenth of them (or as many as could be
      // slowed down within the available mass budget).
      let total = 0;
      for (let t = 0; t < nt; t++) total += this.tp[TP * (tOff + t) + TP_VOL];
      const budget = this.massScaleBudget * total * (pb.mesh.massBudgetFraction ?? 1);
      let refOmega2 = 0;
      {
        const byOmega = new Int32Array(nt);
        for (let t = 0; t < nt; t++) byOmega[t] = t;
        byOmega.sort((a, b) => omega2[b] - omega2[a]);
        refOmega2 = omega2[byOmega[0]];
        let sumVw = 0, sumV = 0;
        for (let c = 1; c < Math.min(nt, Math.ceil(nt * 0.1)); c++) {
          const t = byOmega[c - 1], vol = this.tp[TP * (tOff + t) + TP_VOL];
          sumVw += vol * omega2[t]; sumV += vol;
          const cand = omega2[byOmega[c]];
          if (sumVw / cand - sumV > budget) break;
          refOmega2 = cand;
        }
      }

      // The time step is set by the highest frequency a fracture cell can
      // have on its own. Cells never split, so every fragment is assembled
      // from whole cells, and by the element eigenvalue theorem (applied to
      // cells instead of elements) no fragment can vibrate faster than its
      // stiffest cell. This is tighter than the same bound taken element by
      // element, and it holds whatever the cracks do.
      const nc = this.nCells - cell0;
      const cellOm2 = reuse ? prev.cellOm2 : new Float64Array(nc), cellVol = new Float64Array(nc);
      for (let c = 0; c < nc; c++) {
        const first = this.cellStart[cell0 + c], size = this.cellSize[cell0 + c];
        for (let q = 0; q < size; q++) cellVol[c] += this.tp[TP * (first + q) + TP_VOL];
        if (!reuse) cellOm2[c] = cellOmega2(this, first, size, lambda, mu, mat.density, scratch);
      }
      if (pb.spectrumCache && !reuse) {
        pb.spectrumCache.last = {mesh:pb.mesh, lambda, mu, rho:mat.density, omega2, cellOm2};
      }
      // Selective mass scaling: the few stiffest cells would otherwise
      // dictate the time step for the whole mesh. Raise their mass (by at
      // most `massScaleBudget` of the uniform plate or fine patch mass).
      const byCell = new Int32Array(nc);
      for (let c = 0; c < nc; c++) byCell[c] = c;
      byCell.sort((a, b) => cellOm2[b] - cellOm2[a]);
      let target = cellOm2[byCell[0]];
      {
        let sumVw = 0, sumV = 0;
        for (let c = 1; c < Math.min(nc, Math.ceil(nc * 0.5)); c++) {
          const j = byCell[c - 1];
          sumVw += cellVol[j] * cellOm2[j]; sumV += cellVol[j];
          const cand = cellOm2[byCell[c]];
          if (sumVw / cand - sumV > budget) break;
          target = cand;
        }
      }
      let addedMass = 0, bodyMass = 0;
      for (let t = 0; t < nt; t++) {
        const gt = tOff + t;
        const vol = this.tp[TP * gt + TP_VOL];
        const w2 = cellOm2[this.tetCell[gt] - cell0];
        const scale = w2 > target ? w2 / target : 1;
        this.cellRatio[gt] = Math.min(1, w2 / target);
        this.tetMassQ[gt] = 0.25 * mat.density * vol * scale;
        addedMass += mat.density * vol * (scale - 1);
        bodyMass += mat.density * vol;
      }
      const omegaMax = Math.sqrt(target);
      const omegaRef = Math.sqrt(refOmega2);

      // Stiffness-proportional damping: phi = lambda td, psi = mu td with td
      // chosen so a mode at the reference frequency has damping ratio xi.
      const xi = mat.damping ?? 0;
      const td = (2 * xi) / omegaRef;
      for (let t = 0; t < nt; t++) {
        const o = TP * (tOff + t);
        this.tp[o + TP_PHI] = lambda * td * (mat.bulkDamping ?? 1);
        this.tp[o + TP_PSI] = mu * td;
      }

      const body = {
        index: bi, name: pb.name, material: mat, lambda, mu,
        nodeStart: nOff, nodeCount: n, tetStart: tOff, tetCount: nt,
        omegaMax, omegaRef, dampTime: td, dt: 0, mass: bodyMass, addedMass,
        stretch0: 1 + STRAIN_GATE,
        dampScale: Math.max(1, mat.bulkDamping ?? 1),
        wavespeed: Math.sqrt((lambda + 2 * mu) / mat.density),
        gravityWhenAnchored: pb.gravityWhenAnchored ?? true,
        offset: pb.offset.slice(),
      };
      body.dt = this._bodyDt(body, 0);
      if (body.dt < dtMin) dtMin = body.dt;
      // Time between fracture tests. A crack advances by one node per test,
      // so this interval is a physical parameter (it caps the crack speed at
      // about one node spacing per interval, and the faster cracks may run
      // the fewer of them form), not a numerical one. It is tied to the
      // mesh and the material alone, never to the time step: FRACTURE_CADENCE
      // steps of the reference element at its own stability limit.
      body.fractureTau = FRACTURE_CADENCE * (2 / omegaRef) * (Math.sqrt(1 + xi * xi) - xi) / Math.sqrt(1 + (mat.gamma2 ?? 0));
      if (body.fractureTau < tauMin) tauMin = body.fractureTau;
      this.bodies.push(body);
      nOff += n; tOff += nt;
    }
    this._pending = null;
    this.dtFem = dtMin;
    this.dt = dtMin;
    this.fractureTau = this.fractureTime > 0 ? this.fractureTime : tauMin;

    this._buildTopology();
    for (let n = 0; n < this.nNodes; n++) this._updateNodeMass(n);
    this.activateAll();
    return this;
  }

  /** Dm^-1 and rest volume of a tet from the rest positions X. */
  _initTetShape(t) {
    const X = this.X, tet = this.tet;
    const a = 3 * tet[4 * t], b = 3 * tet[4 * t + 1], c = 3 * tet[4 * t + 2], d = 3 * tet[4 * t + 3];
    // Dm columns
    const m00 = X[b] - X[a], m10 = X[b + 1] - X[a + 1], m20 = X[b + 2] - X[a + 2];
    const m01 = X[c] - X[a], m11 = X[c + 1] - X[a + 1], m21 = X[c + 2] - X[a + 2];
    const m02 = X[d] - X[a], m12 = X[d + 1] - X[a + 1], m22 = X[d + 2] - X[a + 2];
    const c00 = m11 * m22 - m12 * m21, c01 = m12 * m20 - m10 * m22, c02 = m10 * m21 - m11 * m20;
    const det = m00 * c00 + m01 * c01 + m02 * c02;
    const id = 1 / det;
    const B = this.Bm, o = 9 * t;
    B[o] = c00 * id;     B[o + 1] = (m02 * m21 - m01 * m22) * id; B[o + 2] = (m01 * m12 - m02 * m11) * id;
    B[o + 3] = c01 * id; B[o + 4] = (m00 * m22 - m02 * m20) * id; B[o + 5] = (m02 * m10 - m00 * m12) * id;
    B[o + 6] = c02 * id; B[o + 7] = (m01 * m20 - m00 * m21) * id; B[o + 8] = (m00 * m11 - m01 * m10) * id;
    return det / 6;
  }

  _buildTopology() {
    const T = this.nTets, tet = this.tet;
    const N = this.nNodes;
    // corner lists
    for (let c = 4 * T - 1; c >= 0; c--) {
      const n = tet[c];
      this.cornerNext[c] = this.nodeHead[n];
      this.nodeHead[n] = c;
    }
    // face adjacency via sorted node triples
    const map = new Map();
    for (let t = 0; t < T; t++) {
      for (let k = 0; k < 4; k++) {
        let a = tet[4 * t + ((k + 1) & 3)], b = tet[4 * t + ((k + 2) & 3)], c = tet[4 * t + ((k + 3) & 3)];
        if (a > b) { const s = a; a = b; b = s; }
        if (b > c) { const s = b; b = c; c = s; }
        if (a > b) { const s = a; a = b; b = s; }
        const key = (a * N + b) * N + c;
        const other = map.get(key);
        if (other === undefined) map.set(key, 4 * t + k);
        else {
          this.tetNbr[4 * t + k] = other >> 2;
          this.tetNbr[other] = t;
          map.delete(key);
        }
      }
    }
  }

  _updateNodeMass(n) {
    let m = 0;
    for (let c = this.nodeHead[n]; c >= 0; c = this.cornerNext[c]) m += this.tetMassQ[c >> 2];
    this.mass[n] = m;
    this.invMass[n] = (this.clamped[n] || m <= 0) ? 0 : 1 / m;
  }

  /** Make every living element part of the explicit FEM solve. */
  activateAll() {
    this.nActiveTets = 0;
    for (let t = 0; t < this.nTets; t++) {
      if (!this.tetAlive[t]) { this.tetActive[t] = 0; continue; }
      this.tetActive[t] = 1;
      this.activeTets[this.nActiveTets++] = t;
    }
    this.nActiveNodes = 0;
    for (let n = 0; n < this.nNodes; n++) {
      if (this.nodeHead[n] < 0) { this.nodeActive[n] = 0; continue; }
      this.nodeActive[n] = 1;
      this.activeNodes[this.nActiveNodes++] = n;
      this.nodeGrav[n] = 1;
    }
  }

  // ------------------------------------------------------------------
  // time stepping
  // ------------------------------------------------------------------

  step() {
    const fracture = this.fracture;
    const tau = this.fractureTau;
    if (fracture && this.fractureEnabled && this.nHot > 0) {
      fracture.pass();
      // While nothing is close to failing the test can run less often; as
      // soon as a node gets near its limit, or fails, go back to full rate.
      const quiet = fracture.lastSplits === 0 && fracture.lastMaxRatio < 0.85;
      this._fractureWait = quiet ? Math.min(4 * tau, 2 * Math.max(this._fractureWait, tau)) : tau;
    }
    // The tests are spaced in time, not in steps: the step whose start lies
    // nearest to the next test's time collects the elements for it, so the
    // spacing is right on average whatever the step length.
    this.nHot = 0;
    const predicted = this.lastFemStep || this.dtFem;
    this.collectHot = !!fracture && this.fractureEnabled && this.nActiveTets > 0 && this.time + 0.5 * predicted >= this._nextFractureTime;
    if (this.collectHot) {
      const wait = this._fractureWait || tau;
      this._nextFractureTime = Math.max(this._nextFractureTime + wait, this.time + 0.5 * wait);
    }

    // The forces come first: the length of the step depends on how far the
    // elements are stretched, which the force pass finds out on its way.
    let dt = this.dt;
    if (this.nActiveTets > 0) {
      this._elementForces();
      dt = this._stableDt();
      this.lastFemStep = dt;
    }
    if (!(dt > 0 && Number.isFinite(dt) && this.time + dt > this.time)) {
      throw new Error('The time step collapsed. Reset with a finer mesh or a lower projectile speed.');
    }
    this._integrateBalls(dt);
    if (this.nActiveNodes > 0) this._integrateNodes(dt);
    if (this.fragments) this.fragments.step(dt);

    this.time += dt;
    this.dtLast = dt;
    this.stepCount++;
  }

  /**
   * Largest stable step of body b when its most stretched element has gained
   * `strain` in squared frequency (see _elementForces).
   *
   * Symplectic Euler is stable for a mode of frequency w while w dt < 2, and
   * with a damping ratio xi evaluated one step late while
   * w dt < 2 (sqrt(1 + xi^2) - xi). w is the frequency bound of the stiffest
   * cell, raised by whatever the current deformation adds to it. `safety`
   * covers what the bound leaves out: it is exact only for small motions.
   */
  _bodyDt(b, strain) {
    const om = b.omegaMax * Math.sqrt(b.stretch0 + strain);
    // The alternating mode sees h/(h+2*tau) of the unfiltered damping.
    // tau is half the nominal step, hence this factor is at most 1/2.
    const xi = (this.filteredDamping ? 0.25 : 0.5) * b.dampTime * om * b.dampScale;
    return this.safety * (2 / om) * (Math.sqrt(1 + xi * xi) - xi);
  }

  /** Time step for the forces just computed. */
  _stableDt() {
    const q = this.strainMax - STRAIN_GATE;     // dtFem already allows for STRAIN_GATE
    if (!(q > 0)) return this.dtFem;
    let dt = Infinity;
    for (const b of this.bodies) { const d = this._bodyDt(b, q); if (d < dt) dt = d; }
    return dt;
  }

  _integrateBalls(dt) {
    const g = this.gravity, gy = this.groundY;
    for (const b of this.balls) {
      if (!b.live) continue;
      b.vel[1] -= g * dt;
      b.pos[0] += b.vel[0] * dt; b.pos[1] += b.vel[1] * dt; b.pos[2] += b.vel[2] * dt;
      if (b.pos[1] - b.radius < gy) {
        b.pos[1] = gy + b.radius;
        if (b.vel[1] < 0) {
          const vn = -b.vel[1];
          b.vel[1] = vn > 0.5 ? 0.35 * vn : 0;
          // rolling resistance / sliding friction on the floor
          const vt = Math.hypot(b.vel[0], b.vel[2]);
          if (vt > 1e-9) {
            const drop = Math.min(1, (0.08 * (1 + 0.35) * vn + 0.6 * dt) / vt);
            b.vel[0] *= 1 - drop; b.vel[2] *= 1 - drop;
          }
        }
      }
    }
    if (this.balls.length > 1) this._ballContacts();
  }

  /** Sequential normal impulses between smooth spheres. The small, bounded
   * set of projectiles permits a direct pair scan, even during FEM steps. */
  _ballContacts() {
    const balls = this.balls;
    for (let pass = 0; pass < 4; pass++) {
      let changed = false;
      for (let i = 1; i < balls.length; i++) {
        const b = balls[i];
        if (!b.live) continue;
        for (let k = 0; k < i; k++) {
          const a = balls[k];
          if (!a.live) continue;
          const dx = b.pos[0] - a.pos[0], dy = b.pos[1] - a.pos[1], dz = b.pos[2] - a.pos[2];
          const r = a.radius + b.radius, d2 = dx * dx + dy * dy + dz * dz;
          if (d2 > r * r) continue;
          const d = Math.sqrt(d2);
          // Coincident centres have no preferred normal. Separate along
          // the shooting axis, keeping the earlier ball in front.
          const nx = d ? dx / d : 0, ny = d ? dy / d : 0, nz = d ? dz / d : 1;
          const vn = (b.vel[0] - a.vel[0]) * nx + (b.vel[1] - a.vel[1]) * ny + (b.vel[2] - a.vel[2]) * nz;
          const m = 1 / (a.invMass + b.invMass);
          if (vn < 0) {
            const e = vn < -0.1 ? Math.min(a.restitution, b.restitution) : 0;
            const j = -(1 + e) * vn * m;
            const da = j * a.invMass, db = j * b.invMass;
            a.vel[0] -= nx * da; a.vel[1] -= ny * da; a.vel[2] -= nz * da;
            b.vel[0] += nx * db; b.vel[1] += ny * db; b.vel[2] += nz * db;
            changed = true;
          }
          // Resolve overlap separately so it does not add kinetic energy.
          if (r - d > 1e-10) {
            const da = (r - d) * m * a.invMass, db = (r - d) * m * b.invMass;
            a.pos[0] -= nx * da; a.pos[1] -= ny * da; a.pos[2] -= nz * da;
            b.pos[0] += nx * db; b.pos[1] += ny * db; b.pos[2] += nz * db;
            changed = true;
          }
        }
      }
      if (!changed) break;
      // A pair impulse can push a resting sphere back into the ground.
      for (const b of balls) {
        if (!b.live || b.pos[1] > this.groundY + b.radius) continue;
        b.pos[1] = this.groundY + b.radius;
        if (b.vel[1] < 0) b.vel[1] = 0;
      }
    }
  }

  /**
   * Element pass: accumulate internal forces of all active tets into f and
   * perform the plastic update. Also records the elastic stress norm, and on
   * fracture steps the list of highly stressed ("hot") tets.
   */
  _elementForces() {
    const x = this.x, v = this.v, f = this.f, tet = this.tet, Bm = this.Bm, tp = this.tp, ep = this.ep;
    const sNorm2 = this.sNorm2, active = this.activeTets, nA = this.nActiveTets;
    const collectHot = this.collectHot, hotList = this.hotList;
    const ratio = this.cellRatio;
    const memory = this.rateMemory, rateStep = this.rateStep;
    const maxwell = this.maxwell;
    const relax = this.filteredDamping ? 0.5 * this.dtFem : 0;
    const rateScale = 1 / ((this.dtLast || this.dtFem) + relax);
    let nHot = 0, strainMax = STRAIN_GATE;

    for (let a = 0; a < nA; a++) {
      const t = active[a];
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

      // F = Ds * Bm
      const Fxx = d1x * b00 + d2x * b10 + d3x * b20, Fxy = d1x * b01 + d2x * b11 + d3x * b21, Fxz = d1x * b02 + d2x * b12 + d3x * b22;
      const Fyx = d1y * b00 + d2y * b10 + d3y * b20, Fyy = d1y * b01 + d2y * b11 + d3y * b21, Fyz = d1y * b02 + d2y * b12 + d3y * b22;
      const Fzx = d1z * b00 + d2z * b10 + d3z * b20, Fzy = d1z * b01 + d2z * b11 + d3z * b21, Fzz = d1z * b02 + d2z * b12 + d3z * b22;

      const op = t * TP;
      const lam = tp[op], mu = tp[op + 1], phi = tp[op + 2], psi = tp[op + 3];
      const yld = tp[op + 4], lim = tp[op + 5], vol = tp[op + 6];

      // Keep total Green strain for the rate and stretch estimates. A
      // permanent bend still affects the material stiffness after yielding.
      const o6 = t * 6;
      const Axx = 0.5 * (Fxx * Fxx + Fyx * Fyx + Fzx * Fzx - 1);
      const Ayy = 0.5 * (Fxy * Fxy + Fyy * Fyy + Fzy * Fzy - 1);
      const Azz = 0.5 * (Fxz * Fxz + Fyz * Fyz + Fzz * Fzz - 1);
      const Axy = 0.5 * (Fxx * Fxy + Fyx * Fyy + Fzx * Fzy);
      const Ayz = 0.5 * (Fxy * Fxz + Fyy * Fyz + Fzy * Fzz);
      const Azx = 0.5 * (Fxz * Fxx + Fyz * Fyx + Fzz * Fzx);
      let Exx = Axx, Eyy = Ayy, Ezz = Azz, Exy = Axy, Eyz = Ayz, Ezx = Azx;
      let offset2 = 0;

      // --- plastic update (O'Brien, Bargteil & Hodgins 2002, eqs. 2-5) ---
      if (lim > 0) {
        Exx -= ep[o6]; Eyy -= ep[o6 + 1]; Ezz -= ep[o6 + 2];
        Exy -= ep[o6 + 3]; Eyz -= ep[o6 + 4]; Ezx -= ep[o6 + 5];
        const m = (Exx + Eyy + Ezz) * (1 / 3);
        const dxx = Exx - m, dyy = Eyy - m, dzz = Ezz - m;
        const n2 = dxx * dxx + dyy * dyy + dzz * dzz + 2 * (Exy * Exy + Eyz * Eyz + Ezx * Ezx);
        if (n2 > yld * yld) {
          const s = 1 - yld / Math.sqrt(n2);            // (|e'| - gamma1) / |e'|
          let pxx = ep[o6] + s * dxx, pyy = ep[o6 + 1] + s * dyy, pzz = ep[o6 + 2] + s * dzz;
          let pxy = ep[o6 + 3] + s * Exy, pyz = ep[o6 + 4] + s * Eyz, pzx = ep[o6 + 5] + s * Ezx;
          const p2 = pxx * pxx + pyy * pyy + pzz * pzz + 2 * (pxy * pxy + pyz * pyz + pzx * pzx);
          if (p2 > lim * lim) {                         // clamp to the plastic limit gamma2
            const c = lim / Math.sqrt(p2);
            pxx *= c; pyy *= c; pzz *= c; pxy *= c; pyz *= c; pzx *= c;
          }
          Exx -= pxx - ep[o6]; Eyy -= pyy - ep[o6 + 1]; Ezz -= pzz - ep[o6 + 2];
          Exy -= pxy - ep[o6 + 3]; Eyz -= pyz - ep[o6 + 4]; Ezx -= pzx - ep[o6 + 5];
          ep[o6] = pxx; ep[o6 + 1] = pyy; ep[o6 + 2] = pzz;
          ep[o6 + 3] = pxy; ep[o6 + 4] = pyz; ep[o6 + 5] = pzx;
          offset2 = Math.min(p2, lim * lim);
        } else {
          offset2 = ep[o6] * ep[o6] + ep[o6 + 1] * ep[o6 + 1] + ep[o6 + 2] * ep[o6 + 2]
            + 2 * (ep[o6 + 3] * ep[o6 + 3] + ep[o6 + 4] * ep[o6 + 4] + ep[o6 + 5] * ep[o6 + 5]);
        }
      }

      // elastic stress
      const lt = lam * (Exx + Eyy + Ezz), mu2 = 2 * mu;
      let Sxx = lt + mu2 * Exx, Syy = lt + mu2 * Eyy, Szz = lt + mu2 * Ezz;
      let Sxy = mu2 * Exy, Syz = mu2 * Eyz, Szx = mu2 * Ezx;
      const branch = maxwell && maxwell[this.tetBody[t]];
      if (branch) {
        const h = branch.sample(t, this, Exx, Eyy, Ezz, Exy, Eyz, Ezx, true);
        const k = mu2 * branch.fraction;
        Sxx -= k * h[0]; Syy -= k * h[1]; Szz -= k * h[2];
        Sxy -= k * h[3]; Syz -= k * h[4]; Szx -= k * h[5];
        // A relaxed element can still be highly stretched. Recover the
        // total strain bound using both offsets from the stress law.
        offset2 = 0;
        for (let j = 0; j < 6; j++) {
          const e = ep[o6 + j] + branch.fraction * h[j];
          offset2 += (j < 3 ? 1 : 2) * e * e;
        }
      }
      const s2 = Sxx * Sxx + Syy * Syy + Szz * Szz + 2 * (Sxy * Sxy + Syz * Syz + Szx * Szx);
      sNorm2[t] = s2;
      if (s2 > tp[op + 8] || offset2 > 0) {
        // Highly stressed: how much stiffer has the element become? Its top
        // frequency grows with the largest stretch, lmax(F^T F) = 1 + 2 lmax(E),
        // and with the tension along it (geometric stiffness). Both follow
        // from T >= lmax(S), since E = (S - lt I)/(2 mu) + E_p + alpha H.
        const pm = (Sxx + Syy + Szz) * (1 / 3);
        const dv = (2 / 3) * (s2 - 3 * pm * pm);
        const T = pm + (dv > 0 ? Math.sqrt(dv) : 0);
        // The trace-free strain offset contributes at most sqrt(2/3)
        // times its norm to the largest principal strain. Compare changes
        // against this cell's frequency, not the stiffest cell elsewhere.
        const gain = (T - lt) / mu + (T > 0 ? T / (lam + mu2) : 0)
          + (offset2 > 0 ? Math.sqrt((8 / 3) * offset2) : 0);
        const q = ratio[t] * (1 + gain) - 1;
        if (q > strainMax) strainMax = q;
      }
      if (collectHot) {
        // largest eigenvalue <= mean + sqrt(2/3) |deviator|
        const hot = tp[op + 7];
        const pm = (Sxx + Syy + Szz) * (1 / 3);
        const r = hot - pm;
        if (r <= 0 || (2 / 3) * (s2 - 3 * pm * pm) > r * r || s2 > HOT_COMPRESSIVE * HOT_COMPRESSIVE * hot * hot) hotList[nHot++] = t;
      }

      // viscous stress from the Green strain rate dE/dt = sym(F^T dF/dt)
      if (psi > 0 || phi > 0) {
        let Rxx, Ryy, Rzz, Rxy, Ryz, Rzx;
        if (relax && rateStep[t] === this.stepCount) {
          // Backward difference of the *total* strain with a short
          // relaxation: R = (E - Eprev + tau Rprev) / (hprev + tau).
          // Store E - tau R in material space. This also avoids a second
          // deformation gradient and is invariant to finite rigid rotations.
          Rxx = (Axx - memory[o6]) * rateScale;
          Ryy = (Ayy - memory[o6 + 1]) * rateScale;
          Rzz = (Azz - memory[o6 + 2]) * rateScale;
          Rxy = (Axy - memory[o6 + 3]) * rateScale;
          Ryz = (Ayz - memory[o6 + 4]) * rateScale;
          Rzx = (Azx - memory[o6 + 5]) * rateScale;
        } else {
          // A new or thawed element has no valid history.
          const u0 = v[i0], v0 = v[i0 + 1], w0 = v[i0 + 2];
          const e1x = v[i1] - u0, e1y = v[i1 + 1] - v0, e1z = v[i1 + 2] - w0;
          const e2x = v[i2] - u0, e2y = v[i2 + 1] - v0, e2z = v[i2 + 2] - w0;
          const e3x = v[i3] - u0, e3y = v[i3 + 1] - v0, e3z = v[i3 + 2] - w0;
          const Gxx = e1x * b00 + e2x * b10 + e3x * b20, Gxy = e1x * b01 + e2x * b11 + e3x * b21, Gxz = e1x * b02 + e2x * b12 + e3x * b22;
          const Gyx = e1y * b00 + e2y * b10 + e3y * b20, Gyy = e1y * b01 + e2y * b11 + e3y * b21, Gyz = e1y * b02 + e2y * b12 + e3y * b22;
          const Gzx = e1z * b00 + e2z * b10 + e3z * b20, Gzy = e1z * b01 + e2z * b11 + e3z * b21, Gzz = e1z * b02 + e2z * b12 + e3z * b22;
          Rxx = Fxx * Gxx + Fyx * Gyx + Fzx * Gzx;
          Ryy = Fxy * Gxy + Fyy * Gyy + Fzy * Gzy;
          Rzz = Fxz * Gxz + Fyz * Gyz + Fzz * Gzz;
          Rxy = 0.5 * (Fxx * Gxy + Fyx * Gyy + Fzx * Gzy + Fxy * Gxx + Fyy * Gyx + Fzy * Gzx);
          Ryz = 0.5 * (Fxy * Gxz + Fyy * Gyz + Fzy * Gzz + Fxz * Gxy + Fyz * Gyy + Fzz * Gzy);
          Rzx = 0.5 * (Fxz * Gxx + Fyz * Gyx + Fzz * Gzx + Fxx * Gxz + Fyx * Gyz + Fzx * Gzz);
        }
        if (relax) {
          memory[o6] = Axx - relax * Rxx;
          memory[o6 + 1] = Ayy - relax * Ryy;
          memory[o6 + 2] = Azz - relax * Rzz;
          memory[o6 + 3] = Axy - relax * Rxy;
          memory[o6 + 4] = Ayz - relax * Ryz;
          memory[o6 + 5] = Azx - relax * Rzx;
          rateStep[t] = this.stepCount + 1;
        }
        const pt = phi * (Rxx + Ryy + Rzz), psi2 = 2 * psi;
        Sxx += pt + psi2 * Rxx; Syy += pt + psi2 * Ryy; Szz += pt + psi2 * Rzz;
        Sxy += psi2 * Rxy; Syz += psi2 * Ryz; Szx += psi2 * Rzx;
      }

      // P = F S
      const Pxx = Fxx * Sxx + Fxy * Sxy + Fxz * Szx, Pxy = Fxx * Sxy + Fxy * Syy + Fxz * Syz, Pxz = Fxx * Szx + Fxy * Syz + Fxz * Szz;
      const Pyx = Fyx * Sxx + Fyy * Sxy + Fyz * Szx, Pyy = Fyx * Sxy + Fyy * Syy + Fyz * Syz, Pyz = Fyx * Szx + Fyy * Syz + Fyz * Szz;
      const Pzx = Fzx * Sxx + Fzy * Sxy + Fzz * Szx, Pzy = Fzx * Sxy + Fzy * Syy + Fzz * Syz, Pzz = Fzx * Szx + Fzy * Syz + Fzz * Szz;

      // f_k = -vol P (row k of Bm)^T for nodes 1..3; node 0 balances
      const nv = -vol;
      const f1x = nv * (Pxx * b00 + Pxy * b01 + Pxz * b02), f1y = nv * (Pyx * b00 + Pyy * b01 + Pyz * b02), f1z = nv * (Pzx * b00 + Pzy * b01 + Pzz * b02);
      const f2x = nv * (Pxx * b10 + Pxy * b11 + Pxz * b12), f2y = nv * (Pyx * b10 + Pyy * b11 + Pyz * b12), f2z = nv * (Pzx * b10 + Pzy * b11 + Pzz * b12);
      const f3x = nv * (Pxx * b20 + Pxy * b21 + Pxz * b22), f3y = nv * (Pyx * b20 + Pyy * b21 + Pyz * b22), f3z = nv * (Pzx * b20 + Pzy * b21 + Pzz * b22);

      f[i1] += f1x; f[i1 + 1] += f1y; f[i1 + 2] += f1z;
      f[i2] += f2x; f[i2 + 1] += f2y; f[i2 + 2] += f2z;
      f[i3] += f3x; f[i3 + 1] += f3y; f[i3 + 2] += f3z;
      f[i0] -= f1x + f2x + f3x; f[i0 + 1] -= f1y + f2y + f3y; f[i0 + 2] -= f1z + f2z + f3z;
    }
    this.nHot = nHot;
    this.strainMax = strainMax;
  }

  /**
   * Node pass: symplectic Euler, then contact with the ground and the balls
   * resolved at velocity level (inelastic impulses with Coulomb friction).
   */
  _integrateNodes(dt) {
    const x = this.x, v = this.v, f = this.f, invMass = this.invMass, grav = this.nodeGrav;
    const active = this.activeNodes, nA = this.nActiveNodes;
    const g = this.gravity, gy = this.groundY, gmu = this.groundFriction, ge = this.groundRestitution;
    const balls = this.balls, nb = balls.length;

    for (let a = 0; a < nA; a++) {
      const n = active[a];
      const i = n * 3;
      const im = invMass[n];
      let px, py, pz, vx, vy, vz;
      if (im > 0) {
        vx = v[i] + dt * f[i] * im;
        vy = v[i + 1] + dt * (f[i + 1] * im - g * grav[n]);
        vz = v[i + 2] + dt * f[i + 2] * im;
        px = x[i] + dt * vx; py = x[i + 1] + dt * vy; pz = x[i + 2] + dt * vz;

        if (py < gy) {
          py = gy;
          if (vy < 0) {
            const vn = -vy;
            vy = vn > 0.3 ? ge * vn : 0;
            const vt = Math.sqrt(vx * vx + vz * vz);
            if (vt > 1e-12) {
              const drop = gmu * (vn + vy) / vt;
              if (drop >= 1) { vx = 0; vz = 0; } else { vx *= 1 - drop; vz *= 1 - drop; }
            }
          }
        }
      } else {
        px = x[i]; py = x[i + 1]; pz = x[i + 2];
        vx = 0; vy = 0; vz = 0;
      }
      f[i] = 0; f[i + 1] = 0; f[i + 2] = 0;

      for (let k = 0; k < nb; k++) {
        const b = balls[k];
        const bp = b.pos, R = b.radius;
        let dz = pz - bp[2];
        const axis = b.capsule;
        if (!axis && (dz > R || dz < -R)) continue;
        let dx = px - bp[0], dy = py - bp[1];
        if (axis) {
          // A translating tool can present a line of contact to the FEM
          // sheet. The nearest point on the finite axis covers both rounded
          // ends and the shaft, all sharing one mass and rebound velocity.
          const t = Math.max(axis.start, Math.min(axis.end, dx*axis.x + dy*axis.y + dz*axis.z));
          dx -= t*axis.x; dy -= t*axis.y; dz -= t*axis.z;
        }
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 >= R * R || d2 < 1e-24 || !b.live) continue;
        const d = Math.sqrt(d2);
        const nx = dx / d, ny = dy / d, nz = dz / d;
        const pen = R - d;
        const bv = b.vel, bim = b.invMass;
        if (im > 0) { px += nx * pen; py += ny * pen; pz += nz * pen; }
        else { bp[0] -= nx * pen; bp[1] -= ny * pen; bp[2] -= nz * pen; }
        const rx = vx - bv[0], ry = vy - bv[1], rz = vz - bv[2];
        const vn = rx * nx + ry * ny + rz * nz;
        if (vn < 0) {
          const kinv = 1 / (im + bim);
          const j = -(1 + b.restitution) * vn * kinv;
          vx += j * im * nx; vy += j * im * ny; vz += j * im * nz;
          bv[0] -= j * bim * nx; bv[1] -= j * bim * ny; bv[2] -= j * bim * nz;
          // Coulomb friction
          const tx = rx - vn * nx, ty = ry - vn * ny, tz = rz - vn * nz;
          const tv = Math.sqrt(tx * tx + ty * ty + tz * tz);
          if (tv > 1e-9) {
            const jt = Math.min(b.friction * j, tv * kinv) / tv;
            vx -= jt * im * tx; vy -= jt * im * ty; vz -= jt * im * tz;
            bv[0] += jt * bim * tx; bv[1] += jt * bim * ty; bv[2] += jt * bim * tz;
          }
          b.hits = (b.hits | 0) + 1;
          b.push += j;
        }
      }

      if (im > 0) {
        x[i] = px; x[i + 1] = py; x[i + 2] = pz;
        v[i] = vx; v[i + 1] = vy; v[i + 2] = vz;
      }
    }
  }

  // ------------------------------------------------------------------
  // diagnostics
  // ------------------------------------------------------------------

  /** Kinetic, elastic and gravitational energy of the active FEM part. */
  energy() {
    const { x, v, mass, tet, Bm, tp, ep } = this;
    let kin = 0, pot = 0, el = 0;
    for (let a = 0; a < this.nActiveNodes; a++) {
      const n = this.activeNodes[a], i = 3 * n;
      if (this.invMass[n] === 0) continue;
      kin += 0.5 * mass[n] * (v[i] * v[i] + v[i + 1] * v[i + 1] + v[i + 2] * v[i + 2]);
      pot += mass[n] * this.gravity * this.nodeGrav[n] * x[i + 1];
    }
    const F = new Float64Array(9);
    for (let a = 0; a < this.nActiveTets; a++) {
      const t = this.activeTets[a];
      this.deformationGradient(t, F);
      const o6 = 6 * t, op = TP * t;
      const Exx = 0.5 * (F[0] * F[0] + F[3] * F[3] + F[6] * F[6] - 1) - ep[o6];
      const Eyy = 0.5 * (F[1] * F[1] + F[4] * F[4] + F[7] * F[7] - 1) - ep[o6 + 1];
      const Ezz = 0.5 * (F[2] * F[2] + F[5] * F[5] + F[8] * F[8] - 1) - ep[o6 + 2];
      const Exy = 0.5 * (F[0] * F[1] + F[3] * F[4] + F[6] * F[7]) - ep[o6 + 3];
      const Eyz = 0.5 * (F[1] * F[2] + F[4] * F[5] + F[7] * F[8]) - ep[o6 + 4];
      const Ezx = 0.5 * (F[2] * F[0] + F[5] * F[3] + F[8] * F[6]) - ep[o6 + 5];
      const tr = Exx + Eyy + Ezz;
      el += tp[op + TP_VOL] * (0.5 * tp[op] * tr * tr +
        tp[op + 1] * (Exx * Exx + Eyy * Eyy + Ezz * Ezz + 2 * (Exy * Exy + Eyz * Eyz + Ezx * Ezx)));
      const branch = this.maxwell && this.maxwell[this.tetBody[t]];
      if (branch) {
        // The Maxwell spring stores mu alpha |dev(E_e) - H|^2 in
        // place of its share of the instantaneous shear energy above.
        const h = branch.sample(t, this, Exx, Eyy, Ezz, Exy, Eyz, Ezx);
        let correction = 0;
        for (let j = 0; j < 6; j++) {
          correction += (j < 3 ? 1 : 2) * h[j] * (h[j] - 2 * branch.dev[j]);
        }
        el += tp[op + TP_VOL] * tp[op + TP_MU] * branch.fraction * correction;
      }
    }
    let ball = 0;
    for (const b of this.balls) {
      ball += 0.5 * b.mass * (b.vel[0] ** 2 + b.vel[1] ** 2 + b.vel[2] ** 2) + b.mass * this.gravity * b.pos[1];
    }
    return { kinetic: kin, elastic: el, gravity: pot, ball, total: kin + el + pot + ball };
  }

  /** F (row-major 3x3) of tet t in the current configuration. */
  deformationGradient(t, F) {
    const x = this.x, tet = this.tet, Bm = this.Bm;
    const i0 = 3 * tet[4 * t], i1 = 3 * tet[4 * t + 1], i2 = 3 * tet[4 * t + 2], i3 = 3 * tet[4 * t + 3];
    const o = 9 * t;
    for (let r = 0; r < 3; r++) {
      const d1 = x[i1 + r] - x[i0 + r], d2 = x[i2 + r] - x[i0 + r], d3 = x[i3 + r] - x[i0 + r];
      F[3 * r] = d1 * Bm[o] + d2 * Bm[o + 3] + d3 * Bm[o + 6];
      F[3 * r + 1] = d1 * Bm[o + 1] + d2 * Bm[o + 4] + d3 * Bm[o + 7];
      F[3 * r + 2] = d1 * Bm[o + 2] + d2 * Bm[o + 5] + d3 * Bm[o + 8];
    }
  }

  /** Norm of the plastic strain of tet t, in the papers' convention (2 E_p). */
  plasticStrain(t) {
    const ep = this.ep, o = 6 * t;
    return 2 * Math.sqrt(ep[o] * ep[o] + ep[o + 1] * ep[o + 1] + ep[o + 2] * ep[o + 2] +
      2 * (ep[o + 3] * ep[o + 3] + ep[o + 4] * ep[o + 4] + ep[o + 5] * ep[o + 5]));
  }
}

/**
 * One shear Maxwell branch per viscoelastic body. Its history belongs to
 * tetrahedra, so duplicating nodes leaves the stored material strain intact.
 * All tensors are in reference coordinates and survive rigid rotations.
 */
class MaxwellBranch {
  constructor(start, count, fraction, tau) {
    this.start = start;
    this.fraction = fraction;
    this.tau = tau;
    this.time = new Float64Array(count).fill(NaN);
    this.step = new Int32Array(count).fill(-1);
    this.previous = new Float64Array(6 * count);
    this.history = new Float64Array(6 * count);
    this.dev = new Float64Array(6);
    this.h = new Float64Array(6);
    this.elapsed = 0;
    this.decay = 0;
    this.ramp = 0;
  }

  // Solve tau H' = D - H exactly for linearly varying D = dev(E_e).
  // Only a force pass commits history. Other readers can evaluate the
  // current configuration before the force pass without advancing the clock.
  sample(t, world, xx, yy, zz, xy, yz, zx, commit = false) {
    const i = t - this.start, o = 6 * i;
    const d = this.dev, h = this.h, mean = (xx + yy + zz) / 3;
    d[0] = xx - mean; d[1] = yy - mean; d[2] = zz - mean;
    d[3] = xy; d[4] = yz; d[5] = zx;

    const elapsed = world.time - this.time[i];
    let decay = 0, ramp = 0;
    if (elapsed > 0) {
      // Tets advancing together share one exponential per step.
      if (elapsed !== this.elapsed) {
        const z = elapsed / this.tau;
        this.elapsed = elapsed;
        this.decay = -Math.expm1(-z);
        this.ramp = z < 1e-5 ? z * (.5 - z / 6) : 1 - this.decay / z;
      }
      decay = this.decay;
      // A frozen piece held its strain until reactivation. Let its memory
      // relax over the idle interval at that strain, with no extra FEM work.
      ramp = world.stepCount > this.step[i] + 1 ? decay : this.ramp;
    }
    for (let j = 0; j < 6; j++) {
      const p = o + j, old = this.history[p], prev = this.previous[p];
      h[j] = old + decay * (prev - old) + ramp * (d[j] - prev);
      if (commit) { this.history[p] = h[j]; this.previous[p] = d[j]; }
    }
    if (commit) { this.time[i] = world.time; this.step[i] = world.stepCount; }
    return h;
  }
}

/**
 * Exact small-strain frequency of one tetrahedron with lumped mass. In the
 * principal frame of D = sum grad(N_i) grad(N_i)^T, the six strain modes
 * separate into three shears mu*(d_i+d_j) and a symmetric 3x3 system for
 * the normal strains: 2 mu diag(d) + lambda sqrt(d) sqrt(d)^T. The volume
 * cancels. Two small eigenvalue solves replace a 48-step power iteration.
 */
const eigen = new Float64Array(3);
function elementOmega2(Bm, o, lam, mu, rho) {
  const ax = Bm[o], ay = Bm[o + 1], az = Bm[o + 2];
  const bx = Bm[o + 3], by = Bm[o + 4], bz = Bm[o + 5];
  const cx = Bm[o + 6], cy = Bm[o + 7], cz = Bm[o + 8];
  const dx = ax + bx + cx, dy = ay + by + cy, dz = az + bz + cz;
  symEigenvalues(ax*ax + bx*bx + cx*cx + dx*dx, ay*ay + by*by + cy*cy + dy*dy,
    az*az + bz*bz + cz*cz + dz*dz, ax*ay + bx*by + cx*cy + dx*dy,
    ay*az + by*bz + cy*cz + dy*dz, az*ax + bz*bx + cz*cx + dz*dx, eigen);
  const d0 = eigen[0], d1 = eigen[1], d2 = Math.max(0, eigen[2]), k = lam + 2 * mu;
  symEigenvalues(k*d0, k*d1, k*d2, lam*Math.sqrt(d0*d1), lam*Math.sqrt(d1*d2), lam*Math.sqrt(d2*d0), eigen);
  return 4 * Math.max(eigen[0], mu * (d0 + d1)) / rho;
}

/**
 * The same for a fracture cell: `size` tets starting at `first`, each node
 * carrying the mass the cell's own tets give it. The time step rests on this
 * number, so it is computed to rounding error rather than estimated: Lanczos
 * with full reorthogonalisation on M^-1/2 K M^-1/2, which is exact once the
 * Krylov space is exhausted (after 13 steps for a prism of three tets).
 */
function cellOmega2(w, first, size, lam, mu, rho, scratch) {
  const tet = w.tet, Bm = w.Bm, tp = w.tp, local = scratch.local;
  if (scratch.cap < size) {
    scratch.cap = size;
    scratch.node = new Int32Array(4 * size);
    scratch.isq = new Float64Array(4 * size);
    scratch.u = new Float64Array(12 * size);
    scratch.y = new Float64Array(12 * size);
    scratch.g = new Float64Array(12 * size);
    scratch.Q = new Float64Array((LANCZOS_MAX + 1) * 12 * size);
    scratch.alpha = new Float64Array(LANCZOS_MAX);
    scratch.beta = new Float64Array(LANCZOS_MAX);
  }
  const node = scratch.node, isq = scratch.isq, u = scratch.u, y = scratch.y, g = scratch.g;
  const Q = scratch.Q, alpha = scratch.alpha, beta = scratch.beta;
  let nn = 0;
  for (let q = 0; q < size; q++) {
    const t = first + q, o = 9 * t, og = 12 * q;
    for (let j = 0; j < 3; j++) {
      g[og + 3 + j] = Bm[o + j]; g[og + 6 + j] = Bm[o + 3 + j]; g[og + 9 + j] = Bm[o + 6 + j];
      g[og + j] = -(g[og + 3 + j] + g[og + 6 + j] + g[og + 9 + j]);
    }
    const mq = 0.25 * rho * tp[TP * t + TP_VOL];
    for (let k = 0; k < 4; k++) {
      const n = tet[4 * t + k];
      if (local[n] < 0) { local[n] = nn; node[nn] = n; isq[nn] = 0; nn++; }
      isq[local[n]] += mq;          // mass for now
    }
  }
  for (let a = 0; a < nn; a++) isq[a] = 1 / Math.sqrt(isq[a]);
  const nd = 3 * nn, steps = Math.min(nd, LANCZOS_MAX);
  let n2 = 0;
  for (let i = 0; i < nd; i++) { const v = _seedVec[i % 12] * (1 + 0.37 * ((i * 7) % 5)); Q[i] = v; n2 += v * v; }
  { const sc = 1 / Math.sqrt(n2); for (let i = 0; i < nd; i++) Q[i] *= sc; }
  let k = 0, scale = 0;
  for (let j = 0; j < steps; j++) {
    const oj = j * nd;
    // y = M^-1/2 K M^-1/2 q_j
    for (let a = 0; a < nn; a++) { const i = 3 * a, s = isq[a]; u[i] = Q[oj + i] * s; u[i + 1] = Q[oj + i + 1] * s; u[i + 2] = Q[oj + i + 2] * s; }
    for (let i = 0; i < nd; i++) y[i] = 0;
    for (let q = 0; q < size; q++) {
      const t4 = 4 * (first + q), og = 12 * q;
      let gxx = 0, gxy = 0, gxz = 0, gyx = 0, gyy = 0, gyz = 0, gzx = 0, gzy = 0, gzz = 0;
      for (let a = 0; a < 4; a++) {
        const i = 3 * local[tet[t4 + a]];
        const ux = u[i], uy = u[i + 1], uz = u[i + 2];
        const ax = g[og + 3 * a], ay = g[og + 3 * a + 1], az = g[og + 3 * a + 2];
        gxx += ux * ax; gxy += ux * ay; gxz += ux * az;
        gyx += uy * ax; gyy += uy * ay; gyz += uy * az;
        gzx += uz * ax; gzy += uz * ay; gzz += uz * az;
      }
      const vol = tp[TP * (first + q) + TP_VOL];
      const tr = lam * (gxx + gyy + gzz);
      const sxx = vol * (tr + 2 * mu * gxx), syy = vol * (tr + 2 * mu * gyy), szz = vol * (tr + 2 * mu * gzz);
      const sxy = vol * mu * (gxy + gyx), syz = vol * mu * (gyz + gzy), szx = vol * mu * (gzx + gxz);
      for (let a = 0; a < 4; a++) {
        const i = 3 * local[tet[t4 + a]];
        const ax = g[og + 3 * a], ay = g[og + 3 * a + 1], az = g[og + 3 * a + 2];
        y[i] += sxx * ax + sxy * ay + szx * az;
        y[i + 1] += sxy * ax + syy * ay + syz * az;
        y[i + 2] += szx * ax + syz * ay + szz * az;
      }
    }
    let al = 0;
    for (let a = 0; a < nn; a++) {
      const i = 3 * a, s = isq[a];
      y[i] *= s; y[i + 1] *= s; y[i + 2] *= s;
      al += Q[oj + i] * y[i] + Q[oj + i + 1] * y[i + 1] + Q[oj + i + 2] * y[i + 2];
    }
    alpha[j] = al;
    k = j + 1;
    if (al > scale) scale = al;
    // orthogonalise against every earlier vector, twice
    for (let pass = 0; pass < 2; pass++) {
      for (let p = 0; p <= j; p++) {
        const op = p * nd;
        let d = 0;
        for (let i = 0; i < nd; i++) d += Q[op + i] * y[i];
        for (let i = 0; i < nd; i++) y[i] -= d * Q[op + i];
      }
    }
    let b2 = 0;
    for (let i = 0; i < nd; i++) b2 += y[i] * y[i];
    const b = Math.sqrt(b2);
    if (j + 1 === steps || !(b > 1e-9 * scale)) break;     // the Krylov space is exhausted
    beta[j] = b;
    const sc = 1 / b, on = (j + 1) * nd;
    for (let i = 0; i < nd; i++) Q[on + i] = y[i] * sc;
  }
  for (let a = 0; a < nn; a++) local[node[a]] = -1;

  // largest eigenvalue of the k x k tridiagonal matrix (alpha, beta) by bisection
  let lo = 0, hi = 0;
  for (let i = 0; i < k; i++) {
    const r = alpha[i] + (i > 0 ? beta[i - 1] : 0) + (i + 1 < k ? beta[i] : 0);
    if (r > hi) hi = r;
    if (alpha[i] > lo) lo = alpha[i];
  }
  for (let it = 0; it < 60 && hi - lo > 1e-13 * hi; it++) {
    const mid = 0.5 * (lo + hi);
    let below = 0, d = alpha[0] - mid;
    if (d < 0) below++;
    for (let i = 1; i < k; i++) {
      if (d === 0) d = 1e-300;
      d = alpha[i] - mid - beta[i - 1] * beta[i - 1] / d;
      if (d < 0) below++;
    }
    if (below === k) hi = mid; else lo = mid;
  }
  return hi;
}
const LANCZOS_MAX = 24;
const _seedVec = Float64Array.from([0.31, -0.52, 0.17, -0.44, 0.23, 0.61, 0.12, 0.38, -0.57, 0.05, -0.29, 0.41]);
