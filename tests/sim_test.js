import { log, check, approx, summary, now } from './harness.js';
import { buildPlate } from '../src/sim/platemesh.js';
import { World, TP } from '../src/sim/world.js';
import { Fracture } from '../src/sim/fracture.js';
import { getMaterial, lame, yieldStress } from '../src/sim/materials.js';
import { mulberry32 } from '../src/sim/rng.js';

function makeWorld(matOverrides = {}, opts = {}) {
  const mesh = buildPlate({ width: 0.5, height: 0.6, thickness: 0.012, h: opts.h ?? 0.02, layers: opts.layers ?? 1, seed: 5 });
  const w = new World({ gravity: opts.gravity ?? 0, safety: opts.safety ?? 0.6, groundY: -100 });
  const material = { ...getMaterial('glass'), ...matOverrides };
  w.addBody({ mesh, material, clamp: opts.clamp ?? null });
  w.finalize();
  return w;
}

log('--- time step and energy conservation (no damping, free plate) ---');
{
  const w = makeWorld({ damping: 0, toughness: 1e30 });
  const b = w.bodies[0];
  log(`nodes ${w.nNodes}, tets ${w.nTets}, dt ${w.dt.toExponential(3)} s, c_p ${b.wavespeed.toFixed(0)} m/s, omegaMax ${b.omegaMax.toExponential(3)}, mass-scaling added ${(100 * b.addedMass / b.mass).toFixed(2)}%`);
  // A smooth bending/twisting velocity field: symplectic Euler conserves a
  // shadow energy that is close to the true one only for modes with w*dt << 1.
  for (let n = 0; n < w.nNodes; n++) {
    const X = w.X[3 * n], Y = w.X[3 * n + 1];
    w.v[3 * n + 2] = 0.3 * Math.sin(Math.PI * X / 0.5) * Math.cos(Math.PI * Y / 0.6);
    w.v[3 * n] = 0.05 * Math.cos(2 * Math.PI * Y / 0.6);
  }
  const mom = () => { let px = 0, py = 0, pz = 0; for (let n = 0; n < w.nNodes; n++) { px += w.mass[n] * w.v[3 * n]; py += w.mass[n] * w.v[3 * n + 1]; pz += w.mass[n] * w.v[3 * n + 2]; } return [px, py, pz]; };
  const p0 = mom();
  const e0 = w.energy().total;
  let maxDrift = 0;
  const t0 = now();
  const steps = 6000;
  for (let s = 0; s < steps; s++) {
    w.step();
    if (s % 50 === 0) maxDrift = Math.max(maxDrift, Math.abs(w.energy().total - e0) / e0);
  }
  const ms = now() - t0;
  const e1 = w.energy();
  log(`E0 ${e0.toExponential(4)} -> E ${e1.total.toExponential(4)} (kin ${e1.kinetic.toExponential(3)}, el ${e1.elastic.toExponential(3)}), max deviation ${(100 * maxDrift).toFixed(3)}%`);
  log(`perf (undamped): ${(ms / steps * 1000).toFixed(1)} us/step, ${(ms / steps / w.nTets * 1e6).toFixed(1)} ns/tet/step`);
  check(maxDrift < 0.01, 'energy conserved within 1% over 6000 steps');
  check(e1.elastic > 0.05 * e0, 'kinetic energy is being exchanged with elastic energy');
  const p1 = mom();
  const dp = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
  const pscale = b.mass * 0.3;
  check(dp < 1e-9 * pscale, `linear momentum conserved (|dp| ${dp.toExponential(2)})`);
}

log('--- damped step cost ---');
{
  const w = makeWorld({ damping: 0.25, toughness: 1e30 });
  for (let n = 0; n < w.nNodes; n++) w.v[3 * n + 2] = 0.3 * Math.sin(Math.PI * w.X[3 * n] / 0.5);
  const t0 = now();
  for (let s = 0; s < 3000; s++) w.step();
  const ms = now() - t0;
  log(`perf (damped): ${(ms / 3000 * 1000).toFixed(1)} us/step, ${(ms / 3000 / w.nTets * 1e6).toFixed(1)} ns/tet/step`);
}

log('--- how close is the time step to the real stability limit? ---');
{
  // Deliberately exceed the predicted limit. Sample often enough to stop
  // a divergent run before it overflows or the clock loses precision.
  function excite(w) {
    const rng = mulberry32(2);
    for (let i = 0; i < 3 * w.nNodes; i++) w.v[i] = (rng() - .5) * .2;
    const e0 = w.energy().total;
    let ratio = 1;
    for (let s = 1; s <= 4000; s++) {
      w.step();
      if (s % 8 === 0) {
        ratio = w.energy().total / e0;
        if (!(ratio < 10)) break;
      }
    }
    return ratio;
  }
  for (const safety of [0.9, 1.0, 1.1, 1.3]) {
    const w = makeWorld({ damping: 0, toughness: 1e30 }, { safety });
    const blew = !(excite(w) < 10);
    log(`safety ${safety}: ${blew ? 'UNSTABLE' : 'stable'}`);
    if (safety === 0.9) check(!blew, 'undamped random velocities remain bounded at the default safety factor');
  }
  for (const xi of [0.25, 0.5]) {
    for (const safety of [0.9, 1.1, 1.3]) {
      const w = makeWorld({ damping: xi, toughness: 1e30 }, { safety });
      const ratio = excite(w);
      log(`damping xi ${xi}, safety ${safety}: ${ratio < 10 ? 'stable' : 'UNSTABLE'} (energy ratio ${ratio.toExponential(2)}), dt ${w.dt.toExponential(3)}`);
      if (safety === 0.9) check(ratio < 1, `damping ${xi} dissipates energy at the default safety factor`);
    }
  }
}

log('--- separation tensor reads as tensile stress under uniaxial tension ---');
for (const h of [0.03, 0.02, 0.012]) {
  const w = makeWorld({ damping: 0, toughness: 1e30 }, { h });
  const fr = new Fracture(w);
  const mat = w.bodies[0].material;
  const e = 2e-4, nu = mat.poisson;
  for (let n = 0; n < w.nNodes; n++) {
    w.x[3 * n] = w.X[3 * n] * (1 + e);
    w.x[3 * n + 1] = w.X[3 * n + 1] * (1 - nu * e);
    w.x[3 * n + 2] = w.X[3 * n + 2] * (1 - nu * e);
  }
  const want = mat.young * e;
  const dir = new Float64Array(3);
  let mn = Infinity, mx = 0, sum = 0, cnt = 0, worstAlign = 1;
  for (let n = 0; n < w.nNodes; n++) {
    if (Math.abs(Math.abs(w.X[3 * n]) - 0.25) < 1e-9) continue;   // faces whose normal is the load axis
    const s = fr.nodeSeparation(n, dir) / want;
    mn = Math.min(mn, s); mx = Math.max(mx, s); sum += s; cnt++;
    worstAlign = Math.min(worstAlign, Math.abs(dir[0]));
  }
  log(`h=${h}: sigma_n / (E eps) over ${cnt} nodes: min ${mn.toFixed(4)}, mean ${(sum / cnt).toFixed(4)}, max ${mx.toFixed(4)}; worst |n.x| ${worstAlign.toFixed(4)}`);
  check(mn > 0.98 && mx < 1.02, `normalised separation equals the applied stress on mesh h=${h}`);
}
summary('sim_test');
