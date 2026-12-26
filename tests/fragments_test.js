// Rigid fragments: freezing, thawing, free flight, landing, waking.
import { log, now, check, approx, summary } from './harness.js';
import { buildPlate } from '../src/sim/platemesh.js';
import { World, TP, TP_VOL } from '../src/sim/world.js';
import { Fracture } from '../src/sim/fracture.js';
import { Fragments, invertSym3, principalAxes, shapeChange2 } from '../src/sim/fragments.js';
import { getMaterial } from '../src/sim/materials.js';

const glass = getMaterial('glass');

function momenta(w, fr) {
  // linear and angular momentum (about the origin) of all nodes, from positions and velocities
  fr.syncPositions();
  const P = [0, 0, 0], L = [0, 0, 0];
  let M = 0;
  for (let n = 0; n < w.nNodes; n++) {
    if (w.nodeHead[n] < 0) continue;
    const m = w.mass[n], j = 3 * n;
    let vx = w.v[j], vy = w.v[j + 1], vz = w.v[j + 2];
    const id = fr.nodeRigid[n];
    if (id >= 0) {
      const b = fr.rigids[id];
      const rx = w.x[j] - b.com[0], ry = w.x[j + 1] - b.com[1], rz = w.x[j + 2] - b.com[2];
      vx = b.vel[0] + b.omega[1] * rz - b.omega[2] * ry;
      vy = b.vel[1] + b.omega[2] * rx - b.omega[0] * rz;
      vz = b.vel[2] + b.omega[0] * ry - b.omega[1] * rx;
    }
    M += m;
    P[0] += m * vx; P[1] += m * vy; P[2] += m * vz;
    L[0] += m * (w.x[j + 1] * vz - w.x[j + 2] * vy);
    L[1] += m * (w.x[j + 2] * vx - w.x[j] * vz);
    L[2] += m * (w.x[j] * vy - w.x[j + 1] * vx);
  }
  return { M, P, L };
}
const norm = (a) => Math.hypot(a[0], a[1], a[2]);
const diff = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/**
 * Kinetic + gravitational + elastic energy of everything, counted the same
 * way whichever solver owns a piece: the weight of every unclamped node, the
 * strain energy of every element (a frozen piece keeps its strain, and gets
 * it back on thaw), and the balls.
 */
const _F = new Float64Array(9);
function mechanicalEnergy(w, fr) {
  fr.syncPositions();
  let e = 0;
  for (let n = 0; n < w.nNodes; n++) {
    if (w.invMass[n] === 0 || w.nodeHead[n] < 0) continue;
    const j = 3 * n, m = w.mass[n];
    e += m * w.gravity * w.x[j + 1];
    if (fr.nodeRigid[n] < 0) e += 0.5 * m * (w.v[j] ** 2 + w.v[j + 1] ** 2 + w.v[j + 2] ** 2);
  }
  for (const b of fr.rigids) {
    if (b === null || b.fixed) continue;
    e += 0.5 * b.mass * (b.vel[0] ** 2 + b.vel[1] ** 2 + b.vel[2] ** 2) + 0.5 * (b.omega[0] * b.L[0] + b.omega[1] * b.L[1] + b.omega[2] * b.L[2]);
  }
  const F = _F, ep = w.ep, tp = w.tp;
  for (let t = 0; t < w.nTets; t++) {
    if (!w.tetAlive[t]) continue;
    w.deformationGradient(t, F);
    const o = 6 * t, op = TP * t;
    const xx = 0.5 * (F[0] * F[0] + F[3] * F[3] + F[6] * F[6] - 1) - ep[o];
    const yy = 0.5 * (F[1] * F[1] + F[4] * F[4] + F[7] * F[7] - 1) - ep[o + 1];
    const zz = 0.5 * (F[2] * F[2] + F[5] * F[5] + F[8] * F[8] - 1) - ep[o + 2];
    const xy = 0.5 * (F[0] * F[1] + F[3] * F[4] + F[6] * F[7]) - ep[o + 3];
    const yz = 0.5 * (F[1] * F[2] + F[4] * F[5] + F[7] * F[8]) - ep[o + 4];
    const zx = 0.5 * (F[2] * F[0] + F[5] * F[3] + F[8] * F[6]) - ep[o + 5];
    const tr = xx + yy + zz;
    e += tp[op + TP_VOL] * (0.5 * tp[op] * tr * tr + tp[op + 1] * (xx * xx + yy * yy + zz * zz + 2 * (xy * xy + yz * yz + zx * zx)));
  }
  for (const b of w.balls) {
    if (b.live) e += 0.5 * b.mass * (b.vel[0] ** 2 + b.vel[1] ** 2 + b.vel[2] ** 2) + b.mass * w.gravity * b.pos[1];
  }
  return e;
}
/** How far the balls reach into the mesh, and how far the mesh is under the floor. */
function overlaps(w, fr) {
  fr.syncPositions();
  let inBall = 0, underFloor = 0;
  for (let n = 0; n < w.nNodes; n++) {
    if (w.nodeHead[n] < 0) continue;
    const j = 3 * n;
    if (!w.clamped[n]) underFloor = Math.max(underFloor, w.groundY - w.x[j + 1]);
    for (const b of w.balls) {
      if (b.live) inBall = Math.max(inBall, b.radius - Math.hypot(w.x[j] - b.pos[0], w.x[j + 1] - b.pos[1], w.x[j + 2] - b.pos[2]));
    }
  }
  return { inBall, underFloor };
}
/** A plate mesh turned by `angle` about the axis 'x' or 'z' (a rotation, so the tets stay positively oriented). */
function turned(mesh, axis, angle) {
  const c = Math.cos(angle), s = Math.sin(angle), X = mesh.X;
  for (let i = 0; i < X.length; i += 3) {
    const x = X[i], y = X[i + 1], z = X[i + 2];
    if (axis === 'x') { X[i + 1] = c * y - s * z; X[i + 2] = s * y + c * z; }
    else { X[i] = c * x - s * y; X[i + 1] = s * x + c * y; }
  }
  return mesh;
}

