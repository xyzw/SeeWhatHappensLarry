// Fragment bookkeeping: which pieces are simulated as deformable finite
// elements and which as rigid bodies.
//
// The explicit FEM step is tiny (microseconds of simulated time). That is what
// resolves stress waves and running cracks, but it would take minutes of
// wall-clock time to let debris fall to the floor at that step size. So, in
// the spirit of Bao et al., "Fracturing Rigid Materials" (2007), a connected
// piece that is no longer deforming is frozen into a rigid body, and thawed
// back into finite elements when something hits it hard enough to matter.
//
//  * A piece is a connected component of the element mesh.
//  * A piece containing clamped nodes is "anchored"; when calm it is frozen
//    in place (the intact wall before impact, and what is left standing).
//  * A free piece whose shape has stopped changing becomes a rigid body with
//    6 degrees of freedom.
//  * Thawing is lossless: the nodes are put back where the rigid motion left
//    them, so the strain (and plastic strain) at the moment of freezing is
//    recovered exactly.
//
// While nothing is deformable the simulation advances with a much larger time
// step, so the scene runs in real time until the next impact. Rigid pieces
// are always advanced with that larger step, also while finite elements are
// active elsewhere.
//
// "Calm" is judged from positions, not velocities: a piece is calm when,
// apart from a rigid motion, it has stayed within `calmSpeed * calmTime` (a
// third of a millimetre by default) of one shape for `calmTime`. That is what
// can be seen. The speed of the nodes says little about it: a plate that
// rings at a few hundred hertz moves fast and goes nowhere, and the staggered
// velocities of the time stepping make even a perfectly rigid spin look like
// deformation (by w^2 r dt/2, which kept spinning crumbs deformable for good).
//
// "Settling" is a numerical device, not physics: once a piece has been left
// alone for a few milliseconds (no ball contact, no new crack), the part of
// its motion that is not a rigid motion is damped so that it can be frozen.
// The damper turns the slowest motions - the sway of what is left standing -
// into a creep towards equilibrium that would take a large part of a second,
// all of it at the finite elements' step size. So once the damper has been
// on for a few of its own time constants, a piece that creeps more slowly
// than `creepSpeed` is frozen where it is.
//
// "Left alone" by a ball means that none is closing in on the piece or
// pressing on it. A ball that has been stopped by a tough wall and slides
// down the dent it made is merely close, and no reason to keep ten thousand
// elements deformable; if it does strike again, the piece is thawed.
//
// Rigid pieces are kept in their principal axes and their rotation is
// advanced by a splitting method that is exact for each axis in turn
// (Touma & Wisdom 1994; Reich 1994). That conserves angular momentum exactly
// and has no energy drift, which a plain Euler step on the orientation does
// not: it feeds energy into any spinning shard until it whirls.

export class Fragments {
  constructor(world, opts = {}) {
    this.w = world;
    world.fragments = this;
    const N = world.maxNodes, T = world.nTets;

    this.maintainInterval = opts.maintainInterval ?? 24;   // FEM steps between component scans
    this.calmSpeed = opts.calmSpeed ?? 0.03;               // [m/s] a calm piece changes shape more slowly than this (rms, mean over calmTime)
    this.calmTime = opts.calmTime ?? 0.012;                // [s] time over which the change of shape is measured
    this.settleRate = opts.settleRate ?? 90;               // [1/s] damping of non-rigid motion once a piece is quiet
    this.settleDelay = opts.settleDelay ?? 0.003;          // [s] undisturbed time before settling starts
    this.settleRamp = opts.settleRamp ?? 0.008;            // [s] over which it reaches full strength
    this.creepTime = opts.creepTime ?? 3 / this.settleRate; // [s] at full strength, after which what is left is creep
    this.creepSpeed = opts.creepSpeed ?? 0.08;             // [m/s] ... and a piece creeping more slowly than this is calm
    this.crumbTets = opts.crumbTets ?? 3;                  // pieces this small become rigid at once
    this.dtCoarse = opts.dtCoarse ?? 4e-4;                 // [s] rigid-body time step
    this.dtFree = opts.dtFree ?? (opts.dtCoarse === undefined ? 8e-4 : this.dtCoarse); // [s] away from balls and hard landings
    this.rigidStep = this.dtCoarse;
    this.wakeGroundSpeed = opts.wakeGroundSpeed ?? 3.0;    // [m/s] floor impact that thaws a rigid piece
    this.wakeBallSpeed = opts.wakeBallSpeed ?? 1.0;        // [m/s] ball impact that thaws a rigid piece
    this.wakeStaticSpeed = opts.wakeStaticSpeed ?? 0.6;    // [m/s] ball approach that thaws an anchored piece
    this.nearSpeed = opts.nearSpeed ?? this.wakeStaticSpeed;   // [m/s] a ball closing in faster than this disturbs a deformable piece
    this.pushWeight = opts.pushWeight ?? 3;                // ... and so does one pressing on it harder than this many times its weight
    this.minWakeTets = opts.minWakeTets ?? 9;              // smaller rigid pieces never thaw when hit by a ball
    this.minLandTets = opts.minLandTets ?? 30;             // ... nor these when they hit the floor
    this.maxSpin = opts.maxSpin ?? 60;                     // [rad/s] spin limiter for rigid pieces (see _limitSpin)
    this.sleepSpeed2 = (opts.sleepSpeed ?? .04)**2;        // squared speed at the rim, including rotation
    this.squeezeSpeed = opts.squeezeSpeed ?? 0.5;          // [m/s] a shard under a resting ball slides out this fast
    this.rigidEnabled = opts.rigidEnabled ?? true;

    this.nodeRigid = new Int32Array(N).fill(-1);
    this.xRef = new Float64Array(3 * N);  // where the node was when its piece was last looked at for calm ...
    this.refTime = new Float64Array(N);   // ... and when that was
    this.dev = new Float32Array(N);       // largest mean square distance of the piece from that shape since then
    this.quietSince = new Float64Array(N).fill(Infinity); // seconds; Infinity until the next scan after a disturbance
    this.parent = new Int32Array(N);
    this.compOf = new Int32Array(N);
    this.compStamp = new Int32Array(N);
    this.order = new Int32Array(N);
    this.tetOrder = new Int32Array(T);
    this.scanId = 0;
    this.sinceScan = 0;
    this.lastScanTime = 0;
    this.rigidClock = 0;
    this.epoch = 0;               // bumped whenever the set of active elements changes
    this._labelKey = -1;
    this._labelCount = 0;

    this.rigids = [];             // slots may be null
    this.freeSlots = [];
    this.nRigid = 0;              // free rigid pieces
    this.nStatic = 0;             // frozen anchored pieces
    this.nPieces = 0;             // deformable pieces found by the last scan
    this.freezes = 0;
    this.thaws = 0;

    this._c = null;               // per-component accumulators (grown on demand)
    this._R = new Float64Array(9);
    this._tmp = new Float64Array(9);
    this._vals = new Float64Array(3);
    this._moving = [];
    this._floor = new Float64Array(64);  // contact offsets and inverse effective masses
    this.pedestalHalf = 0;         // gallery only: local y=0, square centred at the origin
    this.pedestalYaw = 0;
    this.roomBounds = null;
    this._dt = this.dtCoarse;     // length of the rigid step in progress
  }

  /** Freeze everything that is at rest. Call once the world is built. */
  init() {
    this.xRef.set(this.w.x.subarray(0, this.xRef.length));
    this.refTime.fill(this.w.time);
    this.w.activateAll();
    this.epoch++;
    this.scan(true);
    this._setDt();
    return this;
  }

  onNodeCloned(n, m) {
    this.nodeRigid[m] = -1;
    this.quietSince[n] = this.quietSince[m] = Infinity;
  }

  _setDt() {
    const w = this.w;
    // Finish any partial rigid step before taking full coarse steps.
    w.dt = w.nActiveTets > 0 ? w.dtFem : this.rigidStep - this.rigidClock;
  }

  // ------------------------------------------------------------------
  // per-step work
  // ------------------------------------------------------------------

  step(dt) {
    const w = this.w;
    const wasRigid = w.nActiveTets === 0;
    this.rigidClock += dt;
    if (wasRigid || this.rigidClock >= this.rigidStep) {
      this._stepRigids(this.rigidClock);
      this.rigidClock = 0;
    }
    // A piece awakened by that rigid step has yet to take its first FEM
    // step. Exclude the preceding idle time from its contact force average.
    if (wasRigid) this.lastScanTime = w.time + dt;
    else if (++this.sinceScan >= this.maintainInterval) this.scan(false, w.time + dt);
    this._setDt();
  }

