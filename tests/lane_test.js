// The lane wrapper: shooting, budgeted stepping, and the render data it hands out.
import { log, now, check, approx, summary } from './harness.js';
import { LaneSim } from '../src/sim/lane.js';
import { getMaterial } from '../src/sim/materials.js';

const lane = new LaneSim({ material: getMaterial('glass'), wall: { h: 0.02 } });
const w = lane.world;
const totalMass = () => w.mass.subarray(0, w.nNodes).reduce((m, x) => m + x, 0);
const mass0 = totalMass();
log(`built in ${lane.buildMs.toFixed(0)} ms: ${w.nTets} tets, ${w.nNodes} nodes, dt ${w.dtFem.toExponential(2)}`);

let f = lane.frame();
check(f.topo !== null, 'first frame carries the surface triangles');
const nSkin0 = f.topo.skin.length / 3, nFlat0 = f.topo.flat.length / 3;
check(nSkin0 === 2 * (w.nTets / 3), `one skin triangle per prism on each large face (${nSkin0})`);
check(f.topo.flatKind.every((k) => k === 0), `the rest of the boundary is rim (${nFlat0} triangles)`);

// outward winding: every skin triangle normal points away from the mid-plane, total area = 2 W H
function area(tri, pos, wantSign) {
  let A = 0, wrong = 0;
  for (let i = 0; i < tri.length; i += 3) {
    const a = 3 * tri[i], b = 3 * tri[i + 1], c = 3 * tri[i + 2];
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    A += 0.5 * Math.hypot(nx, ny, nz);
    if (wantSign && nz * pos[a + 2] <= 0) wrong++;
  }
  return { A, wrong };
}
const sk = area(f.topo.skin, f.pos, true);
approx(sk.A, 2 * lane.wall.width * lane.wall.height, 1e-6, 'skin area is twice the wall face');
check(sk.wrong === 0, 'skin triangles are wound outwards');
approx(area(f.topo.flat, f.pos).A, 2 * (lane.wall.width + lane.wall.height) * lane.wall.thickness, 1e-6, 'rim area is perimeter x thickness');

// closed surface: divergence theorem gives the volume
function volume(tris, pos) {
  let V = 0;
  for (const tri of tris) for (let i = 0; i < tri.length; i += 3) {
    const a = 3 * tri[i], b = 3 * tri[i + 1], c = 3 * tri[i + 2];
    V += (pos[a] * (pos[b + 1] * pos[c + 2] - pos[b + 2] * pos[c + 1])
        - pos[a + 1] * (pos[b] * pos[c + 2] - pos[b + 2] * pos[c])
        + pos[a + 2] * (pos[b] * pos[c + 1] - pos[b + 1] * pos[c])) / 6;
  }
  return V;
}
const V0 = lane.wall.width * lane.wall.height * lane.wall.thickness;
approx(volume([f.topo.skin, f.topo.flat], f.pos), V0, 1e-4, 'surface encloses the wall volume (float32 positions)');

check(lane.frame().topo === null, 'unchanged topology is not sent again');
check(!lane.busy(), 'an untouched lane is idle');

const ball = lane.shoot({ aim: [0.05, 0.4], speed: 9 });
check(lane.busy(), 'busy once a ball is in the air');
// fly until the wall wakes
let guard = 0;
while (w.nActiveTets === 0 && guard++ < 10000) w.step();
const speed = Math.hypot(ball.vel[0], ball.vel[1], ball.vel[2]);
approx(speed, 9, 0.02, 'ball arrives at the requested speed');
check(Math.abs(ball.pos[0] - 0.05) < 1e-9 && Math.abs(ball.pos[1] - 0.4) < 0.01, `... at the aim point (y off by ${((ball.pos[1] - 0.4) * 1000).toFixed(2)} mm)`);

// budgeted stepping
const t0 = now();
const n = lane.advance(w.time + 1, 5);
const used = now() - t0;
check(used < 12 && n > 0, `advance() respects its time budget (${n} steps in ${used.toFixed(1)} ms for a 5 ms budget)`);

// run the whole event in frames like the app does, and check the render data each time
let frames = 0, wall = 0, simStart = w.time, ok = true, maxFlat = 0, closed = true;
const tA = now();
while (lane.busy() && frames < 5000) {
  lane.advance(w.time + 1 / 60, 12);
  f = lane.frame();
  frames++;
  if (f.topo) {
    maxFlat = Math.max(maxFlat, f.topo.flat.length / 3);
    for (let i = 0; i < f.topo.skin.length; i++) if (f.topo.skin[i] >= f.nNodes) ok = false;
    for (let i = 0; i < f.topo.flat.length; i++) if (f.topo.flat[i] >= f.nNodes) ok = false;
    // every piece is still a closed surface, so the enclosed volume is that of the wall
    lane.resendTopology();
    const all = lane.frame();
    const V = volume([all.topo.skin, all.topo.flat], all.pos);
    if (Math.abs(V / V0 - 1) > 0.02) closed = false;
  }
  for (let i = 0; i < f.pos.length; i++) if (!Number.isFinite(f.pos[i])) { ok = false; break; }
}
wall = now() - tA;
const st = lane.stats();
log(`    event: ${frames} frames, ${wall.toFixed(0)} ms wall-clock for ${((w.time - simStart) * 1000).toFixed(0)} ms simulated; splits ${st.splits}, rigid ${st.rigid} (${st.asleep} asleep), anchored ${st.anchored}, max crack/rim triangles ${maxFlat}`);
check(ok, 'render data stays finite and in range through the whole event');
check(closed, 'the pieces remain closed surfaces enclosing the original volume (within 2%)');
check(!lane.busy(), `the lane comes to rest (${frames} frames)`);
check(st.splits > 20 && st.rigid > 3, 'the wall broke into rigid debris');
approx(totalMass(), mass0, 1e-10, 'fracture preserves total nodal mass');

for (const mode of ['stress', 'plastic', 'fragments', 'solver']) {
  lane.viewMode = mode;
  const s = lane.frame().scalar;
  let lo = Infinity, hi = -Infinity, bad = 0;
  for (let i = 0; i < s.length; i++) { if (!Number.isFinite(s[i])) bad++; lo = Math.min(lo, s[i]); hi = Math.max(hi, s[i]); }
  check(s.length === w.nNodes && bad === 0, `'${mode}' view scalar: range ${lo.toFixed(3)} .. ${hi.toFixed(3)}`);
  if (mode === 'fragments') {
    check(w.tet.every((n, i) => s[n] === s[w.tet[i & ~3]]),
      'all corners of a connected fragment share its label');
  }
}
summary('lane_test');
