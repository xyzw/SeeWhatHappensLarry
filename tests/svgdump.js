// Debug rendering of a wall to SVG (front view, coloured by connected fragment,
// crack faces in black) plus a side view of the node cloud. Development aid only.
export function fragmentsOf(w) {
  const parent = new Int32Array(w.nNodes);
  for (let i = 0; i < w.nNodes; i++) parent[i] = i;
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  for (let t = 0; t < w.nTets; t++) {
    if (!w.tetAlive[t]) continue;
    const a = find(w.tet[4 * t]);
    for (let k = 1; k < 4; k++) { const b = find(w.tet[4 * t + k]); if (b !== a) parent[b] = a; }
  }
  const root = new Int32Array(w.nNodes);
  const size = new Map();
  for (let i = 0; i < w.nNodes; i++) root[i] = find(i);
  for (let t = 0; t < w.nTets; t++) { if (!w.tetAlive[t]) continue; const r = root[w.tet[4 * t]]; size.set(r, (size.get(r) || 0) + 1); }
  return { root, size };
}

export function wallSVG(w, opts = {}) {
  const S = opts.scale ?? 1000;         // px per metre
  const W = opts.width ?? 0.5, H = opts.height ?? 0.6, pad = 0.08;
  const zRange = opts.zRange ?? 0.3;
  const { root, size } = fragmentsOf(w);
  const sx = (x) => ((x + W / 2 + pad) * S).toFixed(1);
  const sy = (y) => ((H + pad - y) * S).toFixed(1);
  const panelW = (W + 2 * pad) * S, panelH = (H + 2 * pad) * S;
  const sideW = (zRange * 2 + 2 * pad) * S;
  const szx = (z) => (panelW + (zRange + pad - z) * S).toFixed(1);
  let s = `<svg xmlns="http://www.w3.org/2000/svg" width="${(panelW + sideW).toFixed(0)}" height="${panelH.toFixed(0)}" viewBox="0 0 ${(panelW + sideW).toFixed(0)} ${panelH.toFixed(0)}">`;
  s += `<rect width="100%" height="100%" fill="#14161a"/>`;
  const col = (r) => {
    const n = size.get(r) || 0;
    if (n > 0.5 * w.nTets) return '#5a6b8c';
    let h = Math.imul(r ^ 0x9e3779b9, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
    return `hsl(${(h >>> 0) % 360},70%,${50 + ((h >>> 9) % 20)}%)`;
  };
  const zTop = opts.zTop;
  // front view: faces whose three nodes were on the +z surface at rest
  for (let t = 0; t < w.nTets; t++) {
    if (!w.tetAlive[t]) continue;
    for (let f = 0; f < 4; f++) {
      const a = w.tet[4 * t + ((f + 1) & 3)], b = w.tet[4 * t + ((f + 2) & 3)], c = w.tet[4 * t + ((f + 3) & 3)];
      if (Math.abs(w.X[3 * a + 2] - zTop) > 1e-9 || Math.abs(w.X[3 * b + 2] - zTop) > 1e-9 || Math.abs(w.X[3 * c + 2] - zTop) > 1e-9) continue;
      let fill = col(root[a]);
      if (opts.plastic) {
        const p = Math.min(1, w.plasticStrain(t) / opts.plastic);
        fill = `rgb(${(40 + 215 * p) | 0},${(60 + 120 * (1 - p)) | 0},${(140 * (1 - p)) | 0})`;
      }
      s += `<polygon points="${sx(w.x[3 * a])},${sy(w.x[3 * a + 1])} ${sx(w.x[3 * b])},${sy(w.x[3 * b + 1])} ${sx(w.x[3 * c])},${sy(w.x[3 * c + 1])}" fill="${fill}" stroke="${fill}" stroke-width="0.4"/>`;
    }
  }
  // crack faces
  let d = '';
  for (let t = 0; t < w.nTets; t++) {
    if (!w.tetAlive[t]) continue;
    for (let f = 0; f < 4; f++) {
      if (!w.faceCrack[4 * t + f]) continue;
      const a = w.tet[4 * t + ((f + 1) & 3)], b = w.tet[4 * t + ((f + 2) & 3)], c = w.tet[4 * t + ((f + 3) & 3)];
      d += `M${sx(w.x[3 * a])},${sy(w.x[3 * a + 1])}L${sx(w.x[3 * b])},${sy(w.x[3 * b + 1])}L${sx(w.x[3 * c])},${sy(w.x[3 * c + 1])}Z`;
    }
  }
  s += `<path d="${d}" fill="none" stroke="#000" stroke-width="1.1" stroke-linejoin="round"/>`;
  for (const b of w.balls) {
    s += `<circle cx="${sx(b.pos[0])}" cy="${sy(b.pos[1])}" r="${(b.radius * S).toFixed(1)}" fill="none" stroke="#ffd24a" stroke-width="2" stroke-dasharray="6 4"/>`;
  }
  // side view (z horizontal, y vertical)
  for (let n = 0; n < w.nNodes; n++) {
    if (w.nodeHead[n] < 0) continue;
    const z = w.x[3 * n + 2];
    if (Math.abs(z) > zRange) continue;
    s += `<circle cx="${szx(z)}" cy="${sy(w.x[3 * n + 1])}" r="1.3" fill="${col(root[n])}"/>`;
  }
  for (const b of w.balls) {
    if (Math.abs(b.pos[2]) < zRange) s += `<circle cx="${szx(b.pos[2])}" cy="${sy(b.pos[1])}" r="${(b.radius * S).toFixed(1)}" fill="none" stroke="#ffd24a" stroke-width="2"/>`;
  }
  if (opts.label) s += `<text x="12" y="26" fill="#fff" font-family="Helvetica" font-size="20">${opts.label}</text>`;
  s += `</svg>`;
  return s;
}