log('--- invertSym3 ---');
{
  const out = new Float64Array(9);
  const ok = invertSym3(4, 3, 5, 1, 0.5, -0.7, out);
  // multiply back
  const A = [4, 1, -0.7, 1, 3, 0.5, -0.7, 0.5, 5];
  let err = 0;
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    let s = 0; for (let k = 0; k < 3; k++) s += A[3 * i + k] * out[3 * k + j];
    err = Math.max(err, Math.abs(s - (i === j ? 1 : 0)));
  }
  check(ok && err < 1e-12, `inverse of a symmetric 3x3 (residual ${err.toExponential(1)})`);
}

log('--- free plate: freeze, fly, thaw ---');
{
  const mesh = buildPlate({ width: 0.2, height: 0.15, thickness: 0.012, h: 0.02, seed: 3 });
  const w = new World({ gravity: 0 });
  w.addBody({ mesh, material: glass, offset: [0, 1, 0] });
  w.finalize();
  new Fracture(w);
  const fr = new Fragments(w);
  // rigid motion: v = V + W x (x - c)
  const V = [0.4, 0.2, -0.3], W = [3, -2, 5], c = [0, 1.075, 0];
  for (let n = 0; n < w.nNodes; n++) {
    const j = 3 * n, rx = w.x[j] - c[0], ry = w.x[j + 1] - c[1], rz = w.x[j + 2] - c[2];
    w.v[j] = V[0] + W[1] * rz - W[2] * ry;
    w.v[j + 1] = V[1] + W[2] * rx - W[0] * rz;
    w.v[j + 2] = V[2] + W[0] * ry - W[1] * rx;
  }
  w.activateAll();
  const before = momenta(w, fr);
  fr.init();
  check(fr.nRigid === 1 && w.nActiveTets === 0, `a rigidly moving free plate freezes into one rigid body (rigid ${fr.nRigid}, active tets ${w.nActiveTets})`);
  check(w.dt === fr.dtCoarse, `time step switches to the rigid step (${w.dt})`);
  const b = fr.rigids[0];
  approx(norm(b.omega), norm(W), 1e-9, 'angular velocity recovered from the nodal velocities');
  const frozen = momenta(w, fr);
  check(diff(frozen.P, before.P) < 1e-12 * (1 + norm(before.P)) && diff(frozen.L, before.L) < 1e-10 * (1 + norm(before.L)),
    `freezing conserves linear and angular momentum (dP ${diff(frozen.P, before.P).toExponential(1)}, dL ${diff(frozen.L, before.L).toExponential(1)})`);
  const com0 = Array.from(b.com);
  const T = 0.25;
  while (w.time < T) w.step();
  const Vc = before.P.map((p) => p / before.M);   // (mass scaling moves the centre of mass a hair off the geometric centre)
  const want = [com0[0] + Vc[0] * w.time, com0[1] + Vc[1] * w.time, com0[2] + Vc[2] * w.time];
  check(diff(Array.from(b.com), want) < 1e-9, 'centre of mass moves on a straight line at P/M without gravity');
  const flown = momenta(w, fr);
  check(diff(flown.L, before.L) < 2e-3 * norm(before.L), `angular momentum after ${Math.round(T / w.dt)} rigid steps (rel err ${(diff(flown.L, before.L) / norm(before.L)).toExponential(1)})`);
  // edge lengths are preserved by the rigid motion
  let worst = 0;
  for (let t = 0; t < w.nTets; t++) {
    for (let k = 1; k < 4; k++) {
      const a = 3 * w.tet[4 * t], e = 3 * w.tet[4 * t + k];
      const l = Math.hypot(w.x[e] - w.x[a], w.x[e + 1] - w.x[a + 1], w.x[e + 2] - w.x[a + 2]);
      const l0 = Math.hypot(w.X[e] - w.X[a], w.X[e + 1] - w.X[a + 1], w.X[e + 2] - w.X[a + 2]);
      worst = Math.max(worst, Math.abs(l / l0 - 1));
    }
  }
  check(worst < 1e-9, `rigid motion leaves every edge length unchanged (worst ${worst.toExponential(1)})`);
  fr.thaw(b);
  const thawed = momenta(w, fr);
  check(w.nActiveTets === w.nTets && fr.nRigid === 0, 'thawing reactivates every element');
  check(diff(thawed.P, flown.P) < 1e-12 * (1 + norm(flown.P)) && diff(thawed.L, flown.L) < 1e-9 * (1 + norm(flown.L)), 'thawing conserves momentum');
  const e0 = w.energy();
  check(e0.elastic < 1e-12 * e0.kinetic, `no strain appears from the rigid motion (elastic/kinetic ${(e0.elastic / e0.kinetic).toExponential(1)})`);
  for (let i = 0; i < 400; i++) w.step();
  check(w.dt === w.dtFem || fr.nRigid === 1, 'deformable again: FEM time step in use until it refreezes');
  let guard = 0;
  while (fr.nRigid === 0 && guard++ < 200000) w.step();
  check(fr.nRigid === 1, `the plate refreezes once calm for ${fr.calmTime * 1e3} ms (after ${guard} more steps)`);
}

