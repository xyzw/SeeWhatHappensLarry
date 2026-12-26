import { check, approx, summary } from './harness.js';
import { LaneSim } from '../src/sim/lane.js';
import { getMaterial } from '../src/sim/materials.js';

const cache = {};
const glass = getMaterial('glass');
const plate = { material:glass, wall:{shape:'plate', h:.025} };
const vase = { material:glass, wall:{shape:'vase', h:.025} };
const fixture = new LaneSim(plate, cache).frame();

function clearance(pos) {
  let low = Infinity;
  for (let j = 1; j < pos.length; j += 3) low = Math.min(low, pos[j]);
  return low;
}

// Check the tilt using relative positions, independent of the pivot chosen
// to place the object at the requested height. The plate tips about X so
// that a 90-degree release hits face down. Vessels tip about Z.
function tilted(pos, ref, degrees, plate) {
  const a = degrees * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  for (let i = 0; i < ref.length; i += 3) {
    const x = ref[i]-ref[0], y = ref[i+1]-ref[1], z = ref[i+2]-ref[2];
    const tx = plate ? x : c*x-s*y, ty = plate ? c*y-s*z : s*x+c*y, tz = plate ? s*y+c*z : z;
    if (Math.hypot(pos[i]-pos[0]-tx, pos[i+1]-pos[1]-ty, pos[i+2]-pos[2]-tz) > 1e-6) return false;
  }
  return pos.length === ref.length;
}

function impact(shape, material = glass, height = 1, tilt = 18, upright) {
  const label = `${material.key} ${shape} from ${height} m`;
  const sim = new LaneSim({material, wall:{shape,h:.025}, drop:{height,tilt}}, cache);
  const w = sim.world, start = sim.frame();
  sim.advance(.01, Infinity);
  check(!start.busy && sim.time === 0 && !start.balls.length && !start.stats.anchored && !w.clamped.some(Boolean),
    label + ' waits for release without a projectile or clamps');
  approx(clearance(start.pos), height, 1e-6, label + ' has the prescribed clearance');
  if (upright) check(tilted(start.pos, upright, tilt, shape === 'plate'), label + ' has the requested tilt');

  sim.drop();
  check(sim.busy(), label + ' starts moving on release');
  const g = 9.81, hit = Math.sqrt(2 * height / g);
  sim.advance(hit / 2, Infinity);
  const mid = sim.frame(), fall = height / 4;
  check(mid.stats.rigid === 1 && !mid.stats.activeTets && !mid.stats.splits &&
    mid.pos.every((p,i) => Math.abs(p-start.pos[i] + (i%3 === 1 ? fall : 0)) < 1e-6),
    label + ' falls under gravity without deformation or lateral motion');

  // Stop at the handoff, before the first contact impulse changes velocity.
  sim.advance(hit, Infinity);
  check(w.nActiveTets === w.nTets && Math.abs(sim.time-hit) < 1e-6 && Math.abs(clearance(sim.frame().pos)) < 1e-6,
    label + ' wakes the deformable solver at the expected landing time');
  const speed = Math.sqrt(2 * g * height);
  check(w.v.subarray(0, 3*w.nNodes).every((v,i) => Math.abs(v + (i%3 === 1 ? speed : 0)) < 1e-6),
    label + ' transfers the free-fall velocity to every node');

  sim.advance(hit + .002, Infinity);
  sim.viewMode = 'plastic';
  const f = sim.frame();
  check(f.pos.every(Number.isFinite) && clearance(f.pos) >= -1e-6 && !f.balls.length,
    label + ' stays finite and above the floor during impact');
  if (material.key === 'glass' && height === 1) {
    check(f.stats.splits > 10 && f.topo?.flatKind.some(k => k === 1),
      label + ' fractures and exposes crack faces');
  }
  return f;
}

impact('plate', glass, 1, 90, fixture.pos);
const back = new LaneSim(plate, cache).frame();
check(!back.busy && back.stats.anchored === 1 && back.pos.every((x,i) => x === fixture.pos[i]),
  'resetting a dropped plate restores the original clamped fixture');
impact('pot');
impact('bowl');
impact('bowl', glass, .1, 0);
impact('sculpture');

const upright = new LaneSim(vase, cache).frame().pos;
const shattered = impact('vase', glass, 1, 18, upright);
const continuous = new LaneSim({...vase, drop:{height:1, tilt:18}}, cache);
continuous.drop();
continuous.advance(Math.sqrt(2/9.81) + .002, Infinity);
const replay = continuous.frame();
check(replay.nNodes === shattered.nNodes && replay.pos.every((x,i) => x === shattered.pos[i]),
  'advancing straight through impact matches pausing in flight and at contact');

for (const key of ['polycarbonate','steel']) {
  const f = impact('vase', getMaterial(key), 1, 18, upright);
  check(f.scalar.some(x => x > 0) && f.stats.splits < shattered.stats.splits,
    key + ' yields at impact and suffers fewer splits than glass');
}
summary('drop_test');