  _stepRigids(dt) {
    const w = this.w;
    this._dt = dt;
    const rigids = this.rigids;
    const balls = w.balls;
    let moving = false, nearContact = false;
    for (let k = 0; k < balls.length; k++) balls[k].held = false;   // set again by whatever holds the ball up
    for (let i = 0; i < rigids.length; i++) {
      const b = rigids[i];
      if (b === null) continue;
      if (!b.fixed && !b.asleep) {
        // A newly frozen piece has already advanced partway through this
        // rigid step under FEM. Do not integrate that interval twice.
        this._stepRigid(b, dt - b.femOffset);
        b.femOffset = 0;
      }
      if (this.rigids[i] !== b) continue;   // thawed by a hard landing
      if (!b.fixed && !b.asleep) {
        moving = true;
        const drop = Math.max(0, (w.gravity * this.dtFree - b.vel[1]) * this.dtFree);
        // Only pieces big enough to wake on landing need the shorter step:
        // smaller chips stay rigid and use the ground impulse solver.
        if (b.tets.length >= this.minLandTets && b.com[1] - b.radius - drop <= w.groundY) nearContact = true;
      }
      for (let k = 0; k < balls.length; k++) {
        const ball = balls[k];
        if (!ball.live) continue;
        const dx = b.com[0] - ball.pos[0], dy = b.com[1] - ball.pos[1], dz = b.com[2] - ball.pos[2];
        const speed = Math.sqrt(ball.vel[0] * ball.vel[0] + ball.vel[1] * ball.vel[1] + ball.vel[2] * ball.vel[2]);
        const margin = Math.max(0.003, 2.5 * speed * this.dtCoarse);
        const reach = b.radius + ball.radius + margin;
        const d2 = dx * dx + dy * dy + dz * dz;
        // Leave time for the next contact check at full resolution. A
        // rotating shard stays within its bounding sphere.
        if (!nearContact) {
          const v = b.vel;
          const travel = this.dtFree * (speed + Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]) + w.gravity * this.dtFree);
          if (d2 <= (reach + travel) * (reach + travel)) nearContact = true;
        }
        if (d2 > reach * reach) continue;
        const thawed = b.fixed ? this._ballVsStatic(b, ball, margin) : this._ballVsRigid(b, ball);
        if (thawed) break;
      }
    }
    // A whole extra step is safe in free flight, but the contact impulses
    // for balls resting on a piece need the shorter interval. Limit each
    // rotation to about .05 rad even away from balls.
    this.rigidStep = moving && !nearContact && this.maxSpin * this.dtFree <= .05 ? this.dtFree : this.dtCoarse;
  }

  /** Make every node position current (rigid pieces are updated lazily). */
  syncPositions() {
    const rigids = this.rigids;
    for (let i = 0; i < rigids.length; i++) {
      const b = rigids[i];
      if (b !== null && !b.synced) this._sync(b);
    }
  }

  counts() {
    let asleep = 0;
    for (const b of this.rigids) if (b !== null && !b.fixed && b.asleep) asleep++;
    return { fem: this.w.nActiveTets, pieces: this.nPieces, rigid: this.nRigid, asleep, anchored: this.nStatic };
  }

  // ------------------------------------------------------------------
  // component scan: label deformable pieces, settle and freeze the calm ones
  // ------------------------------------------------------------------

  scan(force, now = this.w.time, condense = false, labels = null) {
    const w = this.w;
    const elapsed = Math.max(0, now - this.lastScanTime);
    this.lastScanTime = now;
    this.sinceScan = 0;
    const nT = w.nActiveTets, nN = w.nActiveNodes;
    if (nT === 0) { this.nPieces = 0; return; }
    const tet = w.tet, aT = w.activeTets, aN = w.activeNodes;
    const compOf = this.compOf;

    // --- label connected components (only when something changed) ---
    const key = w.topologyVersion * 65536 + (this.epoch & 65535);
    let nc;
    if (labels) {
      // The impact graph already labelled every node during splitting.
      // Compact its sparse patch IDs without traversing the tets again.
      const stamp=this.compStamp, idx=this.parent, scan=++this.scanId;
      nc=0;
      for(let i=0;i<nN;i++) {
        const node=aN[i], p=labels[node];
        if(stamp[p]!==scan) { stamp[p]=scan; idx[p]=nc++; }
        compOf[node]=idx[p];
      }
      this._labelKey=-1;
    } else if (key === this._labelKey) nc = this._labelCount;
    else {
      const parent = this.parent, stamp = this.compStamp;
      const scan = ++this.scanId;
      for (let i = 0; i < nN; i++) parent[aN[i]] = aN[i];
      for (let i = 0; i < nT; i++) {
        const t4 = aT[i] << 2;
        let a = tet[t4];
        while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; }
        for (let k = 1; k < 4; k++) {
          let b = tet[t4 + k];
          while (parent[b] !== b) { parent[b] = parent[parent[b]]; b = parent[b]; }
          if (b !== a) parent[b] = a;
        }
      }
      nc = 0;
      for (let i = 0; i < nN; i++) {
        const n = aN[i];
        if (w.nodeHead[n] < 0) { compOf[n] = -1; continue; }   // orphan: no elements left
        let r = n;
        while (parent[r] !== r) r = parent[r];
        parent[n] = r;
        if (stamp[r] !== scan) { stamp[r] = scan; compOf[r] = nc++; }
        compOf[n] = compOf[r];
      }
      this._labelKey = key;
      this._labelCount = nc;
    }
    this.nPieces = nc;
    if (nc === 0) return;

    const C = this._components(nc);
    const { M, MX, P, X, KE, L, I, anchored, near, latest, nNodes, nTets, freeze, damp, omega, calmNow, XR, H, S, D2, worst, refMin, refMax, renew } = C;
    M.fill(0, 0, nc); MX.fill(0, 0, nc); KE.fill(0, 0, nc); P.fill(0, 0, 3 * nc); X.fill(0, 0, 3 * nc);
    L.fill(0, 0, 3 * nc); I.fill(0, 0, 6 * nc);
    XR.fill(0, 0, 3 * nc); H.fill(0, 0, 9 * nc); S.fill(0, 0, 2 * nc); D2.fill(0, 0, nc); worst.fill(0, 0, nc);
    refMin.fill(Infinity, 0, nc); refMax.fill(-Infinity, 0, nc);
    anchored.fill(0, 0, nc); near.fill(0, 0, nc); latest.fill(-Infinity, 0, nc);
    nNodes.fill(0, 0, nc); nTets.fill(0, 0, nc); freeze.fill(0, 0, nc);

    const x = w.x, v = w.v, mass = w.mass, clamped = w.clamped;
    const xRef = this.xRef, refTime = this.refTime, dev = this.dev;
    // Only a ball that is still doing something to a piece disturbs it: one
    // that presses on the deformable nodes with several times its weight, or
    // that is closing in fast enough to do so shortly.
    const moving = this._moving;
    moving.length = 0;
    const nearSpeed = this.nearSpeed;
    for (const ball of w.balls) {
      if (!ball.live) { ball.push = 0; ball.force = 0; continue; }
      if (elapsed > 0) { ball.force += 0.3 * (ball.push / elapsed - ball.force); ball.push = 0; }
      ball.pushing = ball.force > this.pushWeight * ball.mass * w.gravity;
      if (ball.pushing || ball.vel[0] * ball.vel[0] + ball.vel[1] * ball.vel[1] + ball.vel[2] * ball.vel[2] > nearSpeed * nearSpeed) moving.push(ball);
    }
    const nMoving = moving.length;

    // pass 1: mass, momentum, centre of mass, kinetic energy; the same for
    // the reference positions, and how far each node is from its own
    const quietSince = this.quietSince;
    for (let i = 0; i < nN; i++) {
      const n = aN[i], c = compOf[n];
      if (c < 0) continue;
      nNodes[c]++;
      const j = 3 * n;
      const fixed = clamped[n];
      if (fixed) anchored[c] = 1;
      const m = fixed ? 0 : mass[n];
      const vx = v[j], vy = v[j + 1], vz = v[j + 2];
      M[c] += m;
      P[3 * c] += m * vx; P[3 * c + 1] += m * vy; P[3 * c + 2] += m * vz;
      const mm = mass[n];
      MX[c] += mm;
      X[3 * c] += mm * x[j]; X[3 * c + 1] += mm * x[j + 1]; X[3 * c + 2] += mm * x[j + 2];
      if (condense) continue;
      KE[c] += 0.5 * m * (vx * vx + vy * vy + vz * vz);
      const ax = xRef[j], ay = xRef[j + 1], az = xRef[j + 2];
      XR[3 * c] += mm * ax; XR[3 * c + 1] += mm * ay; XR[3 * c + 2] += mm * az;
      const ex = x[j] - ax, ey = x[j + 1] - ay, ez = x[j + 2] - az;
      D2[c] += m * (ex * ex + ey * ey + ez * ez);
      const rt = refTime[n];
      if (rt < refMin[c]) refMin[c] = rt;
      if (rt > refMax[c]) refMax[c] = rt;
      if (dev[n] > worst[c]) worst[c] = dev[n];
      if (quietSince[n] > latest[c]) latest[c] = quietSince[n];
      for (let k = 0; k < nMoving; k++) {
        const ball = moving[k];
        const dx = x[j] - ball.pos[0], dy = x[j + 1] - ball.pos[1], dz = x[j + 2] - ball.pos[2];
        const reach = ball.radius + 0.004;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 >= reach * reach) continue;
        const closing = ball.vel[0] * dx + ball.vel[1] * dy + ball.vel[2] * dz;
        if (ball.pushing || (closing > 0 && closing * closing > nearSpeed * nearSpeed * d2)) near[c] = 1;
      }
    }
    for (let c = 0; c < nc; c++) {
      const im = MX[c] > 0 ? 1 / MX[c] : 0;
      X[3 * c] *= im; X[3 * c + 1] *= im; X[3 * c + 2] *= im;
      XR[3 * c] *= im; XR[3 * c + 1] *= im; XR[3 * c + 2] *= im;
    }
    // pass 2: angular momentum and inertia about the centre of mass, and the
    // moments that relate the piece to its reference shape (free pieces)
    for (let i = 0; i < nN; i++) {
      const n = aN[i], c = compOf[n];
      if (c < 0 || anchored[c]) continue;
      const j = 3 * n, m = mass[n];
      const rx = x[j] - X[3 * c], ry = x[j + 1] - X[3 * c + 1], rz = x[j + 2] - X[3 * c + 2];
      const vx = v[j], vy = v[j + 1], vz = v[j + 2];
      L[3 * c] += m * (ry * vz - rz * vy);
      L[3 * c + 1] += m * (rz * vx - rx * vz);
      L[3 * c + 2] += m * (rx * vy - ry * vx);
      const o = 6 * c;
      I[o] += m * (ry * ry + rz * rz); I[o + 1] += m * (rx * rx + rz * rz); I[o + 2] += m * (rx * rx + ry * ry);
      I[o + 3] -= m * rx * ry; I[o + 4] -= m * ry * rz; I[o + 5] -= m * rz * rx;
      if (condense) continue;
      const ax = xRef[j] - XR[3 * c], ay = xRef[j + 1] - XR[3 * c + 1], az = xRef[j + 2] - XR[3 * c + 2];
      const h = 9 * c;
      H[h] += m * rx * ax; H[h + 1] += m * rx * ay; H[h + 2] += m * rx * az;
      H[h + 3] += m * ry * ax; H[h + 4] += m * ry * ay; H[h + 5] += m * ry * az;
      H[h + 6] += m * rz * ax; H[h + 7] += m * rz * ay; H[h + 8] += m * rz * az;
      S[2 * c] += m * (rx * rx + ry * ry + rz * rz); S[2 * c + 1] += m * (ax * ax + ay * ay + az * az);
    }
    for (let i = 0; i < nT; i++) nTets[compOf[tet[aT[i] << 2]]]++;

    // --- per piece: rigid part of the motion, calm test, settling strength ---
    const calmSpeed2 = this.calmSpeed * this.calmSpeed;
    const calmDist2 = calmSpeed2 * this.calmTime * this.calmTime;
    const creepDist2 = Math.max(calmDist2, this.creepSpeed * this.creepSpeed * this.calmTime * this.calmTime);
    const creepStart = this.settleDelay + this.settleRamp + this.creepTime;
    const inv = this._tmp;
    for (let c = 0; c < nc; c++) {
      if (condense) {
        // Preserve the impulse even if the newly split pieces are moving.
        calmNow[c]=1; renew[c]=0; damp[c]=0;
        continue;
      }
      let res2;   // mean square speed of the non-rigid part of the motion
      if (anchored[c]) {
        res2 = M[c] > 0 ? (2 * KE[c]) / M[c] : 0;
        omega[3 * c] = omega[3 * c + 1] = omega[3 * c + 2] = 0;
      } else {
        const o = 6 * c;
        let wx = 0, wy = 0, wz = 0;
        if (invertSym3(I[o], I[o + 1], I[o + 2], I[o + 3], I[o + 4], I[o + 5], inv)) {
          const lx = L[3 * c], ly = L[3 * c + 1], lz = L[3 * c + 2];
          wx = inv[0] * lx + inv[1] * ly + inv[2] * lz;
          wy = inv[3] * lx + inv[4] * ly + inv[5] * lz;
          wz = inv[6] * lx + inv[7] * ly + inv[8] * lz;
        }
        omega[3 * c] = wx; omega[3 * c + 1] = wy; omega[3 * c + 2] = wz;
        const m = M[c];
        const keRigid = m > 0
          ? 0.5 * (P[3 * c] * P[3 * c] + P[3 * c + 1] * P[3 * c + 1] + P[3 * c + 2] * P[3 * c + 2]) / m
            + 0.5 * (wx * L[3 * c] + wy * L[3 * c + 1] + wz * L[3 * c + 2])
          : 0;
        res2 = m > 0 ? Math.max(0, 2 * (KE[c] - keRigid) / m) : 0;
      }
      // Calm: undisturbed for calmTime, and in all that time never further
      // than calmSpeed * calmTime from the shape it had at the start of it.
      // Otherwise the piece gets a fresh reference shape and is judged again
      // when that one is old enough. (Looking at every scan, not just at the
      // two ends, matters: a plate can flex and be back after one period.)
      // The stability controller varies the length of each step. Measure
      // settling in physical seconds, independent of the scan count.
      if (near[c] || latest[c] === Infinity) latest[c] = now;
      const quietTime = now - latest[c];
      const steady = quietTime > 0 && refMin[c] === refMax[c];
      const done = steady && now - refMin[c] >= this.calmTime;
      let isCalm = false;
      if (force) isCalm = !near[c] && res2 < calmSpeed2;
      else if (steady) {
        const d2 = anchored[c] ? (M[c] > 0 ? D2[c] / M[c] : 0) : shapeChange2(H, 9 * c, S[2 * c], S[2 * c + 1], M[c], this._vals, this._R);
        if (d2 > worst[c]) worst[c] = d2;
        isCalm = done && worst[c] < (quietTime >= creepStart ? creepDist2 : calmDist2);
      }
      calmNow[c] = isCalm ? 1 : 0;
      renew[c] = (!steady || done) ? 1 : 0;
      const ramp = this.settleRamp > 0
        ? Math.min(1, Math.max(0, (quietTime - this.settleDelay) / this.settleRamp))
        : (quietTime > this.settleDelay ? 1 : 0);
      damp[c] = 1 - Math.exp(-this.settleRate * ramp * elapsed);
    }
    for (let i = 0; i < nN; i++) {
      const n = aN[i], c = compOf[n];
      if (c < 0) continue;
      quietSince[n] = latest[c];
      if (renew[c]) {
        const j = 3 * n;
        xRef[j] = x[j]; xRef[j + 1] = x[j + 1]; xRef[j + 2] = x[j + 2];
        refTime[n] = now;
        dev[n] = 0;
      } else dev[n] = worst[c];
    }
    let nFreeze = 0;
    if (this.rigidEnabled) {
      for (let c = 0; c < nc; c++) {
        if (nTets[c] === 0) continue;
        const crumb = !anchored[c] && nTets[c] <= this.crumbTets && !near[c];
        if (crumb || calmNow[c]) { freeze[c] = 1; nFreeze++; }
      }
    }

    if (nFreeze > 0) {
      // bucket nodes and tets by component
      const start = C.start, tstart = C.tstart, fill = C.fill;
      let acc = 0;
      for (let c = 0; c < nc; c++) { start[c] = acc; acc += nNodes[c]; }
      for (let c = 0; c < nc; c++) fill[c] = start[c];
      const order = this.order;
      for (let i = 0; i < nN; i++) { const n = aN[i], c = compOf[n]; if (c >= 0) order[fill[c]++] = n; }
      acc = 0;
      for (let c = 0; c < nc; c++) { tstart[c] = acc; acc += nTets[c]; }
      for (let c = 0; c < nc; c++) fill[c] = tstart[c];
      const tetOrder = this.tetOrder;
      for (let i = 0; i < nT; i++) { const t = aT[i]; tetOrder[fill[compOf[tet[t << 2]]]++] = t; }

      for (let c = 0; c < nc; c++) {
        if (!freeze[c]) continue;
        this._freeze(c, C, order.subarray(start[c], start[c] + nNodes[c]), tetOrder.subarray(tstart[c], tstart[c] + nTets[c]));
      }

      // rebuild the active element list
      let kt = 0;
      for (let i = 0; i < nT; i++) {
        const t = aT[i];
        if (freeze[compOf[tet[t << 2]]]) { w.tetActive[t] = 0; continue; }
        aT[kt++] = t;
      }
      w.nActiveTets = kt;
      this.epoch++;
    }

    // rebuild the active node list; settle what stays deformable
    let kn = 0;
    const grav = w.nodeGrav;
    for (let i = 0; i < nN; i++) {
      const n = aN[i], c = compOf[n];
      if (c < 0 || freeze[c]) { w.nodeActive[n] = 0; continue; }
      aN[kn++] = n;
      grav[n] = anchored[c] ? (w.bodies[w.nodeBody[n]].gravityWhenAnchored ? 1 : 0) : 1;
      const k = damp[c];
      if (k > 0) {
        const j = 3 * n;
        if (anchored[c]) {
          const s = 1 - k;
          v[j] *= s; v[j + 1] *= s; v[j + 2] *= s;
        } else {
          const im = 1 / M[c];
          const rx = x[j] - X[3 * c], ry = x[j + 1] - X[3 * c + 1], rz = x[j + 2] - X[3 * c + 2];
          const ox = omega[3 * c], oy = omega[3 * c + 1], oz = omega[3 * c + 2];
          const ux = P[3 * c] * im + oy * rz - oz * ry;
          const uy = P[3 * c + 1] * im + oz * rx - ox * rz;
          const uz = P[3 * c + 2] * im + ox * ry - oy * rx;
          v[j] -= k * (v[j] - ux); v[j + 1] -= k * (v[j + 1] - uy); v[j + 2] -= k * (v[j + 2] - uz);
        }
      }
    }
    w.nActiveNodes = kn;
    this.nPieces = nc - nFreeze;
  }

  _components(nc) {
    if (this._c && this._c.cap >= nc) return this._c;
    const cap = Math.max(64, nc * 2);
    this._c = {
      cap,
      M: new Float64Array(cap), MX: new Float64Array(cap), KE: new Float64Array(cap),
      P: new Float64Array(3 * cap), X: new Float64Array(3 * cap), L: new Float64Array(3 * cap),
      I: new Float64Array(6 * cap), omega: new Float64Array(3 * cap), damp: new Float64Array(cap),
      XR: new Float64Array(3 * cap), H: new Float64Array(9 * cap), S: new Float64Array(2 * cap), D2: new Float64Array(cap),
      worst: new Float64Array(cap),
      refMin: new Float64Array(cap), refMax: new Float64Array(cap),
      anchored: new Uint8Array(cap), near: new Uint8Array(cap),
      latest: new Float64Array(cap),
      calmNow: new Uint8Array(cap), freeze: new Uint8Array(cap), renew: new Uint8Array(cap),
      nNodes: new Int32Array(cap), nTets: new Int32Array(cap),
      start: new Int32Array(cap), tstart: new Int32Array(cap), fill: new Int32Array(cap),
    };
    return this._c;
  }

  /** Turn deformable piece c into a rigid (or, if anchored, static) body. */
  _freeze(c, C, nodes, tets) {
    const w = this.w;
    const fixed = C.anchored[c] === 1;
    const nn = nodes.length;
    const b = {
      id: -1,
      fixed,
      asleep: false,
      synced: true,
      nodes: Int32Array.from(nodes),
      tets: Int32Array.from(tets),
      r0: new Float64Array(3 * nn),
      mass: 0,
      com: new Float64Array(3),
      vel: new Float64Array(3),
      q: Float64Array.from([1, 0, 0, 0]),
      L: new Float64Array(3),           // angular momentum about the centre of mass, world frame
      omega: new Float64Array(3),       // angular velocity, world frame
      invI: new Float64Array(3),        // inverse principal moments of inertia
      Iw: new Float64Array(9),          // inverse inertia tensor in the world frame
      radius: 0,
      rest: 0,
      air: 1,
      body: w.nodeBody[nodes[0]],
      contact: false,
      femOffset: this.rigidClock,
      minZ: Infinity, maxZ: -Infinity,
    };
    const x = w.x, v = w.v;
    let mass = 0;
    for (let i = 0; i < nn; i++) mass += w.mass[nodes[i]];
    b.mass = mass;
    b.com[0] = C.X[3 * c]; b.com[1] = C.X[3 * c + 1]; b.com[2] = C.X[3 * c + 2];
    const id = this.freeSlots.length ? this.freeSlots.pop() : this.rigids.length;
    b.id = id;
    // The body frame of a free piece is its principal axes: V holds them as
    // columns, so r_body = V^T r_world and the orientation starts out as V.
    const V = this._R;
    V[0] = 1; V[1] = 0; V[2] = 0; V[3] = 0; V[4] = 1; V[5] = 0; V[6] = 0; V[7] = 0; V[8] = 1;
    if (!fixed) {
      const o = 6 * c;
      this._setAxes(b, C.I[o], C.I[o + 1], C.I[o + 2], C.I[o + 3], C.I[o + 4], C.I[o + 5]);
    }
    let r2max = 0;
    for (let i = 0; i < nn; i++) {
      const n = nodes[i], j = 3 * n;
      const rx = x[j] - b.com[0], ry = x[j + 1] - b.com[1], rz = x[j + 2] - b.com[2];
      if (fixed) {
        if (x[j + 2] < b.minZ) b.minZ = x[j + 2];
        if (x[j + 2] > b.maxZ) b.maxZ = x[j + 2];
      }
      b.r0[3 * i] = V[0] * rx + V[3] * ry + V[6] * rz;
      b.r0[3 * i + 1] = V[1] * rx + V[4] * ry + V[7] * rz;
      b.r0[3 * i + 2] = V[2] * rx + V[5] * ry + V[8] * rz;
      const r2 = rx * rx + ry * ry + rz * rz;
      if (r2 > r2max) r2max = r2;
      v[j] = 0; v[j + 1] = 0; v[j + 2] = 0;
      w.f[j] = 0; w.f[j + 1] = 0; w.f[j + 2] = 0;
      this.nodeRigid[n] = id;
    }
    b.radius = Math.sqrt(r2max);
    if (!fixed) {
      const m = C.M[c];
      b.vel[0] = C.P[3 * c] / m; b.vel[1] = C.P[3 * c + 1] / m; b.vel[2] = C.P[3 * c + 2] / m;
      b.L[0] = C.L[3 * c]; b.L[1] = C.L[3 * c + 1]; b.L[2] = C.L[3 * c + 2];
      this._updateOmega(b);
      this._limitSpin(b);
    }
    this.rigids[id] = b;
    if (fixed) this.nStatic++; else this.nRigid++;
    this.freezes++;
    return b;
  }

  _setAxes(b, xx, yy, zz, xy, yz, zx) {
    const vals = this._vals, V = this._R;
    principalAxes(xx, yy, zz, xy, yz, zx, vals, V);
    const floor = 1e-9 * (vals[0] + vals[1] + vals[2]);
    for (let k = 0; k < 3; k++) b.invI[k] = vals[k] > floor ? 1 / vals[k] : 0;
    quatFromMatrix(V, b.q);
  }

  /** Tighten bounds and restore the principal frame after shape recovery. */
  refreshShape(b) {
    const { x, mass } = this.w, { nodes, com, r0 } = b;
    if (!b.fixed) this._sync(b);
    b.minZ = Infinity; b.maxZ = -Infinity;
    let r2 = 0, xx = 0, yy = 0, zz = 0, xy = 0, yz = 0, zx = 0;
    for (const n of nodes) {
      const j = 3 * n;
      const u = x[j] - com[0], v = x[j + 1] - com[1], w = x[j + 2] - com[2];
      r2 = Math.max(r2, u*u + v*v + w*w);
      if (b.fixed) {
        b.minZ = Math.min(b.minZ, x[j + 2]); b.maxZ = Math.max(b.maxZ, x[j + 2]);
        continue;
      }
      const m = mass[n];
      xx += m*(v*v + w*w); yy += m*(u*u + w*w); zz += m*(u*u + v*v);
      xy -= m*u*v; yz -= m*v*w; zx -= m*w*u;
    }
    b.radius = Math.sqrt(r2);
    if (b.fixed) return;

    // Express the same world positions in the new basis. World angular
    // momentum is unchanged, so the new inertia determines the spin.
    this._setAxes(b, xx, yy, zz, xy, yz, zx);
    const V = this._R;
    for (let i = 0; i < nodes.length; i++) {
      const j = 3 * nodes[i];
      const u = x[j] - com[0], v = x[j + 1] - com[1], w = x[j + 2] - com[2];
      r0[3*i]     = V[0]*u + V[3]*v + V[6]*w;
      r0[3*i + 1] = V[1]*u + V[4]*v + V[7]*w;
      r0[3*i + 2] = V[2]*u + V[5]*v + V[8]*w;
    }
    this._updateOmega(b);
  }

  /** Give a rigid piece back to the finite-element solver. */
  thaw(b) {
    const w = this.w;
    if (!b.synced) this._sync(b);
    this._clear(b);
    const x = w.x, v = w.v;
    const nodes = b.nodes, tets = b.tets;
    const ox = b.omega[0], oy = b.omega[1], oz = b.omega[2];
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i], j = 3 * n;
      if (b.fixed || w.clamped[n]) { v[j] = 0; v[j + 1] = 0; v[j + 2] = 0; }
      else {
        const rx = x[j] - b.com[0], ry = x[j + 1] - b.com[1], rz = x[j + 2] - b.com[2];
        v[j] = b.vel[0] + oy * rz - oz * ry;
        v[j + 1] = b.vel[1] + oz * rx - ox * rz;
        v[j + 2] = b.vel[2] + ox * ry - oy * rx;
      }
      this.nodeRigid[n] = -1;
      this.quietSince[n] = Infinity;
      this.xRef[j] = x[j]; this.xRef[j + 1] = x[j + 1]; this.xRef[j + 2] = x[j + 2];
      this.refTime[n] = w.time;
      this.dev[n] = 0;
      w.nodeActive[n] = 1;
      w.nodeGrav[n] = b.fixed ? (w.bodies[w.nodeBody[n]].gravityWhenAnchored ? 1 : 0) : 1;
      w.activeNodes[w.nActiveNodes++] = n;
    }
    if (!w.nActiveTets) {
      this.lastScanTime = w.time;
      this.sinceScan = 0;
    }
    for (let i = 0; i < tets.length; i++) {
      const t = tets[i];
      w.tetActive[t] = 1;
      w.rateStep[t] = -1;  // restart the strain rate from the rigid velocities
      w.activeTets[w.nActiveTets++] = t;
    }
    this.rigids[b.id] = null;
    this.freeSlots.push(b.id);
    if (b.fixed) this.nStatic--; else this.nRigid--;
    this.nPieces++;   // this piece remains connected until the next fracture
    this.thaws++;
    this.epoch++;
    this._setDt();
  }

  /**
   * Take a rigid piece out of the floor and out of the balls before it is
   * handed to the finite elements.
   *
   * A rigid step is some fifty times longer than a finite-element step, so a
   * piece that meets the floor or a ball at speed is found a few millimetres
   * inside it. Rigid contact undoes that by moving the whole piece. The
   * finite elements would instead snap just the offending nodes back to the
   * surface in a single step, and straining an element that far stores far
   * more elastic energy than the piece arrived with: it would burst.
   */
  _clear(b) {
    const w = this.w, x = w.x, nodes = b.nodes, gy = w.groundY;
    const nn = nodes.length;
    let low = Infinity;
    for (let i = 0; i < nn; i++) { const y = x[3 * nodes[i] + 1]; if (y < low) low = y; }
    if (!b.fixed && low < gy) {
      const up = gy - low;
      b.com[1] += up;
      for (let i = 0; i < nn; i++) x[3 * nodes[i] + 1] += up;
      low = gy;
      // it picked up speed while falling those last millimetres: take that back
      if (b.vel[1] < 0) b.vel[1] = -Math.sqrt(Math.max(0, b.vel[1] * b.vel[1] - 2 * w.gravity * up));
    }
    for (const ball of w.balls) {
      if (!ball.live) continue;
      const R = ball.radius, p = ball.pos;
      const cx = b.com[0] - p[0], cy = b.com[1] - p[1], cz = b.com[2] - p[2];
      const reach = b.radius + R;
      if (cx * cx + cy * cy + cz * cz > reach * reach) continue;
      for (let iter = 0; iter < 4; iter++) {
        let deepest = -1, dmin = R * R;
        for (let i = 0; i < nn; i++) {
          const j = 3 * nodes[i];
          const dx = x[j] - p[0], dy = x[j + 1] - p[1], dz = x[j + 2] - p[2];
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < dmin) { dmin = d2; deepest = j; }
        }
        if (deepest < 0) break;
        const d = Math.sqrt(dmin) || 1e-9;
        const nx = (x[deepest] - p[0]) / d, ny = (x[deepest + 1] - p[1]) / d, nz = (x[deepest + 2] - p[2]) / d;
        const pen = R - d;
        // the piece gives way (a heavy one only by its share) as far as the
        // floor lets it; the ball does the rest
        let s = b.fixed ? 0 : (b.mass < ball.mass ? pen : pen * ball.mass / (b.mass + ball.mass));
        if (s > 0 && ny < 0) s = Math.min(s, Math.max(0, low - gy) / -ny);
        if (s > 0) {
          const sx = s * nx, sy = s * ny, sz = s * nz;
          b.com[0] += sx; b.com[1] += sy; b.com[2] += sz;
          for (let i = 0; i < nn; i++) { const j = 3 * nodes[i]; x[j] += sx; x[j + 1] += sy; x[j + 2] += sz; }
          low += sy;
          // a piece that is lifted pays for the height with its motion
          if (sy > 0) {
            const ke = 0.5 * b.mass * (b.vel[0] * b.vel[0] + b.vel[1] * b.vel[1] + b.vel[2] * b.vel[2])
              + 0.5 * (b.omega[0] * b.L[0] + b.omega[1] * b.L[1] + b.omega[2] * b.L[2]);
            if (ke > 0) {
              const k = Math.sqrt(Math.max(0, 1 - b.mass * w.gravity * sy / ke));
              b.vel[0] *= k; b.vel[1] *= k; b.vel[2] *= k;
              b.L[0] *= k; b.L[1] *= k; b.L[2] *= k;
              b.omega[0] *= k; b.omega[1] *= k; b.omega[2] *= k;
            }
          }
        }
        const rest = pen - s;
        if (rest > 0) {
          p[0] -= rest * nx; p[1] -= rest * ny; p[2] -= rest * nz;
          // a ball that is lifted pays for the height with its speed
          const v = ball.vel, v2 = v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
          const climb = -rest * ny;
          if (climb > 0 && v2 > 0) {
            const k = Math.sqrt(Math.max(0, 1 - 2 * w.gravity * climb / v2));
            v[0] *= k; v[1] *= k; v[2] *= k;
          }
        }
        if (pen < 1e-9) break;
      }
    }
  }

  /** Thaw everything (used by tests and by the "all deformable" option). */
  thawAll() {
    for (let i = 0; i < this.rigids.length; i++) if (this.rigids[i] !== null) this.thaw(this.rigids[i]);
  }

  // ------------------------------------------------------------------
  // rigid body dynamics
  // ------------------------------------------------------------------

  _rotation(b, R) {
    const q = b.q, qw = q[0], qx = q[1], qy = q[2], qz = q[3];
    R[0] = 1 - 2 * (qy * qy + qz * qz); R[1] = 2 * (qx * qy - qw * qz); R[2] = 2 * (qx * qz + qw * qy);
    R[3] = 2 * (qx * qy + qw * qz); R[4] = 1 - 2 * (qx * qx + qz * qz); R[5] = 2 * (qy * qz - qw * qx);
    R[6] = 2 * (qx * qz - qw * qy); R[7] = 2 * (qy * qz + qw * qx); R[8] = 1 - 2 * (qx * qx + qy * qy);
  }

  /** World inverse inertia Iw = R diag(invI) R^T and omega = Iw L. */
  _updateOmega(b) {
    const R = this._R, a = b.invI, W = b.Iw;
    this._rotation(b, R);
    const a0 = a[0], a1 = a[1], a2 = a[2];
    W[0] = a0 * R[0] * R[0] + a1 * R[1] * R[1] + a2 * R[2] * R[2];
    W[4] = a0 * R[3] * R[3] + a1 * R[4] * R[4] + a2 * R[5] * R[5];
    W[8] = a0 * R[6] * R[6] + a1 * R[7] * R[7] + a2 * R[8] * R[8];
    W[1] = W[3] = a0 * R[0] * R[3] + a1 * R[1] * R[4] + a2 * R[2] * R[5];
    W[2] = W[6] = a0 * R[0] * R[6] + a1 * R[1] * R[7] + a2 * R[2] * R[8];
    W[5] = W[7] = a0 * R[3] * R[6] + a1 * R[4] * R[7] + a2 * R[5] * R[8];
    const L = b.L;
    b.omega[0] = W[0] * L[0] + W[1] * L[1] + W[2] * L[2];
    b.omega[1] = W[3] * L[0] + W[4] * L[1] + W[5] * L[2];
    b.omega[2] = W[6] * L[0] + W[7] * L[1] + W[8] * L[2];
  }

  /**
   * Torque-free rotation over dt with the angular momentum L held fixed in
   * the world frame. The kinetic energy is a sum of three terms, one per
   * principal axis, and the motion under each term alone is a plain rotation
   * about that body axis at the rate (L . axis) / I. Composing those exact
   * rotations symmetrically (1-2-3-2-1) is second-order accurate, stable for
   * any step, conserves L exactly and does not drift in energy.
   */
  _rotate(b, dt) {
    const q = b.q, L = b.L, a = b.invI;
    const h = 0.5 * dt;
    spinAbout(q, L, 0, h * a[0]);
    spinAbout(q, L, 1, h * a[1]);
    spinAbout(q, L, 2, dt * a[2]);
    spinAbout(q, L, 1, h * a[1]);
    spinAbout(q, L, 0, h * a[0]);
    const s = 1 / Math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
    q[0] *= s; q[1] *= s; q[2] *= s; q[3] *= s;
  }

  /**
   * Spin limiter. Crumbs leave a crushed zone, or skid off the floor, with
   * spins of hundreds of rad/s. Drawn at 60 frames a second that is not a
   * blur but a flicker, so the angular momentum of anything turning faster
   * than `maxSpin` is scaled down. Only ever removes energy.
   */
  _limitSpin(b) {
    const o = b.omega;
    const s2 = o[0] * o[0] + o[1] * o[1] + o[2] * o[2];
    const max = this.maxSpin;
    if (s2 <= max * max) return;
    const s = max / Math.sqrt(s2);
    o[0] *= s; o[1] *= s; o[2] *= s;
    b.L[0] *= s; b.L[1] *= s; b.L[2] *= s;
  }

  _sync(b) {
    const w = this.w, x = w.x, R = this._R;
    this._rotation(b, R);
    const r0 = b.r0, nodes = b.nodes;
    const cx = b.com[0], cy = b.com[1], cz = b.com[2];
    for (let i = 0; i < nodes.length; i++) {
      const j = 3 * nodes[i];
      const ax = r0[3 * i], ay = r0[3 * i + 1], az = r0[3 * i + 2];
      x[j] = cx + R[0] * ax + R[1] * ay + R[2] * az;
      x[j + 1] = cy + R[3] * ax + R[4] * ay + R[5] * az;
      x[j + 2] = cz + R[6] * ax + R[7] * ay + R[8] * az;
    }
    b.synced = true;
  }

  // The specimen turns in the room, but the square support stays aligned
  // with the room. Transform its contact points back to the stand axes.
  set pedestalYaw(angle) {
    this._pedestalYaw = angle;
    this._standCos = Math.cos(angle);
    this._standSin = Math.sin(angle);
  }

  get pedestalYaw() { return this._pedestalYaw; }

  _outsideStand(x, z, half) {
    const c = this._standCos, s = this._standSin;
    return Math.abs(c*x + s*z) > half || Math.abs(c*z - s*x) > half;
  }

  _stepRigid(b, dt) {
    const w = this.w, oldY = b.com[1];
    b.vel[1] -= w.gravity * dt;
    b.com[0] += b.vel[0] * dt; b.com[1] += b.vel[1] * dt; b.com[2] += b.vel[2] * dt;
    // The gallery stand has a one-sided top. Save the old orientation
    // only when the bounding sphere could be crossing it from above.
    let half = this.pedestalHalf;
    if (half) {
      if (oldY < 0 || b.com[1] >= b.radius ||
          this._outsideStand(b.com[0], b.com[2], half + b.radius)) half = 0;
      else this._rotation(b, this._tmp);
    }
    this._rotate(b, dt);
    this._updateOmega(b);          // inertia and angular velocity for the new orientation
    b.synced = false;
    b.contact = false;
    if (half || b.com[1] - b.radius < w.groundY) {
      if (this._groundContact(b, dt, this._R, half, oldY)) return;   // thawed
    }
    if (this.roomBounds) this._roomContacts(b, this._R);
    this._limitSpin(b);

    // Rest detection. Resting contact resolved by impulses chatters by a few
    // mm/s, so "on the floor" means "touched it within the last 30 ms".
    b.air = b.contact ? 0 : b.air + dt;
    if (b.air < 0.03) {
      const speed2 = b.vel[0] * b.vel[0] + b.vel[1] * b.vel[1] + b.vel[2] * b.vel[2]
        + b.radius * b.radius * (b.omega[0] * b.omega[0] + b.omega[1] * b.omega[1] + b.omega[2] * b.omega[2]);
      if (speed2 < this.sleepSpeed2) {
        b.rest += dt;
        if (b.rest > 0.12) { b.asleep = true; b.vel.fill(0); b.L.fill(0); b.omega.fill(0); }
      } else b.rest = 0;
    } else b.rest = 0;
  }

  // Cull by the bounding sphere, then test just the nearest wall of
  // each opposing pair. Contact normals point outwards in specimen space.
  _roomContacts(b, R) {
    const room = this.roomBounds, c = this._standCos, s = this._standSin;
    const x = room.x + c*b.com[0] + s*b.com[2], z = room.z - s*b.com[0] + c*b.com[2];
    const dx = room.width/2 - Math.abs(x), dz = room.depth/2 - Math.abs(z);
    const dy = room.height - room.y - b.com[1];
    if (dx < b.radius) this._wallContact(b, R, dx, x < 0 ? -c : c, 0, x < 0 ? -s : s);
    if (dz < b.radius) this._wallContact(b, R, dz, z < 0 ? s : -s, 0, z < 0 ? -c : c);
    if (dy < b.radius) this._wallContact(b, R, dy, 0, 1, 0);
  }

  _wallContact(b, R, gap, nx, ny, nz) {
    // Project onto the plane normal in body coordinates. One impulse at
    // the mean contact point lets an off-centre collision turn the piece.
    const ax = R[0]*nx + R[3]*ny + R[6]*nz, ay = R[1]*nx + R[4]*ny + R[7]*nz;
    const az = R[2]*nx + R[5]*ny + R[8]*nz, r = b.r0;
    let u = 0, v = 0, w = 0, count = 0, depth = 0;
    for (let i = 0; i < r.length; i += 3) {
      const pen = ax*r[i] + ay*r[i+1] + az*r[i+2] - gap;
      if (pen <= 0) continue;
      depth = Math.max(depth, pen);
      u += r[i]; v += r[i+1]; w += r[i+2]; count++;
    }
    if (!count) return;
    b.com[0] -= depth*nx; b.com[1] -= depth*ny; b.com[2] -= depth*nz;
    const rx = (R[0]*u + R[1]*v + R[2]*w)/count;
    const ry = (R[3]*u + R[4]*v + R[5]*w)/count;
    const rz = (R[6]*u + R[7]*v + R[8]*w)/count;
    const o = b.omega, vel = b.vel;
    const vn = (vel[0] + o[1]*rz - o[2]*ry)*nx + (vel[1] + o[2]*rx - o[0]*rz)*ny
      + (vel[2] + o[0]*ry - o[1]*rx)*nz;
    if (vn <= 0) return;
    const e = vn > .6 ? this.w.groundRestitution : 0;
    const j = -(1 + e)*vn / this._invEffMass(b, rx, ry, rz, nx, ny, nz);
    this._impulse(b, rx, ry, rz, j*nx, j*ny, j*nz);
  }

  /** Apply impulse J at world offset r from the centre of mass. */
  _impulse(b, rx, ry, rz, jx, jy, jz) {
    const im = 1 / b.mass;
    b.vel[0] += jx * im; b.vel[1] += jy * im; b.vel[2] += jz * im;
    const L = b.L, W = b.Iw;
    L[0] += ry * jz - rz * jy; L[1] += rz * jx - rx * jz; L[2] += rx * jy - ry * jx;
    b.omega[0] = W[0] * L[0] + W[1] * L[1] + W[2] * L[2];
    b.omega[1] = W[3] * L[0] + W[4] * L[1] + W[5] * L[2];
    b.omega[2] = W[6] * L[0] + W[7] * L[1] + W[8] * L[2];
  }

  /** 1 / effective mass of body b for an impulse along unit n at offset r. */
  _invEffMass(b, rx, ry, rz, nx, ny, nz) {
    const W = b.Iw;
    const cx = ry * nz - rz * ny, cy = rz * nx - rx * nz, cz = rx * ny - ry * nx;   // r x n
    const ax = W[0] * cx + W[1] * cy + W[2] * cz, ay = W[3] * cx + W[4] * cy + W[5] * cz, az = W[6] * cx + W[7] * cy + W[8] * cz;
    // ((Iw (r x n)) x r) . n
    return 1 / b.mass + (ay * rz - az * ry) * nx + (az * rx - ax * rz) * ny + (ax * ry - ay * rx) * nz;
  }

  /** Returns true if the piece was handed back to the finite elements. */
  _groundContact(b, dt, R, half, oldY) {
    const w = this.w, gy = half ? 0 : w.groundY;
    const r = b.r0, cx = b.com[0], cy = b.com[1], cz = b.com[2];
    // Positions, orientation and inertia stay fixed during the impulse
    // iterations. Gather only the penetrating nodes, in the original order.
    if (this._floor.length < 4 * b.nodes.length) this._floor = new Float64Array(4 * b.nodes.length);
    const floor = this._floor, W = b.Iw, im = 1 / b.mass;
    const canThaw = b.tets.length >= this.minLandTets && this.rigidEnabled;
    let end = 0, maxPen = 0;
    // Reuse the rotation just computed by _updateOmega. Only the vertical
    // coordinate is needed to reject a corner, so leave world positions lazy.
    for (let i = 0; i < r.length; i += 3) {
      const ax = r[i], ay = r[i + 1], az = r[i + 2];
      const y = cy + R[3] * ax + R[4] * ay + R[5] * az;
      let pen = gy - y;
      if (pen <= 0) continue;
      // Form offsets from the same rounded coordinates as _sync.
      const x = cx + R[0] * ax + R[1] * ay + R[2] * az;
      const z = cz + R[6] * ax + R[7] * ay + R[8] * az;
      if (half) {
        // An overhanging corner may already be below the top when it
        // swings back inside the footprint. Only catch downward crossings.
        const P = this._tmp;
        const before = oldY + P[3] * ax + P[4] * ay + P[5] * az;
        if (before < -1e-8 || this._outsideStand(x, z, half)) {
          pen = w.groundY - y;
          if (pen <= 0) continue;
        }
      }
      if (pen > maxPen) maxPen = pen;
      const rx = x - cx, rz = z - cz;
      if (canThaw && b.vel[1] + b.omega[2] * rx - b.omega[0] * rz < -this.wakeGroundSpeed) {
        // thaw() clears the whole piece before returning it to the FEM.
        b.contact = true;
        this.thaw(b);
        return true;
      }
      floor[end++] = rx; floor[end++] = y - cy; floor[end++] = rz;
      // _invEffMass with n = (0, 1, 0) and r x n = (-rz, 0, rx).
      floor[end++] = im + ((W[8] * rx - W[6] * rz) * rx - (W[2] * rx - W[0] * rz) * rz);
    }
    if (!end) return false;
    b.contact = true;
    floorImpulses(b, floor, end, w.groundFriction, w.groundRestitution);
    // push out of the floor and bleed off a little spin so piles settle
    b.com[1] += maxPen;
    const damp = Math.max(0, 1 - 3 * dt);
    b.L[0] *= damp; b.L[1] *= damp; b.L[2] *= damp;
    b.omega[0] *= damp; b.omega[1] *= damp; b.omega[2] *= damp;
    return false;
  }

  /**
   * A ball is within reach of the frozen, anchored piece b. A ball that is
   * really arriving thaws it (returns true); one that is merely rolling or
   * resting against it is held off as if the piece were immovable.
   */
  _ballVsStatic(b, ball, margin) {
    const x = this.w.x, nodes = b.nodes;
    const R = ball.radius, px = ball.pos[0], py = ball.pos[1], pz = ball.pos[2];
    // The bounding sphere of a thin plate reaches far along the line of
    // fire. Exclude that empty space before inspecting every plate node.
    const reach = R + margin;
    if (pz - reach > b.maxZ || pz + reach < b.minZ) return false;
    let dmin = Infinity, nearest = -1;
    for (let i = 0; i < nodes.length; i++) {
      const j = 3 * nodes[i];
      const dx = x[j] - px, dy = x[j + 1] - py, dz = x[j + 2] - pz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < dmin) { dmin = d2; nearest = j; }
    }
    if (nearest < 0 || dmin > reach * reach) return false;
    const d = Math.sqrt(dmin) || 1e-9;
    const approach = (ball.vel[0] * (x[nearest] - px) + ball.vel[1] * (x[nearest + 1] - py) + ball.vel[2] * (x[nearest + 2] - pz)) / d;
    if (approach > this.wakeStaticSpeed) { this.thaw(b); return true; }
    if (dmin >= R * R) return false;
    for (let i = 0; i < nodes.length; i++) {
      const j = 3 * nodes[i];
      const dx = x[j] - ball.pos[0], dy = x[j + 1] - ball.pos[1], dz = x[j + 2] - ball.pos[2];
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 >= R * R || d2 < 1e-24) continue;
      const dd = Math.sqrt(d2), nx = dx / dd, ny = dy / dd, nz = dz / dd;
      const pen = R - dd;
      ball.pos[0] -= nx * pen; ball.pos[1] -= ny * pen; ball.pos[2] -= nz * pen;
      const vn = ball.vel[0] * nx + ball.vel[1] * ny + ball.vel[2] * nz;
      if (vn > 0) { ball.vel[0] -= vn * nx; ball.vel[1] -= vn * ny; ball.vel[2] -= vn * nz; }
      if (ny < -0.5) ball.held = true;
    }
    return false;
  }

  /** A ball is within reach of free rigid piece b. Returns true if b was thawed. */
  _ballVsRigid(b, ball) {
    const w = this.w, x = w.x, gy = w.groundY;
    if (!b.synced) this._sync(b);
    const nodes = b.nodes;
    const R = ball.radius;
    let deepest = -1, dmin = R * R;
    for (let i = 0; i < nodes.length; i++) {
      const j = 3 * nodes[i];
      const dx = x[j] - ball.pos[0], dy = x[j + 1] - ball.pos[1], dz = x[j + 2] - ball.pos[2];
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < dmin) { dmin = d2; deepest = j; }
    }
    if (deepest < 0) return false;

    const j = deepest;
    let nx = x[j] - ball.pos[0], ny = x[j + 1] - ball.pos[1], nz = x[j + 2] - ball.pos[2];
    const d = Math.sqrt(dmin) || 1e-9;
    nx /= d; ny /= d; nz /= d;
    const rx = x[j] - b.com[0], ry = x[j + 1] - b.com[1], rz = x[j + 2] - b.com[2];
    const ox = b.omega[0], oy = b.omega[1], oz = b.omega[2];
    const vx = b.vel[0] + oy * rz - oz * ry - ball.vel[0];
    const vy = b.vel[1] + oz * rx - ox * rz - ball.vel[1];
    const vz = b.vel[2] + ox * ry - oy * rx - ball.vel[2];
    const vn = vx * nx + vy * ny + vz * nz;
    if (-vn > this.wakeBallSpeed && b.tets.length >= this.minWakeTets && this.rigidEnabled) {
      this.thaw(b);
      return true;
    }
    const pen = R - d;
    // Overlap is undone by moving the bodies, which is not motion: nothing
    // pays for it. So it is limited to what the ball's own travel can have
    // caused in one step, plus a slow creep that recovers anything deeper.
    const speed2 = ball.vel[0] * ball.vel[0] + ball.vel[1] * ball.vel[1] + ball.vel[2] * ball.vel[2];
    const cap = (1.5 * Math.sqrt(speed2) + this.squeezeSpeed) * this._dt;
    const heavy = b.mass >= ball.mass;

    if (heavy) {
      // A piece at least as heavy as the ball is not a shard to be brushed
      // aside. Lying on the floor with the ball on top of it or against its
      // edge, the floor holds it, and to the ball it is as good as immovable:
      // the ball rests on it, rolls on it or bounces off it, and the piece is
      // not disturbed. The same goes for a sleeping piece that is leaned on.
      let held = false;
      if (b.asleep && vn > -0.05) {
        if (ny > 0) {
          // The sleeping piece leans on the ball. At rest together they are
          // left alone; if the ball is leaving, the piece has to wake up.
          if (speed2 < 0.0025) return false;
          b.asleep = false; b.rest = 0;
        } else held = true;
      }
      if (!held && ny < 0) {
        let low = Infinity;
        for (let i = 0; i < nodes.length; i++) { const y = x[3 * nodes[i] + 1]; if (y < low) low = y; }
        held = low - gy < 1e-3;
      }
      if (held) {
        const s = Math.min(pen, cap);
        ball.pos[0] -= s * nx; ball.pos[1] -= s * ny; ball.pos[2] -= s * nz;
        if (ball.pos[1] < gy + R) ball.pos[1] = gy + R;
        if (vn < 0) {
          const dv = (1 + (-vn > 0.5 ? ball.restitution : 0)) * vn;
          ball.vel[0] += dv * nx; ball.vel[1] += dv * ny; ball.vel[2] += dv * nz;
        }
        if (ny < -0.5) ball.held = true;
        return false;
      }
    }

    // Merely touching: nothing to resolve, and no reason to disturb the
    // piece. (Separation leaves the corner exactly on the ball's surface;
    // without this tolerance, rounding would bring the contact back on every
    // step and a shard lying against a ball could never go to sleep.)
    if (pen < 1e-4 && vn > -0.02) return false;
    // (a heavy piece that merely leans on the ball is left to fall asleep)
    if (!heavy || vn < -0.05) { b.asleep = false; b.rest = 0; }

    if (heavy) {
      // Two bodies of comparable mass: each gives way in proportion to how
      // easily it moves along the contact normal. A ball on the floor cannot
      // be pushed into it, so there it only moves sideways.
      const down = ny > 0 && ball.pos[1] - R < gy + 1e-4;
      const kBall = ball.invMass * (down ? 1 - ny * ny : 1);
      this._updateOmega(b);
      const k = this._invEffMass(b, rx, ry, rz, nx, ny, nz);
      if (vn < 0) {
        const jn = -(1 + ball.restitution) * vn / (k + kBall);
        this._impulse(b, rx, ry, rz, jn * nx, jn * ny, jn * nz);
        const dv = jn * ball.invMass;
        ball.vel[0] -= dv * nx; if (!down) ball.vel[1] -= dv * ny; ball.vel[2] -= dv * nz;
        this._limitSpin(b);
      }
      const s = Math.min(pen, cap) / (k + kBall);
      const sp = s * k, sb = s * ball.invMass;
      b.com[0] += sp * nx; b.com[1] += sp * ny; b.com[2] += sp * nz;
      b.synced = false;
      ball.pos[0] -= sb * nx; if (!down) ball.pos[1] -= sb * ny; ball.pos[2] -= sb * nz;
      return false;
    }

    if (vn < 0) {
      this._updateOmega(b);
      const k = this._invEffMass(b, rx, ry, rz, nx, ny, nz) + ball.invMass;
      const jn = -(1 + ball.restitution) * vn / k;
      this._impulse(b, rx, ry, rz, jn * nx, jn * ny, jn * nz);
      ball.vel[0] -= jn * ball.invMass * nx; ball.vel[1] -= jn * ball.invMass * ny; ball.vel[2] -= jn * ball.invMass * nz;
      this._limitSpin(b);
    }
    // Separate. The piece is the lighter of the two, so it is the one that
    // gives way, along the contact normal ...
    const free = Math.min(pen, cap);
    let mx = nx * free, my = ny * free, mz = nz * free;
    if (my < 0 && b.com[1] - b.radius + my < gy) {
      // ... unless that presses it into the floor. Then it can only slide,
      // and it slides away from the ball's axis: a shard caught under a ball
      // leaves the same way on every step instead of being batted to and fro
      // by whichever of its corners happens to be deepest.
      let low = Infinity;
      for (let i = 0; i < nodes.length; i++) { const y = x[3 * nodes[i] + 1]; if (y < low) low = y; }
      const room = Math.max(0, low - gy);
      if (-my > room) {
        my = -room;
        let ux = b.com[0] - ball.pos[0], uz = b.com[2] - ball.pos[2];
        let ul = Math.sqrt(ux * ux + uz * uz);
        if (ul < 1e-4) { ux = nx; uz = nz; ul = Math.sqrt(ux * ux + uz * uz); }
        if (ul < 1e-6) { ux = 1; uz = 0; ul = 1; }
        ux /= ul; uz /= ul;
        const left = pen + room * ny;          // overlap the downward part did not resolve
        const along = ux * nx + uz * nz;
        const slideCap = (1.5 * Math.sqrt(ball.vel[0] * ball.vel[0] + ball.vel[2] * ball.vel[2]) + this.squeezeSpeed) * this._dt;
        const slide = along > 0.05 ? Math.min(left / along, slideCap) : slideCap;
        mx = ux * slide; mz = uz * slide;
      }
    }
    b.com[0] += mx; b.com[1] += my; b.com[2] += mz;
    b.synced = false;
    return false;
  }

  /** Kinetic + potential energy of the rigid pieces (diagnostics). */
  rigidEnergy() {
    let e = 0;
    for (const b of this.rigids) {
      if (b === null || b.fixed) continue;
      e += 0.5 * b.mass * (b.vel[0] ** 2 + b.vel[1] ** 2 + b.vel[2] ** 2)
        + 0.5 * (b.omega[0] * b.L[0] + b.omega[1] * b.L[1] + b.omega[2] * b.L[2])
        + b.mass * this.w.gravity * b.com[1];
    }
    return e;
  }
}