log('--- adaptive steps and transitions between solvers ---');
{
  // Freeze partway through a coarse step. The nodes have already covered the
  // first part of the step, leaving only the remainder for the rigid body.
  const w = new World({ gravity: 0 });
  const mesh = buildPlate({ width: 0.08, height: 0.06, thickness: 0.012, h: 0.02 });
  w.addBody({ mesh, material: glass, offset: [0, 1, 0] });
  w.finalize();
  for (let n = 0; n < w.nNodes; n++) w.v[3 * n] = 2;
  const fr = new Fragments(w, { maintainInterval: 1, calmTime: 2.5 * w.dtFem }).init();
  const start = fr.rigids[0].com[0];
  fr.thaw(fr.rigids[0]);
  while (!fr.nRigid && w.time < fr.dtCoarse) w.step();
  check(fr.nRigid === 1 && w.dt > 0 && w.dt < fr.dtCoarse, 'refreezing between rigid ticks leaves a partial step');
  w.step();
  approx(w.time, fr.dtCoarse, 1e-12, 'partial step lands on the next rigid tick');
  approx(fr.rigids[0].com[0] - start, 2 * w.time, 1e-10, 'the rigid piece moves exactly once over the handoff');
  check(w.dt === fr.dtFree && w.dt > fr.dtCoarse, 'a freely moving piece uses the larger step');
  w.addBall({ radius: 0.04, mass: 1, pos: [0, 1.03, 0.065], vel: [0, 0, -1] });
  w.step();
  check(w.dt === fr.dtCoarse, 'a nearby projectile restores the contact step');
}
{
  // Feed uneven scan intervals to isolate settling from the force solve.
  const w = new World({ gravity: 0 });
  const mesh = buildPlate({ width: 0.08, height: 0.06, thickness: 0.012, h: 0.02 });
  w.addBody({ mesh, material: glass, clamp: (x, y) => y < 0.01 });
  w.finalize();
  const dt = w.dtFem;
  const fr = new Fragments(w, { rigidEnabled: false, maintainInterval: 8, settleDelay: 6 * dt, settleRamp: 2 * dt }).init();
  const n = w.invMass.findIndex(m => m > 0);
  w.v[3 * n] = 1;
  fr.scan(false, 3 * dt);
  fr.scan(false, 5 * dt);
  check(w.v[3 * n] === 1, 'shortened FEM steps do not start the settling damper early');
  fr.scan(false, 8 * dt);
  approx(w.v[3 * n], Math.exp(-fr.settleRate * 3 * dt), 1e-12, 'settling uses elapsed physical time');
}

log('--- rigid plate dropped on the floor ---');
{
  const mesh = buildPlate({ width: 0.2, height: 0.15, thickness: 0.012, h: 0.02, seed: 4 });
  const w = new World({ gravity: 9.81 });
  w.addBody({ mesh, material: glass, offset: [0, 0.25, 0] });
  w.finalize();
  new Fracture(w);
  const fr = new Fragments(w, { wakeGroundSpeed: 1e9 });
  // a slow tumble so it lands on a corner
  for (let n = 0; n < w.nNodes; n++) {
    const j = 3 * n, ry = w.x[j + 1] - 0.325, rz = w.x[j + 2];
    w.v[j + 1] = -2.0 * rz; w.v[j + 2] = 2.0 * ry;
  }
  fr.init();
  const b = fr.rigids[0];
  const eStart = fr.rigidEnergy();
  let eMax = eStart, minY = Infinity, steps = 0;
  const t0 = now();
  while (w.time < 3 && !b.asleep) {
    w.step(); steps++;
    eMax = Math.max(eMax, fr.rigidEnergy());
  }
  const ms = now() - t0;
  fr.syncPositions();
  for (let n = 0; n < w.nNodes; n++) minY = Math.min(minY, w.x[3 * n + 1]);
  check(b.asleep, `comes to rest and falls asleep (t = ${w.time.toFixed(2)} s, ${steps} steps, ${(ms / steps * 1000).toFixed(1)} us/step)`);
  check(minY > -1e-3 && minY < 2e-3, `rests on the floor (lowest node y = ${(minY * 1000).toFixed(3)} mm)`);
  check(b.com[1] < 0.02, `lies flat (centre of mass height ${(b.com[1] * 1000).toFixed(1)} mm)`);
  check(eMax < eStart * 1.002, `contact never adds energy (max/start ${(eMax / eStart).toFixed(5)})`);
}

log('--- principal axes ---');
{
  const vals = new Float64Array(3), V = new Float64Array(9);
  const cases = [
    [4, 3, 5, 1, 0.5, -0.7],
    [2, 2, 2, 0, 0, 0],                         // already diagonal, all equal
    [5, 5, 1, 2, 0, 0],                         // one axis already principal
    [3.1e-6, 1.2e-6, 4.2e-6, 4e-7, -2e-7, 1e-7],   // the size of a shard's inertia tensor
  ];
  let recon = 0, ortho = 0, hand = 0;
  for (const [xx, yy, zz, xy, yz, zx] of cases) {
    principalAxes(xx, yy, zz, xy, yz, zx, vals, V);
    const A = [xx, xy, zx, xy, yy, yz, zx, yz, zz];
    const scale = xx + yy + zz;
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
      let a = 0, o = 0;
      for (let k = 0; k < 3; k++) { a += V[3 * i + k] * vals[k] * V[3 * j + k]; o += V[3 * k + i] * V[3 * k + j]; }
      recon = Math.max(recon, Math.abs(a - A[3 * i + j]) / scale);
      ortho = Math.max(ortho, Math.abs(o - (i === j ? 1 : 0)));
    }
    const det = V[0] * (V[4] * V[8] - V[5] * V[7]) - V[1] * (V[3] * V[8] - V[5] * V[6]) + V[2] * (V[3] * V[7] - V[4] * V[6]);
    hand = Math.max(hand, Math.abs(det - 1));
  }
  check(recon < 1e-13, `A = V diag(vals) V^T (residual ${recon.toExponential(1)})`);
  check(ortho < 1e-13 && hand < 1e-13, `the axes are orthonormal and right-handed (${ortho.toExponential(1)}, det - 1 = ${hand.toExponential(1)})`);
}

