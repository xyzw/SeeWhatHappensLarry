import { check, approx, summary } from './harness.js';
import { World } from '../src/sim/world.js';
import { Fracture } from '../src/sim/fracture.js';
import { Fragments } from '../src/sim/fragments.js';
import { getMaterial } from '../src/sim/materials.js';

const a = .02, vol = a ** 3 / 6, alpha = .8, tau = .04;
const mesh = {
  X: Float64Array.of(0,0,0, a,0,0, 0,a,0, 0,0,a),
  tets: Int32Array.of(0,1,2,3),
};
const base = { ...getMaterial('glass'), toughness: 4e5, toughnessVar: 0, damping: 0 };
const material = { ...base, relaxation: alpha, relaxTime: tau };

function sample(mat = material, world = {}, held = true) {
  const w = new World({ gravity: 0, groundY: -1, ...world });
  w.addBody({ mesh, material: mat, clamp: () => held });
  return w.finalize();
}

// Prescribe a finite, exactly trace-free Green strain diag(e, -e, 0).
function stretch(w, e) {
  w.x[3] = a * Math.sqrt(1 + 2 * e);
  w.x[7] = a * Math.sqrt(1 - 2 * e);
}

// Recover Sxx from the actual reaction on the x vertex, f = -V F S grad N.
function reaction(w) {
  w.f.fill(0);
  w._elementForces();
  return -w.f[3] * a * a / (vol * w.x[3]);
}

const e = .002;
{
  const w = sample(), fracture = new Fracture(w);
  const s = 2 * w.bodies[0].mu * e, u = vol * s * e;
  w.collectHot = true;
  stretch(w, e);
  approx(reaction(w), s, 1e-11, 'instantaneous shear response');
  check(w.nHot === 1, 'instantaneous stress clears the fracture screen');
  approx(w.energy().elastic, u, 1e-11, 'both springs initially store energy');
  w.time = tau;
  const held = s * (1 - alpha + alpha * Math.exp(-1));
  // These two readers run before forces, just as at the start of a step.
  fracture._stress(0, fracture.cache, 0);
  approx(fracture.cache[9], held, 1e-11, 'fracture sees relaxation before the force pass');
  approx(w.energy().elastic, u * (1 - alpha + alpha * Math.exp(-2)), 1e-11,
    'recoverable energy uses the remaining Maxwell spring strain');
  approx(reaction(w), held, 1e-11, 'held stress decays with the specified time constant');
  check(w.nHot === 0, 'relaxed stress drops below the fracture screen');
  approx(Math.sqrt(w.sNorm2[0] / 2), held, 1e-11, 'display uses relaxed stress');
  const again = reaction(w);
  check(again === reaction(w) && Math.abs(again / held - 1) < 1e-11,
    'repeated evaluations at one time do not advance the history');
  w.x.set(w.X);
  const released = -s * alpha * (1 - Math.exp(-1));
  approx(reaction(w), released, 1e-11, 'instantaneous release leaves a reverse stress');
  w.time += .5 * tau;
  approx(reaction(w), released * Math.exp(-.5), 1e-11, 'reverse stress recovers after release');
  approx(w.energy().elastic, u * alpha * (1 - Math.exp(-1)) ** 2 * Math.exp(-1),
    1e-11, 'release leaves only Maxwell spring energy');
  check(w.plasticStrain(0) === 0, 'relaxation creates no permanent plastic strain');
}

for (const times of [[1], [.000001, .03, .7, .91, 1]]) {
  const w = sample();
  reaction(w);
  let stress;
  for (const t of times) {
    stretch(w, t * e);
    w.time = t * tau;
    stress = reaction(w);
  }
  approx(stress, 2 * w.bodies[0].mu * e * (1 - alpha * Math.exp(-1)), 1e-11,
    'linear strain ramp agrees with the exact solution in ' + times.length + ' steps');
}