// Same sequential impulses as the general ball contact, with an upward
// normal and a horizontal friction impulse. Keep the body's velocities and
// angular momentum local until all of its contacts have been resolved.
function floorImpulses(b, floor, end, mu, restitution) {
  const W = b.Iw, im = 1 / b.mass;
  let vx = b.vel[0], vy = b.vel[1], vz = b.vel[2];
  let lx = b.L[0], ly = b.L[1], lz = b.L[2];
  let ox = b.omega[0], oy = b.omega[1], oz = b.omega[2];
  for (let iter = 0; iter < 4; iter++) {
    let changed = false;
    for (let i = 0; i < end; i += 4) {
      const rx = floor[i], ry = floor[i + 1], rz = floor[i + 2];
      const vn = vy + oz * rx - ox * rz;
      if (vn >= 0) continue;
      changed = true;
      const e = iter === 0 && -vn > 0.6 ? restitution : 0;
      const jn = -(1 + e) * vn / floor[i + 3];
      vy += jn * im;
      lx -= rz * jn; lz += rx * jn;
      ox = W[0] * lx + W[1] * ly + W[2] * lz;
      oy = W[3] * lx + W[4] * ly + W[5] * lz;
      oz = W[6] * lx + W[7] * ly + W[8] * lz;

      // Resolve sliding after the normal impulse changed the rotation.
      const ux = vx + oy * rz - oz * ry, uz = vz + ox * ry - oy * rx;
      const vt = Math.sqrt(ux * ux + uz * uz);
      if (vt <= 1e-6) continue;
      const tx = ux / vt, tz = uz / vt;
      const cx = ry * tz, cy = rz * tx - rx * tz, cz = -ry * tx;
      const ax = W[0] * cx + W[1] * cy + W[2] * cz;
      const ay = W[3] * cx + W[4] * cy + W[5] * cz;
      const az = W[6] * cx + W[7] * cy + W[8] * cz;
      const k = im + (ay * rz - az * ry) * tx + (ax * ry - ay * rx) * tz;
      const jt = Math.min(mu * jn, vt / k);
      const jx = -jt * tx, jz = -jt * tz;
      vx += jx * im; vz += jz * im;
      lx += ry * jz; ly += rz * jx - rx * jz; lz -= ry * jx;
      ox = W[0] * lx + W[1] * ly + W[2] * lz;
      oy = W[3] * lx + W[4] * ly + W[5] * lz;
      oz = W[6] * lx + W[7] * ly + W[8] * lz;
    }
    if (!changed) break;
  }
  b.vel[0] = vx; b.vel[1] = vy; b.vel[2] = vz;
  b.L[0] = lx; b.L[1] = ly; b.L[2] = lz;
  b.omega[0] = ox; b.omega[1] = oy; b.omega[2] = oz;
}