log('--- a spinning shard in free flight ---');
{
  // 6 x 3 x 1.2 cm: three different moments of inertia, spun about none of its axes
  const spinning = (opts, W) => {
    const mesh = buildPlate({ width: 0.06, height: 0.03, thickness: 0.012, h: 0.012, seed: 11 });
    const w = new World({ gravity: 0 });
    w.addBody({ mesh, material: glass, offset: [0, 1, 0] });
    w.finalize();
    new Fracture(w);
    const fr = new Fragments(w, opts);
    for (let n = 0; n < w.nNodes; n++) {
      const j = 3 * n, rx = w.x[j], ry = w.x[j + 1] - 1.015, rz = w.x[j + 2];
      w.v[j] = W[1] * rz - W[2] * ry;
      w.v[j + 1] = W[2] * rx - W[0] * rz;
      w.v[j + 2] = W[0] * ry - W[1] * rx;
    }
    w.activateAll();
    fr.init();
    return { w, fr, b: fr.rigids[0] };
  };
  const rotE = (b) => 0.5 * (b.omega[0] * b.L[0] + b.omega[1] * b.L[1] + b.omega[2] * b.L[2]);
  {
    const { w, fr, b } = spinning({ maxSpin: 1e9 }, [70, -60, 80]);
    check(fr.nRigid === 1, `frozen while turning at ${norm(b.omega).toFixed(0)} rad/s`);
    const E0 = rotE(b), L0 = Array.from(b.L);
    let lo = E0, hi = E0, steps = 0;
    while (w.time < 1) { w.step(); steps++; const E = rotE(b); lo = Math.min(lo, E); hi = Math.max(hi, E); }
    check(hi / E0 < 1.001 && lo / E0 > 0.999, `rotational energy holds over ${steps} steps of ${(norm(b.omega) * w.dt).toFixed(3)} rad (min ${(lo / E0).toFixed(6)}, max ${(hi / E0).toFixed(6)} of the start)`);
    check(diff(Array.from(b.L), L0) < 1e-12 * norm(L0), `angular momentum is conserved exactly (rel err ${(diff(Array.from(b.L), L0) / norm(L0)).toExponential(1)})`);
    const q = b.q;
    check(Math.abs(Math.hypot(q[0], q[1], q[2], q[3]) - 1) < 1e-12, 'orientation stays a unit quaternion');
  }
  {
    const W = [200, 100, -150];
    const { w, fr, b } = spinning({}, W);
    const cos = (b.omega[0] * W[0] + b.omega[1] * W[1] + b.omega[2] * W[2]) / (norm(b.omega) * norm(W));
    check(norm(b.omega) <= fr.maxSpin * (1 + 1e-12) && cos > 1 - 1e-9, `spin limiter: ${norm(W).toFixed(0)} rad/s is frozen as ${norm(b.omega).toFixed(1)} rad/s about the same axis`);
    let peak = 0;
    for (let i = 0; i < 500; i++) { w.step(); peak = Math.max(peak, norm(b.omega)); }
    check(peak <= fr.maxSpin * (1 + 1e-12), `... and stays within the limit (peak ${peak.toFixed(2)} rad/s)`);
  }
}

log('--- a hard landing is handed to the finite elements ---');
{
  // falling at 4.5 m/s, turned in its own plane so that one corner arrives first
  const mesh = turned(buildPlate({ width: 0.2, height: 0.15, thickness: 0.012, h: 0.02, seed: 4 }), 'z', 0.35);
  const w = new World({ gravity: 9.81 });
  w.addBody({ mesh, material: glass, offset: [0, 0.12, 0] });
  w.finalize();
  new Fracture(w);
  const fr = new Fragments(w);
  for (let n = 0; n < w.nNodes; n++) w.v[3 * n + 1] = -4.5;
  w.activateAll();
  fr.init();
  check(fr.nRigid === 1, 'the falling plate starts out rigid');
  const E0 = mechanicalEnergy(w, fr);
  let guard = 0;
  while (w.nActiveTets === 0 && guard++ < 1000) w.step();
  const at = overlaps(w, fr);
  check(fr.thaws === 1 && w.nActiveTets === w.nTets, `landing at ${(-fr.w.v[1]).toFixed(1)} m/s wakes it (t = ${(w.time * 1e3).toFixed(1)} ms)`);
  check(at.underFloor < 1e-9, `it is handed over clear of the floor (${(at.underFloor * 1e6).toFixed(3)} um under)`);
  const E1 = mechanicalEnergy(w, fr);
  let hi = E1, n = 0;
  const tEnd = w.time + 0.03;
  while (w.time < tEnd) { w.step(); if (++n % 8 === 0) hi = Math.max(hi, mechanicalEnergy(w, fr)); }
  check(E1 <= E0 * 1.002 && hi <= E0 * 1.002, `landing adds no energy (at hand-off ${(E1 / E0).toFixed(5)}, peak in the next 30 ms ${(hi / E0).toFixed(5)} of the start; ${w.stats.splits} splits)`);
}