{
  const w = sample();
  w.x[3] = w.x[7] = w.x[11] = 1.1 * a;
  const pressure = reaction(w);
  w.time = 100 * tau;
  approx(reaction(w), pressure, 1e-12, 'pure bulk stress does not relax');
}

{
  // Simple shear has a finite normal strain as well as an off-diagonal
  // component. A quarter turn rotates the reaction, preserving both.
  const w = sample();
  w.x[6] = .3 * a;
  reaction(w);
  w.time = tau;
  reaction(w);
  const before = w.f.slice(), energy = w.energy().elastic;
  for (let i = 0; i < 12; i += 3) {
    const x = w.x[i];
    w.x[i] = -w.x[i + 1];
    w.x[i + 1] = x;
  }
  w.f.fill(0);
  w._elementForces();
  approx(w.f[7], before[6], 1e-12, 'shear reaction follows a finite rigid rotation');
  approx(w.energy().elastic, energy, 1e-12, 'rotation preserves stored energy');
}

{
  const w = sample({ ...material, gamma1: .01, gamma2: .2 });
  stretch(w, .02);
  const initial = reaction(w), plastic = w.plasticStrain(0);
  w.time = 20 * tau;
  approx(reaction(w), initial * (1 - alpha + alpha * Math.exp(-20)), 1e-11,
    'only the recoverable part of a yielded strain relaxes');
  check(plastic > 0 && Math.abs(w.plasticStrain(0) - plastic) < 1e-12, 'plastic strain survives a hold');
}

{
  const w = sample();
  stretch(w, e);
  const s = reaction(w);
  const fragments = new Fragments(w).init();
  check(!w.nActiveTets, 'the strained element freezes while anchored');
  while (w.time < tau) w.step();
  fragments.thawAll();
  approx(reaction(w), s * (1 - alpha + alpha * Math.exp(-w.time / tau)), 1e-11,
    'the frozen interval contributes to relaxation on reactivation');
}

{
  const plain = sample(base);
  check(!plain.maxwell && !sample({ ...material, relaxation: 0 }).maxwell &&
    !sample({ ...material, relaxTime: 0 }).maxwell, 'disabled branches need no history');
  const w = sample();
  check(w.dtFem === plain.dtFem, 'nominal step uses the instantaneous modulus');
  stretch(w, .18);
  reaction(w);
  w.time = 40 * tau;
  reaction(w);
  check(w._stableDt() < .95 * w.dtFem, 'adaptive step still accounts for a relaxed stretch');
}

{
  const w = new World({ gravity: 0 });
  w.addBody({ mesh, material: base });
  w.addBody({ mesh, material, offset: [1,0,0] });
  w.finalize();
  stretch(w, e);
  w.x[15] = 1 + w.x[3];
  w.x[19] = w.x[7];
  reaction(w);
  const initial = w.sNorm2[0];
  w.time = tau;
  reaction(w);
  check(w.sNorm2[0] === initial, 'ordinary tets sharing a world retain their elastic law');
  approx(Math.sqrt(w.sNorm2[1] / initial), 1 - alpha + alpha * Math.exp(-1), 1e-10,
    'a later body indexes its own relaxation history');
  const reduced = new World();
  reduced.addBody({ mesh, material });
  reduced.finalize({ impulseOnly: true });
  check(!reduced.maxwell, 'the reduced impact solver skips FEM history allocation');
}

for (const options of [{}, { safety: .3, filteredDamping: false }]) {
  // Include a relaxation time shorter than the step. A lagged explicit
  // dashpot update would be unstable in this regime.
  const w = sample({ ...material, relaxation: .95, relaxTime: 1e-6 }, options, false);
  stretch(w, .01);
  const initial = w.energy().elastic;
  let peak = initial;
  for (let i = 0; i < 1000; i++) {
    w.step();
    peak = Math.max(peak, w.energy().total);
  }
  check(w.dtFem > 1e-6 && peak < 5 * initial && w.energy().total < initial,
    'short relaxation remains bounded at safety ' + w.safety);
}

summary('viscoelastic_test');