/**
 * How far a piece is from being a rigidly moved copy of its reference shape:
 * the mean square distance, minimised over all rigid motions. With r the
 * current and a the reference positions about their centres of mass,
 * H = sum m r a^T (row-major at H[o..o+8]), sr = sum m |r|^2, sa = sum m |a|^2
 * and total mass M, the best rotation leaves sum m |r - R a|^2 =
 * sr + sa - 2 (s1 + s2 +- s3), where the s are the singular values of H and
 * the sign is that of det H (Kabsch 1976).
 */
export function shapeChange2(H, o, sr, sa, M, vals, V) {
  if (!(M > 0)) return 0;
  const a = H[o], b = H[o + 1], c = H[o + 2], d = H[o + 3], e = H[o + 4], f = H[o + 5], g = H[o + 6], h = H[o + 7], k = H[o + 8];
  // singular values of H = roots of the eigenvalues of H^T H
  principalAxes(a * a + d * d + g * g, b * b + e * e + h * h, c * c + f * f + k * k,
    a * b + d * e + g * h, b * c + e * f + h * k, c * a + f * d + k * g, vals, V);
  const s0 = Math.sqrt(Math.max(0, vals[0])), s1 = Math.sqrt(Math.max(0, vals[1])), s2 = Math.sqrt(Math.max(0, vals[2]));
  let sum = s0 + s1 + s2;
  const det = a * (e * k - f * h) - b * (d * k - f * g) + c * (d * h - e * g);
  if (det < 0) sum -= 2 * Math.min(s0, s1, s2);
  return Math.max(0, sr + sa - 2 * sum) / M;
}

