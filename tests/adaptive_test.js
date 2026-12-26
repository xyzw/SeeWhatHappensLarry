import { check, approx, summary } from './harness.js';
import { World } from '../src/sim/world.js';
import { LaneSim, DEFAULT_WALL } from '../src/sim/lane.js';
import { buildPlate, meshStats } from '../src/sim/platemesh.js';
import { getMaterial } from '../src/sim/materials.js';

const glass = getMaterial('glass');
const focus = { aim: [0, .36], radius: .072, outer: .025 };

// With a single tetrahedron the analytic frequency and the independent
// cell eigensolver must agree, even for a highly skewed element.
for (const vertex of [[0, 0, .01], [.013, -.009, .003]]) {
  const mesh = {
    X: Float64Array.of(0, 0, 0, .02, 0, 0, 0, .03, 0, ...vertex),
    tets: Int32Array.of(0, 1, 2, 3),
  };
  const w = new World({ gravity: 0, groundY: -1, massScaleBudget: 0 });
  w.addBody({ mesh, material: glass });
  w.finalize();
  const body = w.bodies[0];
  approx(body.omegaRef, body.omegaMax, 1e-9, 'single-element frequency matches the cell eigenvalue');
  w.x[3] *= 1.2;
  w.step();
  check(w.dtLast < .9 * w.dtFem, 'stretch shortens the step before integration');
  w.x.set(w.X);
  w.v.fill(0);
  w.step();
  check(w.dtLast === w.dtFem, 'unloading restores the nominal step');
}

// Include a patch clipped at two edges and a plate with internal layers.
for (const [h, aim, layers] of [[.01, focus.aim, 1], [.008, [.24, .584], 2]]) {
  const wall = { ...DEFAULT_WALL, h, layers, focus: { ...focus, aim } };
  const mesh = buildPlate(wall);
  const stats = meshStats(mesh);
  approx(stats.volume, wall.width * wall.height * wall.thickness, 1e-10, 'graded mesh covers the whole plate');
  check(stats.minVolume > 0 && stats.minAltitude > .001, 'all graded tetrahedra have positive volume and adequate height');
  const { pts, tris } = mesh.tri2d;
  let inner = 0, outer = 0, ni = 0, no = 0;
  for (let i = 0; i < tris.length; i++) {
    const a = 2 * tris[i], b = 2 * tris[i % 3 === 2 ? i - 2 : i + 1];
    const r = Math.hypot(pts[a] - aim[0], pts[a + 1] - aim[1]);
    const d = Math.hypot(pts[b] - pts[a], pts[b + 1] - pts[a + 1]);
    if (r < focus.radius) { inner += d; ni++; }
    if (r > .21) { outer += d; no++; }
  }
  approx(inner / ni, h, .15, 'fine edges resolve the impact region');
  approx(outer / no, focus.outer, .15, 'far edges remain coarse');
  const w = new World();
  w.addBody({ mesh, material: glass });
  w.finalize();
  const b = w.bodies[0];
  check(w.maxNodes === 2 * w.nTets, 'capacity allows six private nodes per prism');
  check(mesh.massBudgetFraction > 0 && mesh.massBudgetFraction < .065 &&
    b.addedMass <= b.mass * .02 * mesh.massBudgetFraction, 'added mass is bounded by the clipped patch mass budget');
}

{
  const cache = {};
  const config = { material: glass, wall: { h: .008, focus } };
  const lane = new LaneSim(config, cache);
  const spectrum = cache.last, mesh = cache.mesh;
  const w = lane.world;
  check(w.nTets < 8000, '8 mm patch fits in fewer than 8000 tetrahedra');
  const ball = lane.shoot({ mass: 5, speed: 24, radius: .05, standoff: .1, aim: focus.aim });
  let shortest = Infinity;
  while (w.time < .011 && w.stepCount < 8000) {
    w.step();
    if (w.lastFemStep) shortest = Math.min(shortest, w.lastFemStep);
  }
  const f = lane.frame();
  check(w.time >= .011 && shortest > .3 * w.dtFem && shortest < .99 * w.dtFem, 'fast impact advances with bounded step reduction');
  check(f.stats.splits > 100 && w.nNodes <= w.maxNodes && f.pos.every(Number.isFinite) &&
    f.balls.every(Number.isFinite) && Math.abs(ball.vel[2]) < 24, 'fine glass fractures and slows the ball without losing finite positions');
  const reset = new LaneSim(config, cache);
  check(cache.mesh === mesh && cache.last === spectrum, 'reset reuses the mesh and both spectra');
  check(reset.time === 0 && reset.world.nNodes === mesh.nNodes && reset.world.stats.splits === 0 &&
    reset.world.tet.every((v, i) => v === mesh.tets[i]) && reset.world.rateStep.every(v => v === -1),
    'reset removes all cracks and strain history');
  const direct = new LaneSim({ ...config, world: { filteredDamping: false } }, cache);
  check(w.dtFem > direct.world.dtFem && w.fractureTau === direct.world.fractureTau,
    'filtered damping lengthens the step while preserving the fracture test interval');
  const changed = new LaneSim({ ...config, material: { ...glass, density: 2 * glass.density } }, cache);
  check(cache.mesh === mesh && cache.last !== spectrum, 'density changes invalidate both spectra');
  approx(changed.world.dtFem / w.dtFem, Math.SQRT2, 1e-9, 'step scales with square root of density');
  new LaneSim({ ...config, wall: { ...config.wall, focus: { ...focus, aim: [.17, .2] } } }, cache);
  check(cache.mesh !== mesh, 'moving the fine patch invalidates the mesh');
  reset.world.rateStep.fill(reset.world.stepCount);
  reset.world.rateMemory.fill(NaN);
  reset.fragments.thawAll();
  reset.world.step();
  check(reset.world.v.every(Number.isFinite), 'immediate thaw ignores all pre-freeze damping history');
}

// Compare before any tearing. Crack topology is discontinuous with respect
// to time step, so an exact match after splitting would be a poor criterion.
for (const material of ['steel', 'polycarbonate']) {
  function shot(world) {
    const lane = new LaneSim({ material: getMaterial(material), wall: { h: .025 }, world });
    const ball = lane.shoot({ speed: 4, standoff: .06 });
    lane.advance(.023, Infinity);
    return { speed: ball.vel[2], splits: lane.stats().splits, steps: lane.steps };
  }
  const fast = shot({});
  const reference = shot({ safety: .3, filteredDamping: false });
  check(!fast.splits && !reference.splits && fast.steps < .4 * reference.steps,
    `${material} dents without splitting in fewer than 40% of the reference steps`);
  approx(fast.speed, reference.speed, .02, `${material} projectile speed agrees with small-step reference`);
}

summary('adaptive_test');