log('--- a ball strike is handed to the finite elements ---');
{
  const th = 0.012, R = 0.04, speed = 9;
  const mesh = buildPlate({ width: 0.2, height: 0.15, thickness: th, h: 0.02, seed: 6 });
  // aim at the front-face node nearest the middle of the plate
  let aim = -1, best = Infinity;
  for (let i = 0; i < mesh.X.length; i += 3) {
    const d = Math.hypot(mesh.X[i], mesh.X[i + 1] - 0.075);
    if (mesh.X[i + 2] > 0 && d < best) { best = d; aim = i; }
  }
  const w = new World({ gravity: 0 });
  w.addBody({ mesh, material: glass, offset: [0, 1, 0] });
  w.finalize();
  new Fracture(w);
  const fr = new Fragments(w).init();
  // placed so that the rigid step which finds the contact finds the ball 3 mm inside the plate
  const gap = 10 * speed * fr.dtCoarse - 0.003;
  const ball = w.addBall({ radius: R, mass: 2.1, pos: [mesh.X[aim], 1 + mesh.X[aim + 1], th / 2 + R + gap], vel: [0, 0, -speed] });
  check(fr.nRigid === 1 && w.nActiveTets === 0, 'the plate floats at rest as one rigid body');
  const E0 = mechanicalEnergy(w, fr);
  let guard = 0, deepest = 0;
  while (w.nActiveTets === 0 && guard++ < 100) {
    w.step();
    if (w.nActiveTets === 0) deepest = Math.max(deepest, overlaps(w, fr).inBall);
  }
  const at = overlaps(w, fr);
  check(fr.thaws === 1 && w.nActiveTets === w.nTets, `a ${speed} m/s strike wakes it (after ${guard} rigid steps)`);
  check(at.inBall < 1e-9, `it is handed over clear of the ball (${(at.inBall * 1e6).toFixed(3)} um inside)`);
  const E1 = mechanicalEnergy(w, fr);
  let hi = E1, n = 0;
  const tEnd = w.time + 0.01;
  while (w.time < tEnd) { w.step(); if (++n % 8 === 0) hi = Math.max(hi, mechanicalEnergy(w, fr)); }
  check(E1 <= E0 * (1 + 1e-9) && hi <= E0 * 1.002, `the strike adds no energy (peak in the next 10 ms ${(hi / E0).toFixed(5)} of the start; ${w.stats.splits} splits, ball now at ${norm(ball.vel).toFixed(2)} m/s)`);
}

log('--- a shard caught under a resting ball ---');
for (const [ox, oz, where] of [[0.004, 0.003, 'just off its middle'], [0, 0, 'exactly on its middle']]) {
  // an 8 x 5 cm shard lying flat, 1 mm above the floor
  const mesh = turned(buildPlate({ width: 0.08, height: 0.05, thickness: 0.012, h: 0.012, seed: 9 }), 'x', Math.PI / 2);
  const w = new World({ gravity: 9.81 });
  w.addBody({ mesh, material: glass, offset: [0, 0.007, 0.025] });
  w.finalize();
  new Fracture(w);
  const fr = new Fragments(w).init();
  const b = fr.rigids[0];
  while (!b.asleep && w.time < 1) w.step();
  const R = 0.04;
  const ball = w.addBall({ radius: R, mass: 2.1, pos: [b.com[0] + ox, R, b.com[2] + oz] });
  const p0 = Array.from(ball.pos), c0 = Array.from(b.com);
  const start = overlaps(w, fr), t0 = w.time;
  let under = 0, farStep = 0;
  while (w.time < t0 + 2) {
    const c = [b.com[0], b.com[1], b.com[2]];
    w.step();
    under = Math.max(under, overlaps(w, fr).underFloor);
    farStep = Math.max(farStep, diff(Array.from(b.com), c));
    if (b.asleep && w.time > t0 + 0.05) break;
  }
  const end = overlaps(w, fr);
  check(start.inBall > 0.005, `ball set down ${where}, ${(start.inBall * 1e3).toFixed(1)} mm into a sleeping shard`);
  check(under < 1e-4, `the shard is never pressed into the floor (worst ${(under * 1e3).toFixed(3)} mm)`);
  check(end.inBall < 2e-4 && farStep < 1e-3, `it slides out sideways (moved ${(diff(Array.from(b.com), c0) * 1e3).toFixed(0)} mm, at most ${(farStep * 1e3).toFixed(2)} mm a step; overlap left ${(end.inBall * 1e3).toFixed(3)} mm)`);
  check(b.asleep, `... and goes back to sleep (${((w.time - t0) * 1e3).toFixed(0)} ms later)`);
  check(diff(Array.from(ball.pos), p0) < 1e-4 && norm(ball.vel) < 1e-3, 'the ball has not moved');
}

