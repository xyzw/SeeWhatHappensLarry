// Eigen-analysis of symmetric 3x3 matrices, written allocation-free because
// the fracture test runs it on every highly stressed element and node.
//
// Symmetric matrices are passed as six scalars in the order
//   (xx, yy, zz, xy, yz, zx)
// which is the storage order used for strain and stress everywhere else.

const TWO_PI_3 = 2.0943951023931953;

// The traceless, rescaled matrix has characteristic equation
// x^3 - 3x = 2r. With no output array we only need the largest root.
function eigenvalues(xx, yy, zz, xy, yz, zx, out) {
  const p1 = xy * xy + yz * yz + zx * zx;
  const q = (xx + yy + zz) / 3;
  const bxx = xx - q, byy = yy - q, bzz = zz - q;
  const p2 = bxx * bxx + byy * byy + bzz * bzz + 2 * p1;
  if (p2 < 1e-300) {
    if (out) out[0] = out[1] = out[2] = q;
    return q;
  }
  const p = Math.sqrt(p2 / 6);
  const ip = 1 / p;
  const cxx = bxx * ip, cyy = byy * ip, czz = bzz * ip;
  const cxy = xy * ip, cyz = yz * ip, czx = zx * ip;
  let r = 0.5 * (cxx * (cyy * czz - cyz * cyz)
               - cxy * (cxy * czz - cyz * czx)
               + czx * (cxy * cyz - cyy * czx));
  if (r < -1) r = -1; else if (r > 1) r = 1;
  if (!out) {
    // The largest root x = 1 + t has t in [0, 1]. Solve t^2(3+t) =
    // 2(1+r), retaining accuracy near the repeated root at r = -1.
    const f = 2 * (1 + r);
    if (f === 0) return q + p;
    const w = Math.sqrt(f / 3);
    // w = t sqrt(1+t/3). The approximation below starts within 1%
    // over the whole interval, so three Newton steps reach roundoff.
    let t = w / (1 + w / 7);
    for (let i = 0; i < 3; i++) t -= (t * t * (3 + t) - f) / (3 * t * (2 + t));
    return q + p * (1 + t);
  }
  const phi = Math.acos(r) / 3;
  const e0 = q + 2 * p * Math.cos(phi);
  const e2 = q + 2 * p * Math.cos(phi + TWO_PI_3);
  out[0] = e0;
  out[2] = e2;
  out[1] = 3 * q - e0 - e2;
}

/** Eigenvalues in descending order, written to out[0..2]. */
export function symEigenvalues(xx, yy, zz, xy, yz, zx, out) {
  eigenvalues(xx, yy, zz, xy, yz, zx, out);
}

/**
 * Unit eigenvector for a known eigenvalue `ev`, written to out[0..2].
 * Uses the largest cross product of the rows of (A - ev I); if the eigenvalue
 * is (numerically) repeated any vector of the eigenspace is returned.
 */