/**
 * Inverse of the symmetric matrix (xx, yy, zz, xy, yz, zx), written row-major
 * to out[0..8]. Returns false if it is singular.
 */
export function invertSym3(xx, yy, zz, xy, yz, zx, out) {
  const c00 = yy * zz - yz * yz;
  const c01 = yz * zx - xy * zz;
  const c02 = xy * yz - yy * zx;
  const det = xx * c00 + xy * c01 + zx * c02;
  const scale = Math.abs(xx) + Math.abs(yy) + Math.abs(zz);
  if (!(Math.abs(det) > 1e-14 * scale * scale * scale)) return false;
  const id = 1 / det;
  out[0] = c00 * id; out[1] = c01 * id; out[2] = c02 * id;
  out[3] = c01 * id; out[4] = (xx * zz - zx * zx) * id; out[5] = (xy * zx - xx * yz) * id;
  out[6] = c02 * id; out[7] = out[5]; out[8] = (xx * yy - xy * xy) * id;
  return true;
}

/**
 * Principal axes of the symmetric matrix (xx, yy, zz, xy, yz, zx) by cyclic
 * Jacobi rotations. Writes the eigenvalues to vals[0..2] and a right-handed
 * orthonormal basis to V[0..8] (row-major, eigenvectors in the columns), so
 * that A = V diag(vals) V^T.
 */
