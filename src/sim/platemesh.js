// Tetrahedral meshes for the simulator.
//
// A mesh is { X: Float64Array(3N) rest positions, tets: Int32Array(4T) } with
// every tetrahedron positively oriented.

import { triangulateRect } from './delaunay.js';
import { prismMesh } from './prisms.js';
import { mulberry32 } from './rng.js';

/** Interleave the low 16 bits of x and y (Morton / Z-order). */
function morton2(x, y) {
  let a = x & 0xffff, b = y & 0xffff;
  a = (a | (a << 8)) & 0x00ff00ff; a = (a | (a << 4)) & 0x0f0f0f0f;
  a = (a | (a << 2)) & 0x33333333; a = (a | (a << 1)) & 0x55555555;
  b = (b | (b << 8)) & 0x00ff00ff; b = (b | (b << 4)) & 0x0f0f0f0f;
  b = (b | (b << 2)) & 0x33333333; b = (b | (b << 1)) & 0x55555555;
  return (a | (b << 1)) >>> 0;
}

/**
 * A flat plate ("thin wall") standing in the XY plane, thickness along Z.
 *
 * The plate is an isotropic Delaunay triangulation extruded into `layers`
 * layers of triangular prisms, each cut into three tetrahedra. The cut is
 * chosen from a random per-column priority so that neighbouring prisms agree
 * on the diagonal of their shared quad and no direction is favoured.
 *
 * @param {object} o
 * @param {number} o.width      extent in x, centred on x = 0
 * @param {number} o.height     extent in y, from y = 0 upward
 * @param {number} o.thickness  extent in z, centred on z = 0
 * @param {number} o.h          target in-plane edge length
 * @param {number} [o.layers=1] number of element layers through the thickness
 * @param {number} [o.seed=1]
 * @param {{aim:number[], radius:number, outer:number}} [o.focus] local fine patch, in metres
 */
export function buildPlate({ width, height, thickness, h, layers = 1, seed = 1, focus }) {
  const rng = mulberry32(seed);
  const tri = triangulateRect(-width / 2, 0, width / 2, height, h, rng, 4, focus);
  const n2 = tri.pts.length >> 1;
  const nt2 = (tri.tris.length / 3) | 0;

  // Renumber columns along a Z-order curve so that the solver's inner loops
  // touch memory coherently.
  const cellsPerUnit = 1 / (2 * h);
  const key = new Float64Array(n2);
  for (let i = 0; i < n2; i++) {
    const gx = Math.floor((tri.pts[2 * i] + width / 2) * cellsPerUnit);
    const gy = Math.floor(tri.pts[2 * i + 1] * cellsPerUnit);
    key[i] = morton2(gx, gy);
  }
  const order = new Int32Array(n2);
  for (let i = 0; i < n2; i++) order[i] = i;
  order.sort((a, b) => key[a] - key[b]);
  const newIndex = new Int32Array(n2);
  for (let i = 0; i < n2; i++) newIndex[order[i]] = i;

  const p2 = new Float64Array(2 * n2);
  for (let i = 0; i < n2; i++) {
    p2[2 * i] = tri.pts[2 * order[i]];
    p2[2 * i + 1] = tri.pts[2 * order[i] + 1];
  }
  const t2 = new Int32Array(3 * nt2);
  for (let i = 0; i < 3 * nt2; i++) t2[i] = newIndex[tri.tris[i]];

  // Sort triangles the same way (by centroid).
  const tkey = new Float64Array(nt2);
  for (let t = 0; t < nt2; t++) {
    const a = t2[3 * t], b = t2[3 * t + 1], c = t2[3 * t + 2];
    const cx = (p2[2 * a] + p2[2 * b] + p2[2 * c]) / 3;
    const cy = (p2[2 * a + 1] + p2[2 * b + 1] + p2[2 * c + 1]) / 3;
    tkey[t] = morton2(Math.floor((cx + width / 2) * cellsPerUnit), Math.floor(cy * cellsPerUnit));
  }
  const torder = new Int32Array(nt2);
  for (let t = 0; t < nt2; t++) torder[t] = t;
  torder.sort((a, b) => tkey[a] - tkey[b]);

  const L = layers;
  const stride = L + 1;
  const nNodes = n2 * stride;
  const X = new Float64Array(3 * nNodes);
  for (let i = 0; i < n2; i++) {
    for (let l = 0; l <= L; l++) {
      const o = 3 * (i * stride + l);
      X[o] = p2[2 * i];
      X[o + 1] = p2[2 * i + 1];
      X[o + 2] = -thickness / 2 + (thickness * l) / L;
    }
  }

  const massBudgetFraction = focusedAreaFraction(p2, t2, focus, width*height);
  return { ...prismMesh(X, t2, layers, rng, torder), massBudgetFraction, tri2d: { pts: p2, tris: t2 } };
}

