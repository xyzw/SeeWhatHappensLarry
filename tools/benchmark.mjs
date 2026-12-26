// Measure setup and physics separately. Running directly against LaneSim
// leaves display rate, worker scheduling and the playback speed out of it.
import { LaneSim } from '../src/sim/lane.js';
import { getMaterial } from '../src/sim/materials.js';

const aim = [0, 0.36];
const cases = [
  ['glass', 25], ['glass', 15], ['glass', 10], ['steel', 10],
];
if (!process.argv.includes('--uniform')) {
  cases.push(['glass', 10, true], ['glass', 8, true], ['steel', 10, true]);
}

function impact(material, mm, focused = false) {
  const focus = focused ? { aim, radius: 0.072, outer: 0.025 } : null;
  const config = { material: getMaterial(material), wall: { h: mm / 1000, focus, seed: 7 } };
  const cache = {};
  const start = performance.now();
  const sim = new LaneSim(config, cache);
  const build = performance.now() - start;
  const ball = sim.shoot({ aim, radius: 0.04, mass: 2.1, speed: 9 });
  const w = sim.world;
  let steps = 0, activeTime = 0;
  const t = performance.now();
  while (w.time < 0.1) {
    const active = w.nActiveTets;
    w.step();
    if (active) {
      steps++;
      activeTime += w.dtLast;
    }
    if (!(w.dtLast > 0) || w.stepCount > 50000) throw new Error('No progress');
  }
  const solve = performance.now() - t;
  const frame = sim.frame();
  if (!steps || !frame.pos.every(Number.isFinite) || !frame.balls.every(Number.isFinite)) {
    throw new Error('Invalid impact');
  }
  const r = performance.now();
  new LaneSim(config, cache);
  const reset = performance.now() - r;
  return {
    material, mesh: (focused ? 'focused ' : '') + mm + ' mm', tets: w.nTets,
    build, reset, solve, steps, 'mean FEM µs': +(1e6 * activeTime / steps).toFixed(2),
    splits: w.stats.splits, 'ball vz (m/s)': +ball.vel[2].toFixed(2),
  };
}

impact('glass', 30); // warm up
console.log('Through 100 ms of simulated time. Median timings in ms across three shots.');
const rows = [];
for (const args of cases) {
  const runs = Array.from({ length: 3 }, () => impact(...args));
  const row = { ...runs[0] };
  for (const key of ['build', 'reset', 'solve']) {
    row[key] = +runs.map(r => r[key]).sort((a, b) => a - b)[1].toFixed(1);
  }
  rows.push(row);
}
console.table(rows);
