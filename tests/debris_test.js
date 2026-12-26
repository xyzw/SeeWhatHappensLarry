import { check, approx, summary } from './harness.js';
import { World } from '../src/sim/world.js';
import { Fragments } from '../src/sim/fragments.js';
import { getMaterial } from '../src/sim/materials.js';

// An equilateral base above a single contact point on the vertical axis.
// With four equal nodal masses both horizontal moments of inertia are equal.
const h = .04, r = .025, s = Math.sqrt(3) * r / 2;
const mesh = {
  X: Float64Array.of(0,0,0, r,h,0, -r/2,h,s, -r/2,h,-s),
  tets: Int32Array.of(0,1,3,2),
};
const d = 3*h/4, inertiaPerMass = 3*h*h/16 + 3*r*r/8;

function shard(mu) {
  const w = new World({gravity:0, groundY:.06, groundFriction:mu, groundRestitution:.2});
  w.addBody({mesh, material:getMaterial('glass'), offset:[0,w.groundY,0]});
  w.finalize();
  new Fragments(w, {maxSpin:Infinity, crumbTets:0}).init();
  return w;
}

// The normal impulse acts through the centre of mass. The horizontal
// impulse slows the centre and spins the shard about the contact point.
for (const mu of [.2, .7]) {
  const w = shard(mu), fr = w.fragments, b = fr.rigids[0];
  b.vel.set([1.5,-1.6,-2]);
  w.step();
  const dv = Math.min(mu * 1.6 * 1.2, 2.5 / (1 + d*d/inertiaPerMass));
  approx(b.vel[1], .32, 1e-12, 'floor restitution at friction ' + mu);
  approx(b.vel[0], 1.5 - .6*dv, 1e-12, 'horizontal X impulse at friction ' + mu);
  approx(b.vel[2], -2 + .8*dv, 1e-12, 'horizontal Z impulse at friction ' + mu);
  const spin = d * dv / inertiaPerMass * (1 - 3*w.dtLast);
  approx(b.omega[0], -.8*spin, 1e-12, 'spin about X at friction ' + mu);
  approx(b.omega[2], -.6*spin, 1e-12, 'spin about Z at friction ' + mu);
  fr.syncPositions();
  approx(w.x[1], w.groundY, 1e-12, 'the synchronized tip lies on the raised floor');
}

{
  const w = shard(.5), fr = w.fragments;
  fr.thawAll();
  w.v[0] = 2;
  w.addBall({radius:.01, mass:1, pos:[0,w.groundY,.011], vel:[0,0,-2]});
  fr.scan(true);
  check(w.nActiveTets === 1, 'normal settling keeps a disturbed piece deformable');
  fr.scan(true, w.time, true);
  check(!w.nActiveTets && !w.nActiveNodes && fr.nRigid === 1,
    'explicit condensation transfers the whole piece despite an approaching ball');
  const b = fr.rigids[0];
  approx(b.vel[0], .5, 1e-12, 'condensation preserves linear momentum');
  approx(b.L[2], .5*b.mass*d, 1e-12, 'condensation preserves angular momentum');
}
summary('debris_test');