export function focusedAreaFraction(p2, t2, focus, totalArea) {
  // A mass budget based on the entire wall would concentrate too much
  // added mass at the strike. Measure the fine patch, including clipping
  // by the plate edges, with the centroids of the actual prisms.
  if (!focus) return 1;
  let area = 0;
  for (let i = 0; i < t2.length; i += 3) {
    const a = 2*t2[i], b = 2*t2[i+1], c = 2*t2[i+2];
    const x = (p2[a]+p2[b]+p2[c])/3, y = (p2[a+1]+p2[b+1]+p2[c+1])/3;
    if (Math.hypot(x-focus.aim[0], y-focus.aim[1]) > focus.radius) continue;
    area += .5 * ((p2[b]-p2[a])*(p2[c+1]-p2[a+1]) - (p2[b+1]-p2[a+1])*(p2[c]-p2[a]));
  }
  return Math.min(1, area / totalArea);
}

/** Quality statistics used by tests and the HUD. */
export function meshStats(mesh) {
  const { X, tets } = mesh;
  const nT = tets.length >> 2;
  let minAlt = Infinity, maxAlt = 0, vol = 0, minVol = Infinity;
  const p = [0, 0, 0, 0];
  for (let t = 0; t < nT; t++) {
    for (let k = 0; k < 4; k++) p[k] = 3 * tets[4 * t + k];
    const ax = X[p[0]], ay = X[p[0] + 1], az = X[p[0] + 2];
    const ux = X[p[1]] - ax, uy = X[p[1] + 1] - ay, uz = X[p[1] + 2] - az;
    const vx = X[p[2]] - ax, vy = X[p[2] + 1] - ay, vz = X[p[2] + 2] - az;
    const qx = X[p[3]] - ax, qy = X[p[3] + 1] - ay, qz = X[p[3] + 2] - az;
    const v6 = (uy * vz - uz * vy) * qx + (uz * vx - ux * vz) * qy + (ux * vy - uy * vx) * qz;
    const v = v6 / 6;
    vol += v;
    if (v < minVol) minVol = v;
    // altitude over each face = 3V / area
    for (let k = 0; k < 4; k++) {
      const a = p[(k + 1) & 3], b = p[(k + 2) & 3], c = p[(k + 3) & 3];
      const ex = X[b] - X[a], ey = X[b + 1] - X[a + 1], ez = X[b + 2] - X[a + 2];
      const fx = X[c] - X[a], fy = X[c + 1] - X[a + 1], fz = X[c + 2] - X[a + 2];
      const cx = ey * fz - ez * fy, cy = ez * fx - ex * fz, cz = ex * fy - ey * fx;
      const area = 0.5 * Math.sqrt(cx * cx + cy * cy + cz * cz);
      const alt = (3 * v) / area;
      if (alt < minAlt) minAlt = alt;
      if (alt > maxAlt) maxAlt = alt;
    }
  }
  return { nNodes: X.length / 3, nTets: nT, volume: vol, minVolume: minVol, minAltitude: minAlt, maxAltitude: maxAlt };
}