export function principalAxes(xx, yy, zz, xy, yz, zx, vals, V) {
  const A = _jacobi;
  A[0] = xx; A[1] = xy; A[2] = zx;
  A[3] = xy; A[4] = yy; A[5] = yz;
  A[6] = zx; A[7] = yz; A[8] = zz;
  V[0] = 1; V[1] = 0; V[2] = 0; V[3] = 0; V[4] = 1; V[5] = 0; V[6] = 0; V[7] = 0; V[8] = 1;
  for (let sweep = 0; sweep < 32; sweep++) {
    const off = A[1] * A[1] + A[2] * A[2] + A[5] * A[5];
    if (!(off > 1e-32 * (A[0] * A[0] + A[4] * A[4] + A[8] * A[8]))) break;
    for (let p = 0; p < 2; p++) {
      for (let q = p + 1; q < 3; q++) {
        const apq = A[3 * p + q];
        if (apq === 0) continue;
        const theta = (A[4 * q] - A[4 * p]) / (2 * apq);
        const t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (let k = 0; k < 3; k++) {   // A <- A J
          const akp = A[3 * k + p], akq = A[3 * k + q];
          A[3 * k + p] = c * akp - s * akq;
          A[3 * k + q] = s * akp + c * akq;
        }
        for (let k = 0; k < 3; k++) {   // A <- J^T A
          const apk = A[3 * p + k], aqk = A[3 * q + k];
          A[3 * p + k] = c * apk - s * aqk;
          A[3 * q + k] = s * apk + c * aqk;
        }
        for (let k = 0; k < 3; k++) {   // V <- V J
          const vkp = V[3 * k + p], vkq = V[3 * k + q];
          V[3 * k + p] = c * vkp - s * vkq;
          V[3 * k + q] = s * vkp + c * vkq;
        }
      }
    }
  }
  vals[0] = A[0]; vals[1] = A[4]; vals[2] = A[8];
  const det = V[0] * (V[4] * V[8] - V[5] * V[7]) - V[1] * (V[3] * V[8] - V[5] * V[6]) + V[2] * (V[3] * V[7] - V[4] * V[6]);
  if (det < 0) { V[2] = -V[2]; V[5] = -V[5]; V[8] = -V[8]; }
}
const _jacobi = new Float64Array(9);

