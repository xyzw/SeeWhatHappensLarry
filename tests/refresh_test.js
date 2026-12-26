import { check, approx, summary } from './harness.js';
import { World } from '../src/sim/world.js';
import { Fragments } from '../src/sim/fragments.js';
import { getMaterial } from '../src/sim/materials.js';

function piece(fixed) {
  const mesh = {
    X: Float64Array.of(0,0,0, .05,0,0, 0,.04,0, 0,0,.03),
    tets: Int32Array.of(0,1,2,3),
  };
  const w = new World();
  w.addBody({mesh, offset:[.1,.5,-.2], material:getMaterial('rubber'), clamp:() => fixed});
  w.finalize();
  const fr = new Fragments(w).init(), b = fr.rigids[0];
  b.radius = 1; b.minZ = -1; b.maxZ = 1;
  return {w, fr, b};
}

{
  const {w, fr, b} = piece(false);
  b.q.set([.5,-.5,.5,.5]);
  b.L.set([1e-5,-2e-5,3e-5]);
  const com = b.com.slice(), L = b.L.slice();
  // A shear shifts the principal axes without moving the centre of mass.
  for (let j = 0; j < b.r0.length; j += 3) b.r0[j] += .6 * b.r0[j+1];
  const expected = new Float64Array(b.r0.length), R = new Float64Array(9);
  fr._rotation(b, R);
  for (let j = 0; j < b.r0.length; j += 3) {
    for (let k = 0; k < 3; k++) expected[j+k] = com[k] + R[3*k]*b.r0[j] +
      R[3*k+1]*b.r0[j+1] + R[3*k+2]*b.r0[j+2];
  }
  b.synced = false;
  fr.refreshShape(b);
  fr._sync(b);
  check(expected.every((p,i) => Math.abs(w.x[i]-p) < 1e-13),
    'changing principal axes preserves the rotated, recovered shape');
  check(com.every((v,k) => v === b.com[k] && L[k] === b.L[k]),
    'refresh preserves centre of mass and angular momentum');

  // Independently evaluate I omega from the world-space point masses.
  const sum = [0,0,0], omega = b.omega;
  let radius = 0;
  for (const n of b.nodes) {
    const r = com.map((c,k) => w.x[3*n+k]-c);
    const d = Math.hypot(...r), dot = r[0]*omega[0] + r[1]*omega[1] + r[2]*omega[2];
    radius = Math.max(radius, d);
    for (let k = 0; k < 3; k++) sum[k] += w.mass[n]*(d*d*omega[k] - dot*r[k]);
  }
  check(sum.every((v,k) => Math.abs(v-L[k]) < 1e-15), 'spin uses the recovered inertia');
  approx(b.radius, radius, 1e-12, 'free body loses its extra collision margin');
}

{
  const {w, fr, b} = piece(true);
  w.x[11] -= .01; b.r0[11] -= .01;
  fr.refreshShape(b);
  approx(b.minZ, -.2, 1e-12, 'back depth follows the fixed geometry');
  approx(b.maxZ, -.18, 1e-12, 'front depth follows the fixed geometry');
  approx(b.radius, Math.hypot(.0375,.01,.0075), 1e-12, 'fixed body loses its extra collision margin');
}
summary('refresh_test');
