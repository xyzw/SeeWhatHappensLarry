import { prismMesh } from './prisms.js';
import { mulberry32 } from './rng.js';

// Outer profiles in (radius, height) millimetres. Each cubic continues
// from the previous endpoint, starting on the axis at the bottom. The
// offset along the inward normal forms both the floor and the inner wall.
const profiles = {
  vase: [
    [24, 0, 50, 0, 76, 0],
    [108, 0, 114, 36, 134, 82],
    [159, 139, 176, 171, 176, 227],
    [176, 331, 65, 339, 65, 451],
    [65, 502, 89, 505, 89, 550],
  ],
  pot: [
    [36, 0, 74, 0, 112, 0],
    [143, 0, 148, 31, 155, 67],
    [167, 128, 177, 193, 186, 231],
    [193, 261, 215, 256, 215, 295],
    [215, 304, 215, 313, 215, 322],
  ],
  bowl: [
    [25, 0, 50, 0, 78, 0],
    [109, 0, 112, 19, 141, 42],
    [192, 82, 225, 140, 233, 218],
  ],
};

// Tabulate arc length to keep the meridian spacing close to the hoop
// spacing even at the foot, shoulders and flared rim.
function profile(shape, h, thickness) {
  const table = [];
  let length = 0, r0 = 0, y0 = 0;
  for (const [r1, y1, r2, y2, r3, y3] of profiles[shape]) {
    for (let i = table.length ? 1 : 0; i <= 80; i++) {
      const t = i / 80, s = 1 - t;
      const cubic = (a,b,c,d) => .001 * (s*s*s*a + 3*s*t*(s*b + t*c) + t*t*t*d);
      const tangent = (a,b,c,d) => s*s*(b-a) + 2*s*t*(c-b) + t*t*(d-c);
      const r = cubic(r0,r1,r2,r3), y = cubic(y0,y1,y2,y3);
      const dr = tangent(r0,r1,r2,r3), dy = tangent(y0,y1,y2,y3);
      const k = thickness / Math.hypot(dr,dy);
      const innerR = r - dy*k, innerY = y + dr*k;
      const prev = table.at(-1);
      if (prev) length += .5 * Math.hypot(r + innerR - prev.r - prev.innerR, y + innerY - prev.y - prev.innerY);
      table.push({r, y, innerR, innerY, length});
    }
    r0 = r3; y0 = y3;
  }
  const steps = Math.max(2, Math.round(length / (.88*h)));
  const rows = [];
  for (let i = 0, j = 1; i <= steps; i++) {
    const distance = length * (i / steps);
    while (table[j].length < distance) j++;
    const a = table[j-1], b = table[j], t = (distance-a.length) / (b.length-a.length);
    rows.push(['r','y','innerR','innerY'].map(key => a[key] + t*(b[key]-a[key])));
  }
  return rows;
}

// Connect closed rings with differing vertex counts. Walk both sets of
// angular edge midpoints in order, sharing the seam vertices exactly.
function join(a, b, triangles) {
  if (a.n === 1) {
    for (let j = 0; j < b.n; j++) triangles.push(a.start, b.start+j, b.start+(j+1)%b.n);
    return;
  }
  for (let i = 0, j = 0; i < a.n || j < b.n;) {
    const u = a.start + i%a.n, v = b.start + j%b.n;
    if (j === b.n || (i < a.n && (i+.5+a.phase)*b.n < (j+.5+b.phase)*a.n)) {
      triangles.push(u, a.start + (++i)%a.n, v);
    } else {
      triangles.push(u, b.start + (++j)%b.n, v);
    }
  }
}

export function buildVessel({shape, h, thickness, seed = 1, layers = 1}) {
  const rows = profile(shape, h, thickness), rng = mulberry32(seed);
  const positions = [], triangles = [];
  let prev;
  for (let row = 0; row < rows.length; row++) {
    const [r,y,innerR,innerY] = rows[row];
    const n = row === 0 ? 1 : Math.max(6, Math.round(Math.PI * (r + innerR) / h));
    const phase = (row % 2 ? .25 : -.25) + .14 * (rng() - .5);
    const ring = {start: positions.length / (3*(layers+1)), n, phase};
    for (let j = 0; j < n; j++) {
      const angle = 2 * Math.PI * (j + phase) / n;
      for (let l = 0; l <= layers; l++) {
        const radius = r + (innerR-r)*l/layers;
        positions.push(radius*Math.sin(angle), y + (innerY-y)*l/layers, radius*Math.cos(angle));
      }
    }
    if (prev) join(prev,ring,triangles);
    prev = ring;
  }
  return prismMesh(Float64Array.from(positions), triangles, layers, rng);
}