/** Unit quaternion (w, x, y, z) of the rotation matrix R (row-major). */
export function quatFromMatrix(R, q) {
  const tr = R[0] + R[4] + R[8];
  if (tr > 0) {
    const s = 2 * Math.sqrt(tr + 1);
    q[0] = 0.25 * s; q[1] = (R[7] - R[5]) / s; q[2] = (R[2] - R[6]) / s; q[3] = (R[3] - R[1]) / s;
  } else if (R[0] > R[4] && R[0] > R[8]) {
    const s = 2 * Math.sqrt(1 + R[0] - R[4] - R[8]);
    q[0] = (R[7] - R[5]) / s; q[1] = 0.25 * s; q[2] = (R[1] + R[3]) / s; q[3] = (R[2] + R[6]) / s;
  } else if (R[4] > R[8]) {
    const s = 2 * Math.sqrt(1 + R[4] - R[0] - R[8]);
    q[0] = (R[2] - R[6]) / s; q[1] = (R[1] + R[3]) / s; q[2] = 0.25 * s; q[3] = (R[5] + R[7]) / s;
  } else {
    const s = 2 * Math.sqrt(1 + R[8] - R[0] - R[4]);
    q[0] = (R[3] - R[1]) / s; q[1] = (R[2] + R[6]) / s; q[2] = (R[5] + R[7]) / s; q[3] = 0.25 * s;
  }
}

