// A hollow loop with a twisting elliptical cross section. The two angles
// wrap around independently, so there are no duplicate nodes at either seam.
import { mulberry32 } from './rng.js';
import { prismMesh } from './prisms.js';

const TAU = 2 * Math.PI;

/** Sweep the shell in metres. Each column stores the outer node first. */
export function buildSculpture({ h = .025, thickness = .012, seed = 7 } = {}) {
  const random = mulberry32(seed);
  // Approximate arc lengths along the centreline and around a cross section.
  const rows = Math.ceil(1.08 / h), cols = Math.ceil(.4 / h);
  const X = new Float64Array(6 * rows * cols);
  const triangles = new Int32Array(6 * rows * cols);

  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) {
      const k = i * cols + j;
      const t = TAU * (i + .11 * (random() - .5)) / rows;
      const angle = TAU * (j + .11 * (random() - .5)) / cols;
      const s = Math.sin(t), c = Math.cos(t);
      const twist = 1.5 * t - .2 * s + .18, ct = Math.cos(twist), st = Math.sin(twist);
      // The major axis rolls through three half-turns. Counter-rotate the
      // sample angle so the lattice closes smoothly and avoids long skew
      // edges at the inside bend. The through-wall edge has length thickness.
      const q = angle - twist;
      const a = .081 + .004 * c + .002 * s, b = .05 - .002 * c - .002 * s;
      for (let layer = 0; layer <= 1; layer++) {
        const u = (a - layer * thickness) * Math.cos(q);
        const v = (b - layer * thickness) * Math.sin(q);
        const r = ct * u - st * v, z = st * u + ct * v;
        const o = 6 * k + 3 * layer;
        X[o] = (.134 + r + .009 * Math.sin(3 * t)) * s - .044 * c + .003 * Math.sin(2 * t);
        X[o + 1] = .278 - (.205 + r) * c;
        X[o + 2] = z + (.036 * Math.sin(2 * t) - .021 * s);
      }
      // Lift both ends of a column together to form a flat foot.
      if (X[6 * k + 1] < 0) {
        X[6 * k + 4] -= X[6 * k + 1];
        X[6 * k + 1] = 0;
      }
    }
  }

  // Prefer the shorter diagonal measured over both skins. Break near-ties
  // with the seed to prevent a single preferred direction for cracks.
  function length2(a, b) {
    let sum = 0;
    for (let k = 0; k < 6; k++) sum += (X[6 * a + k] - X[6 * b + k]) ** 2;
    return sum;
  }
  for (let i = 0; i < rows; i++) {
    const next = ((i + 1) % rows) * cols;
    for (let j = 0; j < cols; j++) {
      const k = i * cols + j;
      const right = i * cols + (j + 1) % cols;
      const up = next + j;
      const diag = next + (j + 1) % cols;
      if (length2(k, diag) < length2(right, up) * (.91 + .18 * random())) {
        triangles.set([k, up, diag, k, diag, right], 6 * k);
      } else {
        triangles.set([k, up, right, up, diag, right], 6 * k);
      }
    }
  }
  return prismMesh(X, triangles, 1, random);
}
