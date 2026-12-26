import { check, summary } from './harness.js';
import { LaneSim } from '../src/sim/lane.js';
import { getMaterial } from '../src/sim/materials.js';

// A small unclamped plate exercises the same rigid solver as a detached shard.
function shard(x, y, z, vx = 0, half = .36) {
  const sim = new LaneSim({
    realtime:true, material:getMaterial('glass'),
    wall:{width:.04, height:.03, thickness:.02, h:.01, clampHeight:0},
    world:{groundY:-1, groundRestitution:0},
  });
  const fr = sim.fragments, b = fr.rigids[0];
  fr.pedestalHalf = half;
  b.com[0] += x; b.com[1] += y; b.com[2] += z;
  b.vel[0] = vx;
  b.synced = false;
  return sim;
}

function bottomAt(sim, t) {
  sim.advance(t, Infinity);
  const {pos} = sim.frame();
  let bottom = Infinity;
  for (let j = 1; j < pos.length; j += 3) bottom = Math.min(bottom, pos[j]);
  return bottom;
}

for (const [x,y,z] of [[0,.23,0], [.31,.03,-.31]]) {
  const sim = shard(x,y,z);
  check(Math.abs(bottomAt(sim,1)) < 1e-5 && !sim.busy(),
    'a shard settles on the square top at ' + [x,z]);
}
{
  const sim = shard(0,.01,0);
  sim.fragments.rigids[0].vel[1] = -22;
  check(Math.abs(bottomAt(sim,1/360)) < 1e-5, 'a shard crossing the top in one step is caught');
}
for (const [x,z] of [[.42,0], [0,-.42]]) {
  const sim = shard(x,.23,z);
  check(Math.abs(bottomAt(sim,1.5)+1) < 1e-5,
    'a shard outside the top lands on the room floor at ' + [x,z]);
}
{
  // The same local point lies at (0.320,0.271) or (0.420,0.001)
  // in the stand's axes, depending on the sign of the specimen yaw.
  const inside = shard(.394,.03,.145), outside = shard(.394,.03,.145);
  inside.fragments.pedestalYaw = -.35;
  outside.fragments.pedestalYaw = .35;
  check(Math.abs(bottomAt(inside,1)) < 1e-5, 'a rotated corner still supports the shard');
  check(Math.abs(bottomAt(outside,1.5)+1) < 1e-5, 'a rotated edge lets the shard fall');
}
{
  const sim = shard(.26,0,0,2.8);
  check(bottomAt(sim,.2) < -.03 && Math.abs(bottomAt(sim,1.5)+1) < 1e-5,
    'a sliding shard falls off the edge and reaches the lower floor');
}
{
  const sim = shard(.47,-.2,0,-2);
  check(bottomAt(sim,.12) < -.25 && Math.abs(bottomAt(sim,1.5)+1) < 1e-5,
    'moving in from underneath cannot lift a shard onto the stand');
}
{
  const sim = shard(.39,-.004,0,-6);
  check(bottomAt(sim,1/360) < -.004,
    'an overhanging corner already below the top can swing underneath');
}
check(Math.abs(bottomAt(shard(0,.23,0,0,0),1.5)+1) < 1e-5,
  'without a stand the only ground is the room floor');
summary('stand_test');
