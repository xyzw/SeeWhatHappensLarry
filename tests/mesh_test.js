import { log, check, approx, summary, now } from './harness.js';
import { buildPlate, meshStats } from '../src/sim/platemesh.js';
import { symEigenvalues, symEigenvector, tensilePart, maxEigen } from '../src/sim/eig3.js';
import { mulberry32 } from '../src/sim/rng.js';

log('--- eig3 ---');
{
  const rng = mulberry32(7);
  const ev = new Float64Array(3), vec = new Float64Array(3), tp = new Float64Array(6);
  let worstRes = 0, worstTens = 0, worstOrder = 0;
  for (let it = 0; it < 20000; it++) {
    // random symmetric matrix, sometimes with repeated eigenvalues
    let a = [rng() * 2 - 1, rng() * 2 - 1, rng() * 2 - 1, rng() * 2 - 1, rng() * 2 - 1, rng() * 2 - 1];
    if (it % 5 === 0) a = [1, 1, -0.5, 0, 0, 0];
    if (it % 7 === 0) { const s = rng(); a = [s, s, s, 0, 0, 0]; }
    if (it % 11 === 0) { // rank one
      const x = rng() - 0.5, y = rng() - 0.5, z = rng() - 0.5;
      a = [x * x, y * y, z * z, x * y, y * z, z * x];
    }
    const [xx, yy, zz, xy, yz, zx] = a;
    symEigenvalues(xx, yy, zz, xy, yz, zx, ev);
    worstOrder = Math.max(worstOrder, ev[1] - ev[0], ev[2] - ev[1]);
    for (let k = 0; k < 3; k++) {
      symEigenvector(xx, yy, zz, xy, yz, zx, ev[k], vec);
      const rx = xx * vec[0] + xy * vec[1] + zx * vec[2] - ev[k] * vec[0];
      const ry = xy * vec[0] + yy * vec[1] + yz * vec[2] - ev[k] * vec[1];
      const rz = zx * vec[0] + yz * vec[1] + zz * vec[2] - ev[k] * vec[2];
      worstRes = Math.max(worstRes, Math.hypot(rx, ry, rz));
    }
    // tensile part: A+ must be PSD, A - A+ must be NSD, and (A+)(A-A+) = 0
    tensilePart(xx, yy, zz, xy, yz, zx, tp);
    const m = [xx - tp[0], yy - tp[1], zz - tp[2], xy - tp[3], yz - tp[4], zx - tp[5]];
    symEigenvalues(tp[0], tp[1], tp[2], tp[3], tp[4], tp[5], ev);
    worstTens = Math.max(worstTens, -ev[2]);
    symEigenvalues(m[0], m[1], m[2], m[3], m[4], m[5], ev);
    worstTens = Math.max(worstTens, ev[0]);
  }
  check(worstRes < 1e-7, `eigenvector residual ${worstRes.toExponential(2)}`);
  check(worstOrder < 1e-12, `eigenvalues sorted (worst inversion ${worstOrder.toExponential(2)})`);
  check(worstTens < 1e-7, `tensile/compressive split definite (worst ${worstTens.toExponential(2)})`);
  const v = new Float64Array(3);
  const e = maxEigen(2, 1, 0.5, 0, 0, 0, v);
  check(Math.abs(e - 2) < 1e-12 && Math.abs(Math.abs(v[0]) - 1) < 1e-9, 'maxEigen of diag(2,1,0.5)');
}

log('--- plate mesh ---');
for (const h of [0.02, 0.015, 0.012]) {
  const t0 = now();
  const mesh = buildPlate({ width: 0.5, height: 0.6, thickness: 0.012, h, layers: 1, seed: 3 });
  const ms = now() - t0;
  const st = meshStats(mesh);
  // 2D quality
  const { pts, tris } = mesh.tri2d;
  let minAng = 180, sumLen = 0, nLen = 0, minLen = 1e9, maxLen = 0, bad = 0;
  for (let t = 0; t < tris.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const a = tris[t + e], b = tris[t + (e + 1) % 3], c = tris[t + (e + 2) % 3];
      const ux = pts[2 * b] - pts[2 * a], uy = pts[2 * b + 1] - pts[2 * a + 1];
      const vx = pts[2 * c] - pts[2 * a], vy = pts[2 * c + 1] - pts[2 * a + 1];
      const ang = Math.acos((ux * vx + uy * vy) / (Math.hypot(ux, uy) * Math.hypot(vx, vy))) * 180 / Math.PI;
      if (ang < minAng) minAng = ang;
      if (ang < 20) bad++;
      const len = Math.hypot(ux, uy);
      sumLen += len; nLen++; if (len < minLen) minLen = len; if (len > maxLen) maxLen = len;
    }
  }
  log(`h=${h}: ${mesh.columns} columns, ${tris.length / 3} tris, ${st.nNodes} nodes, ${st.nTets} tets, built in ${ms.toFixed(0)} ms`);
  log(`   edge len mean ${(sumLen / nLen * 1000).toFixed(2)} mm (min ${(minLen * 1000).toFixed(2)}, max ${(maxLen * 1000).toFixed(2)}), min angle ${minAng.toFixed(1)} deg, angles<20deg: ${bad}`);
  log(`   tet altitude min ${(st.minAltitude * 1000).toFixed(2)} mm, max ${(st.maxAltitude * 1000).toFixed(2)} mm`);
  approx(st.volume, 0.5 * 0.6 * 0.012, 1e-9, 'tets fill the plate volume');
  check(st.minVolume > 0, 'all tets positively oriented');
}
summary('mesh_test');
