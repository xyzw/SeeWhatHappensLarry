import { check, approx, summary } from './harness.js';
import { limitDent } from '../src/sim/dent.js';
import { LaneSim } from '../src/sim/lane.js';
import { getMaterial } from '../src/sim/materials.js';
import { TP, TP_VOL } from '../src/sim/world.js';

// Two unit tetrahedra share the z=0 face. A prior hit has already
// compressed the upper one to half its original volume.
const pair = {
  x: [0,0,0, 1,0,0, 0,1,0, 0,0,.5, 0,0,-1],
  tet: [0,1,2,3, 0,2,1,4],
  tp: new Float64Array(2*TP),
};
pair.tp[TP_VOL] = pair.tp[TP+TP_VOL] = 1/6;
const bend = [0,0,0,.8,-1];
approx(limitDent(pair,[1,0],bend,0,0,-1), .5, 1e-12,
  'the most compressed element limits the entire dent using its rest volume');
approx(limitDent(pair,[1],bend,0,0,-1), .9, 1e-12,
  'the limiter considers just the impacted body');
check(limitDent(pair,[0,1],bend,1,0,0) === 1, 'a pure shear preserves volume');
check(limitDent(pair,[0,1],[1,1,1,1,1],0,0,-1) === 1, 'a translation is unrestricted');

function minVolumeRatio(w) {
  let min = Infinity;
  const { x, tet } = w;
  for (let i = 0; i < w.nTets; i++) {
    const a = 3*tet[4*i], b = 3*tet[4*i+1], c = 3*tet[4*i+2], d = 3*tet[4*i+3];
    const ux = x[b]-x[a], uy = x[b+1]-x[a+1], uz = x[b+2]-x[a+2];
    const vx = x[c]-x[a], vy = x[c+1]-x[a+1], vz = x[c+2]-x[a+2];
    const sixV = (uy*vz-uz*vy)*(x[d]-x[a]) + (uz*vx-ux*vz)*(x[d+1]-x[a+1])
      + (ux*vy-uy*vx)*(x[d+2]-x[a+2]);
    min = Math.min(min, sixV / (6*w.tp[TP*i+TP_VOL]));
  }
  return min;
}

const pot = new LaneSim({realtime:true, material:getMaterial('clay'), wall:{shape:'pot',h:.01,seed:7}});
let min = Infinity;
for (let i = 1; i <= 6; i++) {
  pot.shoot();
  pot.advance(.14*i, Infinity);
  pot.fragments.syncPositions();
  min = Math.min(min, minVolumeRatio(pot.world));
}
check(min >= .1-1e-9 && min < .95, 'repeated shots dent the curved clay wall without folding it');

const vase = new LaneSim({realtime:true, material:getMaterial('lead'), drop:{height:3,tilt:45},
  wall:{shape:'vase',h:.01,thickness:.024,seed:7}});
vase.drop();
vase.advance(vase.release.flightTime, Infinity);
vase.fragments.syncPositions();
min = minVolumeRatio(vase.world);
check(min >= .1-1e-9 && min < .95, 'a tilted lead vase deforms without inverting at floor contact');
summary('dent_test');
