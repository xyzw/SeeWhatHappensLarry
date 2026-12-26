// Compare early impacts at a fixed mesh, shot and physical time. Exact crack
// paths are sensitive to rounding, so check broad differences in response.
import { check, summary } from './harness.js';
import { LaneSim } from '../src/sim/lane.js';
import { MATERIALS, OBRIEN_FIG3 } from '../src/sim/materials.js';

function impact(material) {
  const sim = new LaneSim({ material, wall: { h: 0.03, seed: 7 } });
  const ball = sim.shoot({ speed: 9, mass: 2.1, radius: 0.04, aim: [0, 0.36], standoff: 0.75 });
  sim.advance(0.098, Infinity);   // about 15 ms after first contact
  sim.viewMode = 'plastic';
  const { pos, balls, scalar, stats } = sim.frame();
  const pieces = stats.pieces + stats.rigid + stats.anchored;
  const peak = scalar.reduce((max, s) => Math.max(max, s), 0);
  check(ball.hits > 0 && pos.every(Number.isFinite) && balls.every(Number.isFinite),
    `${material.label} makes contact and stays finite (${pieces} ${pieces === 1 ? 'piece' : 'pieces'}, ${stats.splits} splits)`);
  check(material.gamma2 === 0 ? peak === 0 : peak > 0 && peak <= 1.00001,
    `${material.label} peak plastic strain / limit = ${peak.toFixed(3)}`);
  return { label: material.label, pieces, splits: stats.splits, speed: Math.abs(ball.vel[2]) };
}

const results = {};
for (const [key, material] of Object.entries(MATERIALS)) results[key] = impact(material);
const { glass, ceramic, steel, polycarbonate } = results;
check(glass.pieces > ceramic.pieces && ceramic.pieces > 5,
  'glass shatters more extensively than ceramic under this impact');
for (const m of [steel, polycarbonate]) {
  check(m.pieces < 5 && m.speed < 0.6 * glass.speed,
    `${m.label} slows the projectile and stays largely connected`);
}

const walls = OBRIEN_FIG3.map(impact);
check(walls[1].pieces > 3 * walls[7].pieces && walls[1].splits > 3 * walls[7].splits,
  'raising the plastic limit in the Figure 3 series strongly reduces fragmentation');
summary('materials_test');
