// A column is the ordered sequence of points through the wall thickness.
// Assign one priority to each column, so adjacent triangles always agree
// on the diagonal of their shared quadrilateral, even on curved shells.
export function prismMesh(X, triangles, layers, rng, order = null) {
  const stride = layers + 1;
  const nNodes = X.length / 3, n2 = nNodes / stride;
  const nt2 = triangles.length / 3;
  // Random priority per column decides how each prism is cut.
  const prio = new Float64Array(n2);
  for (let i = 0; i < n2; i++) prio[i] = rng();

  const nTets = nt2 * 3 * layers;
  const tets = new Int32Array(4 * nTets);
  // Fracture cells: the three tets of a prism never separate from each other,
  // so cracks run along prism walls and leave clean, plate-like shards.
  const cells = new Int32Array(nTets);
  let w = 0;
  const emit = (a, b, c, d) => {
    // Orient positively: (b-a) x (c-a) . (d-a) > 0
    const ax = X[3 * a], ay = X[3 * a + 1], az = X[3 * a + 2];
    const ux = X[3 * b] - ax, uy = X[3 * b + 1] - ay, uz = X[3 * b + 2] - az;
    const vx = X[3 * c] - ax, vy = X[3 * c + 1] - ay, vz = X[3 * c + 2] - az;
    const qx = X[3 * d] - ax, qy = X[3 * d + 1] - ay, qz = X[3 * d + 2] - az;
    const det = (uy * vz - uz * vy) * qx + (uz * vx - ux * vz) * qy + (ux * vy - uy * vx) * qz;
    if (det < 0) { const s = b; b = c; c = s; }
    tets[w++] = a; tets[w++] = b; tets[w++] = c; tets[w++] = d;
  };
  for (let ti = 0; ti < nt2; ti++) {
    const t = order ? order[ti] : ti;
    let p0 = triangles[3 * t], p1 = triangles[3 * t + 1], p2i = triangles[3 * t + 2];
    // sort the three columns by priority
    if (prio[p0] > prio[p1]) { const s = p0; p0 = p1; p1 = s; }
    if (prio[p1] > prio[p2i]) { const s = p1; p1 = p2i; p2i = s; }
    if (prio[p0] > prio[p1]) { const s = p0; p0 = p1; p1 = s; }
    for (let l = 0; l < layers; l++) {
      const b0 = p0 * stride + l, b1 = p1 * stride + l, b2 = p2i * stride + l;
      const t0 = b0 + 1, t1 = b1 + 1, t2n = b2 + 1;
      const cell = (w >> 2) / 3;
      cells[w >> 2] = cell; cells[(w >> 2) + 1] = cell; cells[(w >> 2) + 2] = cell;
      emit(b0, b1, b2, t2n);
      emit(b0, b1, t1, t2n);
      emit(b0, t0, t1, t2n);
    }
  }

  // Each separated prism needs six private nodes.
  return { X, tets, cells, nNodes, nTets, columns: n2, layers, maxSplitNodes: 2 * nTets };
}