/**
 * Turn the orientation q about its own body axis k by the angle
 * rate * (L . axis_k), where axis_k is that body axis in world coordinates.
 */
function spinAbout(q, L, k, rate) {
  const qw = q[0], qx = q[1], qy = q[2], qz = q[3];
  let ax, ay, az;   // column k of the rotation matrix
  if (k === 0) { ax = 1 - 2 * (qy * qy + qz * qz); ay = 2 * (qx * qy + qw * qz); az = 2 * (qx * qz - qw * qy); }
  else if (k === 1) { ax = 2 * (qx * qy - qw * qz); ay = 1 - 2 * (qx * qx + qz * qz); az = 2 * (qy * qz + qw * qx); }
  else { ax = 2 * (qx * qz + qw * qy); ay = 2 * (qy * qz - qw * qx); az = 1 - 2 * (qx * qx + qy * qy); }
  const half = 0.5 * rate * (L[0] * ax + L[1] * ay + L[2] * az);
  if (half === 0) return;
  const c = Math.cos(half), s = Math.sin(half);
  // q <- q * (c, s e_k)
  if (k === 0) { q[0] = qw * c - qx * s; q[1] = qw * s + qx * c; q[2] = qy * c + qz * s; q[3] = qz * c - qy * s; }
  else if (k === 1) { q[0] = qw * c - qy * s; q[1] = qx * c - qz * s; q[2] = qw * s + qy * c; q[3] = qz * c + qx * s; }
  else { q[0] = qw * c - qz * s; q[1] = qx * c + qy * s; q[2] = qy * c - qx * s; q[3] = qw * s + qz * c; }
}
