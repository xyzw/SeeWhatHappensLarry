// Usage: jsc -m tests/impact_dump.js -- <material> <tEnd ms> [h] [speed] [ballMass] [overrides JSON]
// Prints an SVG of the wall at tEnd, with a log of the run in an XML comment.
import { now } from './harness.js';
import { buildPlate } from '../src/sim/platemesh.js';
import { World } from '../src/sim/world.js';
import { Fracture } from '../src/sim/fracture.js';
import { getMaterial } from '../src/sim/materials.js';
import { wallSVG, fragmentsOf } from './svgdump.js';

const args = (typeof scriptArgs !== 'undefined' ? scriptArgs : (typeof arguments !== 'undefined' ? arguments : []));
const matKey = args[0] || 'glass';
const tEnd = parseFloat(args[1] || '10') * 1e-3;
const h = parseFloat(args[2] || '0.015');
const speed = parseFloat(args[3] || '8');
const ballMass = parseFloat(args[4] || '1');
const over = args[5] ? JSON.parse(args[5]) : {};
const layers = over.layers ?? 1; delete over.layers;
const thickness = over.thickness ?? 0.012; delete over.thickness;
const wopts = over.world ?? {}; delete over.world;

const W = 0.5, H = 0.6;
const mesh = buildPlate({ width: W, height: H, thickness, h, layers, seed: over.seed ?? 5 });
const w = new World({ gravity: 9.81, ...wopts });
w.addBody({ mesh, material: { ...getMaterial(matKey), ...over }, clamp: (x, y, z) => y < 0.03 });
const R = 0.04;
const ball = w.addBall({ radius: R, mass: ballMass, pos: [over.aimX ?? 0.0, over.aimY ?? 0.36, thickness / 2 + R + 0.002], vel: [0, 0, -speed] });
w.finalize();
const fr = new Fracture(w, over.fracture ?? {});
w.nodeGrav.fill(0);

const lines = [];
lines.push(`${matKey}: nodes ${w.nNodes} tets ${w.nTets} dt ${w.dt.toExponential(3)} h ${h} speed ${speed} ballMass ${ballMass}`);
const t0 = now();
let steps = 0, nextLog = 0;
// instrument the fracture pass
let fracMs = 0, fracPasses = 0, candSum = 0, candMax = 0;
const origPass = fr.pass.bind(fr);
fr.pass = () => { const a = now(); const r = origPass(); fracMs += now() - a; fracPasses++; candSum += fr.lastCandidates; candMax = Math.max(candMax, fr.lastCandidates); return r; };
while (w.time < tEnd) {
  w.step(); steps++;
  if (w.time >= nextLog) {
    const fg = fragmentsOf(w);
    lines.push(`t ${(w.time * 1e3).toFixed(2)} ms: splits ${w.stats.splits} nodes ${w.nNodes} fragments ${fg.size.size} ball z ${ball.pos[2].toFixed(4)} vz ${ball.vel[2].toFixed(3)}`);
    nextLog += tEnd / 8;
  }
}
const ms = now() - t0;
const fg = fragmentsOf(w);
const sizes = [...fg.size.values()].sort((a, b) => b - a);
let maxP = 0; for (let t = 0; t < w.nTets; t++) maxP = Math.max(maxP, w.plasticStrain(t));
let bad = 0; for (let i = 0; i < 3 * w.nNodes; i++) if (!Number.isFinite(w.x[i])) bad++;
lines.push(`fracture: ${fracPasses} passes, ${fracMs.toFixed(0)} ms total (${(100 * fracMs / ms).toFixed(0)}% of run), candidates avg ${(candSum / Math.max(1, fracPasses)).toFixed(0)} max ${candMax}`);
lines.push(`done: ${steps} steps in ${ms.toFixed(0)} ms (${(ms / steps * 1000).toFixed(0)} us/step); splits ${w.stats.splits}; fragments ${sizes.length}; largest ${sizes.slice(0, 8).join(',')}; single-tet ${sizes.filter(s => s === 1).length}; max plastic ${maxP.toFixed(3)}; non-finite ${bad}; ball v (${ball.vel[0].toFixed(2)},${ball.vel[1].toFixed(2)},${ball.vel[2].toFixed(2)})`);
print(wallSVG(w, { width: W, height: H, zTop: thickness / 2, label: lines[0] + ' | t=' + (w.time * 1e3).toFixed(1) + 'ms', plastic: over.showPlastic }));
print('<!--\n' + lines.join('\n') + '\n-->');