log('--- a ball and a plate heavier than itself ---');
{
  // a 30 x 30 cm glass plate lying flat on the floor, asleep
  const th = 0.012, R = 0.04;
  const lying = () => {
    const mesh = turned(buildPlate({ width: 0.3, height: 0.3, thickness: th, h: 0.02, seed: 3 }), 'x', Math.PI / 2);
    const w = new World({ gravity: 9.81 });
    w.addBody({ mesh, material: glass, offset: [0, th / 2 + 0.001, 0] });
    w.finalize();
    new Fracture(w);
    const fr = new Fragments(w).init();
    const b = fr.rigids[0];
    while (!b.asleep && w.time < 1) w.step();
    return { w, fr, b };
  };
  // energy in 5 ms windows, the largest move of ball and plate in one step
  const run = (w, fr, b, ball, T) => {
    const t0 = w.time;
    let eLast = mechanicalEnergy(w, fr), eNext = 0.005, gain = 0, ballStep = 0, plateStep = 0, yMid = 0, under = 0;
    while (w.time < t0 + T) {
      const p = Array.from(ball.pos), c = Array.from(b.com), tb = w.time;
      w.step();
      const dt = w.time - tb;
      ballStep = Math.max(ballStep, diff(Array.from(ball.pos), p) - norm(ball.vel) * dt);
      plateStep = Math.max(plateStep, diff(Array.from(b.com), c) - norm(b.vel) * dt);
      if (w.time - t0 >= eNext) {
        const e = mechanicalEnergy(w, fr);
        gain = Math.max(gain, e - eLast); eLast = e; eNext += 0.005;
        under = Math.max(under, overlaps(w, fr).underFloor);
      }
      if (yMid === 0 && w.time >= t0 + T / 2) yMid = ball.pos[1];
    }
    return { gain, ballStep, plateStep, yMid, under };
  };

  {
    const { w, fr, b } = lying();
    const top = b.com[1] + th / 2, c0 = Array.from(b.com);
    const ball = w.addBall({ radius: R, mass: 1, pos: [b.com[0] + 0.004, top + R + 0.002, b.com[2] + 0.003] });
    check(b.asleep && b.mass > 2 * ball.mass, `a ${b.mass.toFixed(1)} kg plate asleep on the floor, a ${ball.mass} kg ball let go 2 mm above it`);
    const E0 = mechanicalEnergy(w, fr);
    const r = run(w, fr, b, ball, 1.5);
    const sunk = top - (ball.pos[1] - R);
    check(ball.held && norm(ball.vel) < 0.01 && sunk < 0.008, `the ball comes to rest on the plate (${(sunk * 1e3).toFixed(2)} mm between its nodes, ${(norm(ball.vel) * 1e3).toFixed(1)} mm/s)`);
    check(Math.abs(ball.pos[1] - r.yMid) < 1e-4, `... and stays there (${((ball.pos[1] - r.yMid) * 1e6).toFixed(1)} um in the last 0.75 s)`);
    check(b.asleep && diff(Array.from(b.com), c0) < 1e-9, 'the plate is not disturbed');
    check(r.gain < 1e-5 * E0, `no energy is added (largest gain in 5 ms ${r.gain.toExponential(1)} J of ${E0.toFixed(2)} J)`);
  }
  {
    // the state a slow leak used to end in: the ball deep inside the plate
    // (here: on the floor, 20 mm in from the plate's edge)
    const { w, fr, b } = lying();
    const c0 = Array.from(b.com);
    let edge = Infinity;
    for (const n of b.nodes) edge = Math.min(edge, w.x[3 * n]);
    const ball = w.addBall({ radius: R, mass: 1, pos: [edge + 0.02, R, b.com[2] + 0.003] });
    const start = overlaps(w, fr).inBall;
    const r = run(w, fr, b, ball, 1.5);
    const end = overlaps(w, fr).inBall;
    check(start > 0.01 && end < 2e-4, `a ball found ${(start * 1e3).toFixed(0)} mm inside the plate is let out (overlap left ${(end * 1e3).toFixed(3)} mm)`);
    check(r.ballStep < 0.3e-3 && r.plateStep < 1e-9 && diff(Array.from(b.com), c0) < 1e-9, `... by creeping, not by a jump (at most ${(r.ballStep * 1e3).toFixed(2)} mm a step; the plate stays put)`);
    check(r.gain < 1.2 * ball.mass * w.gravity * fr.squeezeSpeed * 0.005, `... which costs no more than lifting the ball at ${fr.squeezeSpeed} m/s (largest gain in 5 ms ${r.gain.toExponential(1)} J)`);
  }
  {
    // the plate comes down on a ball that lies on the floor, off its middle
    const mesh = turned(buildPlate({ width: 0.3, height: 0.3, thickness: th, h: 0.02, seed: 3 }), 'x', Math.PI / 2);
    const w = new World({ gravity: 9.81 });
    w.addBody({ mesh, material: glass, offset: [0, 2 * R + th / 2 + 0.012, 0] });
    w.finalize();
    new Fracture(w);
    const fr = new Fragments(w).init();
    const b = fr.rigids[0];
    const ball = w.addBall({ radius: R, mass: 1, pos: [b.com[0] + 0.03, R, b.com[2] - 0.05] });
    check(fr.nRigid === 1 && w.nActiveTets === 0, `the plate is dropped from 12 mm above a ball lying on the floor`);
    const E0 = mechanicalEnergy(w, fr);
    const r = run(w, fr, b, ball, 4);
    const end = overlaps(w, fr);
    check(fr.thaws === 0 && r.plateStep < 0.3e-3 && r.ballStep < 0.3e-3, `it settles without a jump (plate at most ${(r.plateStep * 1e3).toFixed(2)} mm a step beyond its own motion, ball ${(r.ballStep * 1e3).toFixed(2)} mm)`);
    check(r.gain < 1e-4 * E0, `no energy is added (largest gain in 5 ms ${r.gain.toExponential(1)} J of ${E0.toFixed(2)} J)`);
    check(b.asleep && norm(ball.vel) < 0.01, `plate and ball come to rest (plate ${b.asleep ? 'asleep' : 'awake at ' + (norm(b.vel) * 1e3).toFixed(1) + ' mm/s'}, ball ${(norm(ball.vel) * 1e3).toFixed(1)} mm/s)`);
    check(end.inBall < 1e-3 && r.under < 1e-4, `... without sinking into one another (ball ${(end.inBall * 1e3).toFixed(3)} mm into the plate, plate ${(r.under * 1e3).toFixed(3)} mm into the floor)`);
  }
}

