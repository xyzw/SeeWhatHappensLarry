import { check, summary } from './harness.js';
import { LaneSim } from '../src/sim/lane.js';
import { getMaterial } from '../src/sim/materials.js';

// A translated, rotated frame catches mix-ups between the piece, the
// specimen's coordinates and the gallery walls. Use zero gravity to isolate
// the energy change from the contact impulse.
const room = {x:-1.7, y:1.13, z:2.3, width:8, height:10, depth:12};
const yaw = .63, c = Math.cos(yaw), s = Math.sin(yaw);
const local = (x,y,z) => [c*x-s*z, y, s*x+c*z];
const world = (x,y,z) => [c*x+s*z, y, c*z-s*x];

function launch(center, velocity, bounds = room) {
  const sim = new LaneSim({
    realtime:true, material:getMaterial('glass'),
    wall:{width:.04, height:.03, thickness:.02, h:.01, clampHeight:0},
    world:{gravity:0, groundY:-room.y, groundRestitution:.3},
  });
  const fr = sim.fragments, b = fr.rigids[0];
  fr.roomBounds = bounds;
  fr.pedestalYaw = yaw;
  b.com.set(local(center[0]-room.x, center[1]-room.y, center[2]-room.z));
  b.vel.set(local(...velocity));
  b.synced = false;
  const before = fr.rigidEnergy();
  sim.advance(1/360, Infinity);
  const pos = sim.frame().pos;
  let gap = Infinity;
  for (let j = 0; j < pos.length; j += 3) {
    const [x,y,z] = world(pos[j],pos[j+1],pos[j+2]);
    gap = Math.min(gap, room.width/2-Math.abs(x+room.x), room.depth/2-Math.abs(z+room.z),
      room.height-(y+room.y));
  }
  return {gap, velocity:world(...b.vel), spin:Math.hypot(...b.omega), gain:fr.rigidEnergy()-before};
}

for (const [center,velocity] of [
  [[3.955,1,0],[28,0,0]], [[-3.955,1,0],[-28,0,0]],
  [[0,1,5.955],[0,0,28]], [[0,1,-5.955],[0,0,-28]],
  [[0,9.955,0],[0,28,0]], [[3.955,9.955,-5.955],[28,28,-28]],
]) {
  const result = launch(center,velocity);
  check(Math.abs(result.gap) < 1e-6, 'all nodes confined after crossing from ' + center);
  check(result.gain <= 1e-10 && velocity.every((v,i) => !v || v*result.velocity[i] < 0),
    'each outward velocity reverses without gaining energy at ' + center);
}

const grazing = launch([3.976,1,0],[0,0,1]);
check(grazing.gap > .001 && Math.abs(grazing.velocity[2]-1) < 1e-12,
  'a bounding sphere touching the wall does not push an in-bounds shard');
const corner = launch([3.96,1,0],[8,0,2]);
check(Math.abs(corner.gap) < 1e-6 && corner.spin > 0 && corner.gain < 0,
  'an off-centre wall strike turns the shard and dissipates energy');
check(launch([3.955,1,0],[28,0,0],null).gap < 0, 'ordinary lanes have no side walls');
summary('room_bounds_test');
