// Exercise both the sparse fracture pass and the full test on the same field.
import { check, summary } from './harness.js';
import { buildPlate } from '../src/sim/platemesh.js';
import { getMaterial } from '../src/sim/materials.js';
import { World, TP_VOL } from '../src/sim/world.js';
import { Fracture } from '../src/sim/fracture.js';
import { maxEigen, symEigenvalues, tensilePart } from '../src/sim/eig3.js';
import { mulberry32 } from '../src/sim/rng.js';

const material = { ...getMaterial('glass'), toughnessVar: 0 };
const mesh = buildPlate({ width: .19, height: .21, thickness: .012, h: .012, seed: 7 });
const w = new World({ gravity: 0 });
w.addBody({ mesh, material });
w.finalize();
const fr = new Fracture(w, { maxSplitsPerPass: 0, skipMax: 4 });

// Compare the largest-root Newton solve to the full trigonometric spectrum.
// Include the two repeated-root endpoints and matrices close to them.
{
  const rng = mulberry32(31);
  const ev = new Float64Array(3), v = new Float64Array(3);
  let worst = 0;
  for (let i = 0; i < 4096; i++) {
    const scale = 10 ** (24 * rng() - 12);
    const a = i < 64
      ? [1, 1, (i & 1 ? -2 : 2), i < 2 ? 0 : 2 ** (-i), 0, 0]
      : Array.from({ length: 6 }, () => 2 * rng() - 1);
    const s = a.map(x => scale * x);
    symEigenvalues(...s, ev);
    worst = Math.max(worst, Math.abs(maxEigen(...s, v) - ev[0]) / scale);
  }
  check(worst < 1e-14, 'largest-root solve agrees with the full spectrum across stress scales');
}

// Check each force in isolation. Apply S+ to the shape gradient first.
// Use the exact projection for singular matrices because a double zero
// can be resolved as two tiny roots of opposite signs by the full solver.
function reference(s, b, exact) {
  const sp = exact ?? new Float64Array(6);
  if (!exact) tensilePart(...s, sp);
  const [xx, yy, zz, xy, yz, zx] = sp;
  const [x, y, z] = b;
  const u = xx*x + xy*y + zx*z, v = xy*x + yy*y + yz*z, t = zx*x + yz*y + zz*z;
  return [u + .3*v, v - .1*t, u*.2 + t].map(a => -w.tp[TP_VOL] * a);
}
const f = [1,.3,0, 0,1,-.1, .2,0,1];
for (const [label, s, exact] of [
  ['positive', [4,3,2,.9,.6,-.7]],
  ['negative', [-4,-3,-2,.9,.6,-.7]],
  ['one tensile direction', [-1,-1,-1,-.8,-.8,.8]],
  ['two tensile directions', [1,1,1,.8,.8,-.8]],
  ['singular tension', [0,1,0,0,0,0], [0,1,0,0,0,0]],
  ['singular compression', [0,-1,-1,0,0,0], [0,0,0,0,0,0]],
  ['singular shear', [0,0,0,1,0,0], [.5,.5,0,.5,0,0]],
  ['zero', [0,0,0,0,0,0], [0,0,0,0,0,0]],
]) {
  const cache = Float64Array.from([...f, ...s]);
  fr.acc.fill(0);
  fr._forces(0, cache, 0, 0, 1, 2, 3);
  let worst = 0;
  for (let k = 0; k < 4; k++) {
    const grad = [0,1,2].map(d => k === 0 ? -w.Bm[d]-w.Bm[3+d]-w.Bm[6+d] : w.Bm[(k-1)*3+d]);
    const expected = reference(s, grad, exact);
    for (let d = 0; d < 3; d++) worst = Math.max(worst, Math.abs(fr.acc[12*k+d] - expected[d]));
  }
  check(worst < 1e-15, 'all four tensile forces match the reference for ' + label);
}

// Use every tet as a candidate source to test the skip logic independently
// of the hot-element screen. Hold steady, then cross the fracture threshold.
w.nHot = w.nTets;
for (let t = 0; t < w.nHot; t++) w.hotList[t] = t;
function tension(ratio) {
  const e = ratio * material.toughness / material.young;
  for (let n = 0; n < w.nNodes; n++) {
    w.x[3*n] = w.X[3*n] * Math.sqrt(1 + 2*e);
    w.x[3*n+1] = w.X[3*n+1] * Math.sqrt(1 - 2*e*material.poisson);
    w.x[3*n+2] = w.X[3*n+2] * Math.sqrt(1 - 2*e*material.poisson);
  }
  fr.pass();
}
tension(.4);
const full = fr.lastTested;
check(full > 256 && fr.stats.failed === 0, 'initial field grows the candidate buffers without failures');
tension(.4);
check(fr.lastTested > 0 && fr.lastTested < full / 3, 'steady stress skips most separation tests but retains small rings');
const dir = new Float64Array(3);
let mismatch = 0;
for (let n = 0; n < w.nNodes; n++) {
  if (fr.lastEval[n] !== fr.passId) continue;
  const ratio = fr.nodeSeparation(n, dir) / w.nodeTough[n];
  if (Math.abs(fr.lastRatio[n] - ratio) > 1e-5) mismatch++;
}
check(!mismatch, 'sparse accumulation agrees with the single-node evaluation');
check(fr.nodeSlot.every(s => s === -1), 'sparse passes leave no live slots for the next hot region');
for (let i = 0; i < fr.skipMax - 1; i++) tension(.4);
check(fr.lastTested === full, 'cached results expire after skipMax passes');
tension(.4);
tension(1.2);
const failed = fr.stats.failed;
check(fr.lastTested === full && failed > 0, 'a sudden stress increase triggers fresh tests and detects failure');
fr.skip = false;
tension(1.2);
check(fr.stats.failed === 2 * failed, 'the full pass detects the same number of overloaded nodes');
fr.skip = true;
fr.maxSplitsPerPass = 1;
tension(1.2);
check(fr.lastSplits === 1 && w.nNodes > w.nNodes0, 'overload opens a crack and duplicates nodes');
let stale = 0;
for (let n = 0; n < w.nNodes; n++) {
  if ((fr.blockStamp[n] === fr.passId || n >= w.nNodes0) && fr.lastEval[n] !== 0) stale++;
}
check(stale === 0, 'the crack invalidates previous results in the affected neighborhood');
summary('fracture_test');