log('--- calm is judged from the shape, not from the speed ---');
{
  // shapeChange2: zero for any rigid motion, and (s - 1)^2 <|a|^2> for a uniform scaling by s on top of one
  const rnd = (() => { let k = 12345; return () => ((k = (k * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) - 0.5; })();
  const n = 14, a = [], m = [];
  for (let i = 0; i < n; i++) { a.push([0.2 * rnd(), 0.05 * rnd(), 0.01 * rnd()]); m.push(0.5 + rnd() * 0.8); }
  const M = m.reduce((x, y) => x + y, 0);
  const ca = [0, 1, 2].map((k) => a.reduce((x, p, i) => x + m[i] * p[k], 0) / M);
  // a rotation by 2.3 rad about (1, 2, -1)
  const ax = [1, 2, -1].map((v) => v / Math.sqrt(6)), th = 2.3, c = Math.cos(th), sn = Math.sin(th);
  const rot = (p) => {
    const d = ax[0] * p[0] + ax[1] * p[1] + ax[2] * p[2];
    const cr = [ax[1] * p[2] - ax[2] * p[1], ax[2] * p[0] - ax[0] * p[2], ax[0] * p[1] - ax[1] * p[0]];
    return [0, 1, 2].map((k) => c * p[k] + sn * cr[k] + (1 - c) * d * ax[k]);
  };
  const measure = (scale) => {
    const H = new Float64Array(9); let sr = 0, sa = 0;
    for (let i = 0; i < n; i++) {
      const q = [a[i][0] - ca[0], a[i][1] - ca[1], a[i][2] - ca[2]];
      const r = rot(q).map((v) => scale * v);
      for (let u = 0; u < 3; u++) for (let v = 0; v < 3; v++) H[3 * u + v] += m[i] * r[u] * q[v];
      sr += m[i] * (r[0] ** 2 + r[1] ** 2 + r[2] ** 2); sa += m[i] * (q[0] ** 2 + q[1] ** 2 + q[2] ** 2);
    }
    return { d2: shapeChange2(H, 0, sr, sa, M, new Float64Array(3), new Float64Array(9)), mean2: sa / M };
  };
  const rigid = measure(1), grown = measure(1.01);
  check(rigid.d2 < 1e-15 * rigid.mean2, `a turned copy of a shape is the same shape (mean square distance ${rigid.d2.toExponential(1)} of ${rigid.mean2.toExponential(1)} m2)`);
  approx(grown.d2, 1e-4 * grown.mean2, 1e-9, 'a copy grown by 1% is 1% of its radius of gyration away');
}
{
  // A crumb that spins fast. Its staggered velocities differ from a rigid
  // spin by w^2 r dt/2, which a test on speeds takes for deformation.
  const spin = 520;
  const mesh = buildPlate({ width: 0.06, height: 0.06, thickness: 0.012, h: 0.02, seed: 2 });
  const w = new World({ gravity: 0 });
  w.addBody({ mesh, material: glass, offset: [0, 1, 0] });
  w.finalize();
  new Fracture(w);
  w.fractureEnabled = false;      // (the test is about settling: the crumb is not to be torn apart)
  const fr = new Fragments(w, { maxSpin: 1e9 });   // (... nor slowed down by the spin limiter)
  let r2 = 0, M = 0;
  for (let n = 0; n < w.nNodes; n++) {
    const j = 3 * n, rx = w.x[j], ry = w.x[j + 1] - 1.03;
    w.v[j] = -spin * ry; w.v[j + 1] = spin * rx;
    r2 += w.mass[n] * (rx * rx + ry * ry); M += w.mass[n];
  }
  fr.init();
  const b0 = fr.rigids[0];
  const artefact = 0.5 * spin * spin * Math.sqrt(r2 / M) * w.dtFem;
  check(fr.nRigid === 1 && artefact > fr.calmSpeed, `a ${w.nTets}-element crumb spinning at ${spin} rad/s: its velocities are ${(artefact * 1e3).toFixed(0)} mm/s (rms) off a rigid spin, more than calmSpeed`);
  fr.thaw(b0);
  const t0 = w.time;
  while (fr.nRigid === 0 && w.time < t0 + 0.1) w.step();
  const took = w.time - t0;
  check(fr.nRigid === 1 && took < 3 * fr.calmTime, `deformable, it is recognised as rigid again after ${(took * 1e3).toFixed(1)} ms`);
  const b = fr.rigids.find((x) => x !== null);
  check(Math.abs(norm(b.omega) / spin - 1) < 0.01 && Math.abs(b.omega[2]) > 0.999 * norm(b.omega), `... still spinning as before (${norm(b.omega).toFixed(1)} rad/s about z)`);
}
{
  // A ball that merely slides down a deformable wall is no reason to keep the wall deformable.
  const th = 0.012, R = 0.04;
  const mesh = buildPlate({ width: 0.3, height: 0.3, thickness: th, h: 0.02, seed: 6 });
  const w = new World({ gravity: 9.81 });
  w.addBody({ mesh, material: glass, clamp: (x, y) => y < 0.03 });
  const ball = w.addBall({ radius: R, mass: 1, pos: [0, 0.14, th / 2 + R + 0.001], vel: [0, -0.3, 0] });
  w.finalize();
  new Fracture(w);
  const fr = new Fragments(w).init();
  fr.thaw(fr.rigids[0]);
  check(w.nActiveTets === w.nTets, 'a clamped wall, deformable, and a ball sliding down 1 mm in front of it');
  const t0 = w.time;
  while (w.nActiveTets > 0 && w.time < t0 + 0.2) w.step();
  const took = w.time - t0;
  const speed = norm(ball.vel), gap = ball.pos[2] - R - th / 2;
  check(fr.nStatic === 1 && took < 3 * fr.calmTime, `the wall is frozen again after ${(took * 1e3).toFixed(1)} ms`);
  check(speed > 0.3 && gap < 0.004 && ball.pos[1] > R + 0.02, `... with the ball still on its way down beside it (${speed.toFixed(2)} m/s, ${(gap * 1e3).toFixed(1)} mm away, ${((ball.pos[1] - R) * 1e3).toFixed(0)} mm above the floor)`);
  while (w.time < t0 + 0.4) w.step();
  check(fr.thaws === 1 && fr.nStatic === 1, 'the ball reaches the floor without waking the wall');
}

log('--- clamped wall sleeps until the ball arrives ---');
{
  const th = 0.012;
  const mesh = buildPlate({ width: 0.5, height: 0.6, thickness: th, h: 0.02, seed: 5 });
  const w = new World({ gravity: 9.81 });
  w.addBody({ mesh, material: { ...glass, tipFactor: 0.5 }, clamp: (x, y) => y < 0.03 });
  const R = 0.04;
  const ball = w.addBall({ radius: R, mass: 2, pos: [0, 0.36, 0.5], vel: [0, 0.3, -8] });
  w.finalize();
  new Fracture(w);
  const fr = new Fragments(w).init();
  check(fr.nStatic === 1 && w.nActiveTets === 0, 'the untouched wall is frozen');
  // Simulate a hot list collected immediately before the scan froze the wall.
  w.hotList[0] = 0;
  w.nHot = 1;
  w.fracture.pass();
  check(w.fracture.lastCandidates === 0, 'stale hot elements cannot split frozen bodies');
  w.nHot = 0;
  let steps = 0;
  const t0 = now();
  while (w.nActiveTets === 0 && w.time < 0.2) { w.step(); steps++; }
  const gap = ball.pos[2] - R - th / 2;
  check(w.nActiveTets === w.nTets, `the wall thaws as the ball arrives (t = ${(w.time * 1e3).toFixed(1)} ms after ${steps} coarse steps)`);
  check(fr.counts().pieces === 1, 'the wall is counted as soon as it thaws');
  check(gap > 0 && gap < 0.02, `... before contact, not long before (gap ${(gap * 1e3).toFixed(2)} mm)`);
  const tImpact = w.time;
  let femSteps = 0, maxActive = 0;
  const log2 = [];
  let next = 0;
  // energy is sampled every 5 ms from impact on, the fastest spin with it
  let eLast = mechanicalEnergy(w, fr), eNext = 0.005, worstGain = 0, gainAt = 0, peakSpin = 0;
  const eImpact = eLast;
  while (w.time < tImpact + 1.2) {
    w.step(); femSteps++;
    maxActive = Math.max(maxActive, w.nActiveTets);
    if (w.time - tImpact >= eNext) {
      const e = mechanicalEnergy(w, fr);
      if (e - eLast > worstGain) { worstGain = e - eLast; gainAt = w.time - tImpact; }
      eLast = e; eNext += 0.005;
      for (const r of fr.rigids) if (r !== null && !r.fixed) peakSpin = Math.max(peakSpin, norm(r.omega));
    }
    if (w.time - tImpact >= next) {
      const c = fr.counts();
      log2.push(`    t+${((w.time - tImpact) * 1e3).toFixed(0).padStart(4)} ms  wall ${(now() - t0).toFixed(0).padStart(6)} ms  fem tets ${String(c.fem).padStart(5)} (${c.pieces} pieces)  rigid ${c.rigid} (${c.asleep} asleep)  anchored ${c.anchored}  splits ${w.stats.splits}`);
      next += next < 0.1 ? 0.01 : 0.1;
    }
  }
  for (const l of log2) log(l);
  const c = fr.counts();
  check(w.stats.splits > 50, `the wall breaks (${w.stats.splits} node splits)`);
  check(c.rigid > 5, `debris has become rigid bodies (${c.rigid})`);
  check(c.fem === 0, `nothing is left deformable 1.2 s after impact (${c.fem} tets)`);
  check(c.anchored >= 1, `what is left of the wall is frozen in place (${c.anchored} piece(s))`);
  fr.syncPositions();
  let bad = 0, low = 0;
  for (let n = 0; n < w.nNodes; n++) {
    if (w.nodeHead[n] < 0) continue;
    for (let k = 0; k < 3; k++) if (!Number.isFinite(w.x[3 * n + k])) bad++;
    if (w.x[3 * n + 1] < -0.005) low++;
  }
  check(bad === 0, 'all positions finite');
  check(low === 0, `nothing has sunk into the floor (${low} nodes below -5 mm)`);
  log(`    total: ${femSteps} steps, ${(now() - t0).toFixed(0)} ms wall-clock for ${(w.time * 1e3).toFixed(0)} ms simulated; freezes ${fr.freezes}, thaws ${fr.thaws}`);

  // let the debris come to rest
  const awake = () => { let k = 0; for (const r of fr.rigids) if (r !== null && !r.fixed && !r.asleep) k++; return k; };
  while (w.time < tImpact + 5 && (w.nActiveTets > 0 || awake() > 0)) {
    w.step();
    if (w.time - tImpact >= eNext) {
      const e = mechanicalEnergy(w, fr);
      if (e - eLast > worstGain) { worstGain = e - eLast; gainAt = w.time - tImpact; }
      eLast = e; eNext += 0.005;
      for (const r of fr.rigids) if (r !== null && !r.fixed) peakSpin = Math.max(peakSpin, norm(r.omega));
    }
  }
  const end = fr.counts(), at = overlaps(w, fr);
  check(end.fem === 0 && end.asleep === end.rigid, `all debris comes to rest (${end.asleep} of ${end.rigid} pieces asleep ${((w.time - tImpact) * 1e3).toFixed(0)} ms after impact)`);
  check(worstGain < 1e-3 * eImpact, `total energy never rises from impact to rest (largest gain in 5 ms: ${worstGain.toExponential(1)} J of ${eImpact.toFixed(1)} J${worstGain > 0 ? `, at t+${(gainAt * 1e3).toFixed(0)} ms` : ''}; ${eLast.toFixed(1)} J left)`);
  check(peakSpin <= fr.maxSpin * (1 + 1e-9), `no debris spins faster than the limiter allows (peak ${peakSpin.toFixed(1)} rad/s)`);
  check(at.underFloor < 1e-4, `nothing rests below the floor (${(at.underFloor * 1e3).toFixed(3)} mm)`);
}
summary('fragments_test');