export function symEigenvector(xx, yy, zz, xy, yz, zx, ev, out) {
  const ax = xx - ev, ay = xy, az = zx;      // row 0
  const bx = xy, by = yy - ev, bz = yz;      // row 1
  const cx = zx, cy = yz, cz = zz - ev;      // row 2

  // row0 x row1, row0 x row2, row1 x row2
  const ux = ay * bz - az * by, uy = az * bx - ax * bz, uz = ax * by - ay * bx;
  const vx = ay * cz - az * cy, vy = az * cx - ax * cz, vz = ax * cy - ay * cx;
  const wx = by * cz - bz * cy, wy = bz * cx - bx * cz, wz = bx * cy - by * cx;
  const u2 = ux * ux + uy * uy + uz * uz;
  const v2 = vx * vx + vy * vy + vz * vz;
  const w2 = wx * wx + wy * wy + wz * wz;

  const a2 = ax * ax + ay * ay + az * az;
  const b2 = bx * bx + by * by + bz * bz;
  const c2 = cx * cx + cy * cy + cz * cz;
  const scale2 = a2 + b2 + c2;

  let m2 = u2, mx = ux, my = uy, mz = uz;
  if (v2 > m2) { m2 = v2; mx = vx; my = vy; mz = vz; }
  if (w2 > m2) { m2 = w2; mx = wx; my = wy; mz = wz; }

  if (m2 > 1e-20 * scale2 * scale2) {
    const s = 1 / Math.sqrt(m2);
    out[0] = mx * s; out[1] = my * s; out[2] = mz * s;
    return;
  }
  // Rank <= 1: the eigenspace is the plane orthogonal to the largest row
  // (or all of space if every row vanishes).
  let rx = ax, ry = ay, rz = az, r2 = a2;
  if (b2 > r2) { rx = bx; ry = by; rz = bz; r2 = b2; }
  if (c2 > r2) { rx = cx; ry = cy; rz = cz; r2 = c2; }
  if (r2 < 1e-300) { out[0] = 1; out[1] = 0; out[2] = 0; return; }
  // Any vector orthogonal to r.
  let px, py, pz;
  if (Math.abs(rx) <= Math.abs(ry) && Math.abs(rx) <= Math.abs(rz)) { px = 0; py = -rz; pz = ry; }
  else if (Math.abs(ry) <= Math.abs(rz)) { px = -rz; py = 0; pz = rx; }
  else { px = -ry; py = rx; pz = 0; }
  const s = 1 / Math.sqrt(px * px + py * py + pz * pz);
  out[0] = px * s; out[1] = py * s; out[2] = pz * s;
}

const _ev = new Float64Array(3);
const _vec = new Float64Array(3);

/**
 * Tensile part of a symmetric tensor (O'Brien & Hodgins 1999, eq. 29):
 *   A+ = sum_i max(0, lambda_i) n_i n_i^T
 * written to out[0..5]. Returns the largest eigenvalue.
 *
 * At most one eigenvector is ever needed: with mixed signs either a single
 * positive eigenvalue is projected out, or a single negative one is removed.
 */
export function tensilePart(xx, yy, zz, xy, yz, zx, out) {
  symEigenvalues(xx, yy, zz, xy, yz, zx, _ev);
  const e0 = _ev[0], e1 = _ev[1], e2 = _ev[2];
  if (e2 >= 0) {
    out[0] = xx; out[1] = yy; out[2] = zz; out[3] = xy; out[4] = yz; out[5] = zx;
  } else if (e0 <= 0) {
    out[0] = out[1] = out[2] = out[3] = out[4] = out[5] = 0;
  } else if (e1 <= 0) {
    // one tensile direction
    symEigenvector(xx, yy, zz, xy, yz, zx, e0, _vec);
    const nx = _vec[0], ny = _vec[1], nz = _vec[2];
    out[0] = e0 * nx * nx; out[1] = e0 * ny * ny; out[2] = e0 * nz * nz;
    out[3] = e0 * nx * ny; out[4] = e0 * ny * nz; out[5] = e0 * nz * nx;
  } else {
    // one compressive direction: A+ = A - e2 n n^T
    symEigenvector(xx, yy, zz, xy, yz, zx, e2, _vec);
    const nx = _vec[0], ny = _vec[1], nz = _vec[2];
    out[0] = xx - e2 * nx * nx; out[1] = yy - e2 * ny * ny; out[2] = zz - e2 * nz * nz;
    out[3] = xy - e2 * nx * ny; out[4] = yz - e2 * ny * nz; out[5] = zx - e2 * nz * nx;
  }
  return e0;
}

/**
 * Largest eigenvalue and its unit eigenvector (written to outVec[0..2]).
 */
export function maxEigen(xx, yy, zz, xy, yz, zx, outVec) {
  const ev = eigenvalues(xx, yy, zz, xy, yz, zx);
  symEigenvector(xx, yy, zz, xy, yz, zx, ev, outVec);
  return ev;
}
