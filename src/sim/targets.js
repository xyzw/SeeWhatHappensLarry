import { buildPlate } from './platemesh.js';
import { buildVessel } from './vessels.js';
import { buildSculpture } from './sculpture.js';

// Nominal envelope, first strike and launch distance in metres. All lanes
// share a floor at y=0 and fire from positive Z, independent of the camera.
export const TARGETS = {
  plate:     { label:'Plate',     width:.5,   height:.6,   aim:[0,.36],     standoff:.75, build:buildPlate },
  vase:      { label:'Vase',      width:.352, height:.55,  aim:[0,.24],     standoff:.53, build:buildVessel },
  pot:       { label:'Pot',       width:.43,  height:.322, aim:[0,.18],     standoff:.48, build:buildVessel },
  bowl:      { label:'Bowl',      width:.466, height:.218, aim:[0,.147],    standoff:.43, build:buildVessel },
  sculpture: { label:'Sculpture', width:.4,   height:.54,  aim:[.13,.335],  standoff:.59, build:buildSculpture },
};

// Two-sided ray/triangle intersection on the actual visible topology.
// Picking and launch depth use the same test, including newly opened faces.
export function surfacePoint(pos, topo, origin, direction) {
  const {x:dx, y:dy, z:dz} = direction;
  let nearest = Infinity;
  for (const faces of [topo.skin,topo.flat]) {
    for (let i = 0; i < faces.length; i += 3) {
      const a = 3*faces[i], b = 3*faces[i+1], c = 3*faces[i+2];
      const ux = pos[b]-pos[a], uy = pos[b+1]-pos[a+1], uz = pos[b+2]-pos[a+2];
      const vx = pos[c]-pos[a], vy = pos[c+1]-pos[a+1], vz = pos[c+2]-pos[a+2];
      const px = dy*vz-dz*vy, py = dz*vx-dx*vz, pz = dx*vy-dy*vx;
      const det = ux*px+uy*py+uz*pz;
      if (Math.abs(det) < 1e-14) continue;
      const x = origin.x-pos[a], y = origin.y-pos[a+1], z = origin.z-pos[a+2];
      const u = (x*px+y*py+z*pz)/det;
      if (u < -1e-8 || u > 1+1e-8) continue;
      const qx = y*uz-z*uy, qy = z*ux-x*uz, qz = x*uy-y*ux;
      const v = (dx*qx+dy*qy+dz*qz)/det;
      if (v < -1e-8 || u+v > 1+1e-8) continue;
      const t = (vx*qx+vy*qy+vz*qz)/det;
      if (t >= 0 && t < nearest) nearest = t;
    }
  }
  if (!Number.isFinite(nearest)) return null;
  return {x:origin.x+nearest*dx, y:origin.y+nearest*dy, z:origin.z+nearest*dz};
}

export function frontDepth(pos, topo, x, y) {
  return surfacePoint(pos,topo,{x,y,z:1},{x:0,y:0,z:-1})?.z;
}
