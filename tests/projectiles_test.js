import { check, approx, summary } from './harness.js';
import { LaneSim, launchState } from '../src/sim/lane.js';
import { getMaterial } from '../src/sim/materials.js';
import { World } from '../src/sim/world.js';

const lane = new LaneSim({ material: getMaterial('glass'), wall: { h: 0.03 } });
const shot = { aim: [0.03, 0.32], speed: 9, radius: 0.04, standoff: 0.4 };
const { pos, vel, flightTime: t } = launchState(shot, lane.wall.thickness);
const first = lane.shoot(shot);
check(first.pos.every((p, i) => p === pos[i]) && first.vel.every((v, i) => v === vel[i]),
  'preview and launch use identical initial conditions');
approx(pos[2] + vel[2] * t, lane.wall.thickness / 2 + shot.radius, 1e-12,
  'flight time ends at first contact with the plate plane');
approx(pos[1] + vel[1] * t - 4.905 * t * t, shot.aim[1], 1e-10, 'the arc returns to the target height');
const flat = launchState(shot, lane.wall.thickness, 0);
check(flat.vel[1] === 0 && flat.flightTime === shot.standoff / shot.speed,
  'zero gravity gives a straight flight');

// Unequal masses, approach along X and common tangential velocity along Z.
const w = new World({ gravity: 0 });
const a = w.addBall({ radius: 0.04, mass: 2, pos: [-0.04, 1, 0], vel: [1, 0, 2], restitution: 0.5 });
const b = w.addBall({ radius: 0.04, mass: 1, pos: [ 0.04, 1, 0], vel: [-1, 0, 2], restitution: 0.5 });
w._integrateBalls(0.0004);
approx(a.mass * a.vel[0] + b.mass * b.vel[0], 1, 1e-12, 'pair impulse conserves momentum');
approx(b.vel[0] - a.vel[0], 1, 1e-12, 'relative separation speed follows restitution');
approx(b.pos[0] - a.pos[0], 0.08, 1e-12, 'surface overlap is resolved');
check(a.vel[2] === 2 && b.vel[2] === 2, 'smooth contact preserves tangential velocity');
a.pos.set(b.pos);
a.vel.set(b.vel);
w._integrateBalls(0.0004);
approx(b.pos[2] - a.pos[2], 0.08, 1e-12, 'coincident centres separate without a singularity');
check(a.vel.every((v, i) => v === b.vel[i]), 'position correction adds no relative speed');

// Fire several times before the clock advances. Check even the recycled
// slot, which can precede the occupied slots in the array.
for (let k = 1; k < 6; k++) lane.shoot(shot);
const recycled = lane.shoot(shot);
const balls = lane.world.balls;
check(recycled === first && balls.length === 6, 'the seventh shot recycles the oldest slot');
function separated() {
  return balls.every((a, i) => balls.slice(0, i).every((b) =>
    Math.hypot(a.pos[0] - b.pos[0], a.pos[1] - b.pos[1], a.pos[2] - b.pos[2]) >= a.radius + b.radius - 1e-6));
}
check(separated(), 'rapid shots start clear of all previous projectiles');
lane.advance(0.12, Infinity);
const frame = lane.frame();
check(frame.stats.splits > 0 && frame.pos.every(Number.isFinite) && frame.balls.every(Number.isFinite),
  'six shots at the same point fracture the plate and stay finite');
check(separated(), 'projectiles remain separated after contact with the plate');
summary('projectiles_test');
