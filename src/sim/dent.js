import { TP, TP_VOL } from './world.js';

// Keep at least a tenth of each tetrahedron's rest volume after plastic
// deformation. The caller has already limited bend at supports and the floor.
// Each edge gains a multiple of the same normal, so the determinant is
// affine in the dent scale. One pass gives a common scale for all vertices.
export function limitDent(w, tets, bend, nx, ny, nz) {
  const { x, tet, tp } = w;
  let scale = 1;
  for (let k = 0; k < tets.length; k++) {
    const t = tets[k], i = 4 * t;
    const a = tet[i], b = tet[i+1], c = tet[i+2], d = tet[i+3];
    const u = bend[b]-bend[a], v = bend[c]-bend[a], z = bend[d]-bend[a];
    if (u === 0 && v === 0 && z === 0) continue;

    const ax = x[3*a], ay = x[3*a+1], az = x[3*a+2];
    const bx = x[3*b]-ax, by = x[3*b+1]-ay, bz = x[3*b+2]-az;
    const cx = x[3*c]-ax, cy = x[3*c+1]-ay, cz = x[3*c+2]-az;
    const dx = x[3*d]-ax, dy = x[3*d+1]-ay, dz = x[3*d+2]-az;
    const trial = det(bx+nx*u, by+ny*u, bz+nz*u, cx+nx*v, cy+ny*v, cz+nz*v,
      dx+nx*z, dy+ny*z, dz+nz*z);
    const min = 6 * .1 * tp[TP*t + TP_VOL];
    if (trial >= min) continue;
    const current = det(bx,by,bz, cx,cy,cz, dx,dy,dz);
    if (trial >= current) continue;
    if (current <= min) return 0;
    scale = Math.min(scale, (current-min) / (current-trial));
  }
  return scale;
}

function det(bx,by,bz, cx,cy,cz, dx,dy,dz) {
  return bx*(cy*dz-cz*dy) + by*(cz*dx-cx*dz) + bz*(cx*dy-cy*dx);
}

// With overlapping dents the three edges vary linearly in the common
// recovery factor, so signed volume is cubic. Its four Bernstein coefficients
// bound the entire path. Each coefficient is affine in the new hit's scale,
// because this hit moves all nodes along a single normal.
export function limitCombinedDent(w,tets,bend,peak,prev,nx,ny,nz) {
  const {x,tet,tp,nodeOrigin}=w;
  const current=new Float64Array(4), trial=new Float64Array(4);
  let scale=1;
  for(const t of tets) {
    const a=tet[4*t], b=tet[4*t+1], c=tet[4*t+2], d=tet[4*t+3];
    const ia=3*nodeOrigin[a], ib=3*nodeOrigin[b], ic=3*nodeOrigin[c], id=3*nodeOrigin[d];
    for(let k=0;k<4;k++) {
      const s=k/3, r=1-s;
      const ax=x[3*a]-r*prev[ia], ay=x[3*a+1]-r*prev[ia+1], az=x[3*a+2]-r*prev[ia+2];
      const bx=x[3*b]-r*prev[ib]-ax, by=x[3*b+1]-r*prev[ib+1]-ay, bz=x[3*b+2]-r*prev[ib+2]-az;
      const cx=x[3*c]-r*prev[ic]-ax, cy=x[3*c+1]-r*prev[ic+1]-ay, cz=x[3*c+2]-r*prev[ic+2]-az;
      const dx=x[3*d]-r*prev[id]-ax, dy=x[3*d+1]-r*prev[id+1]-ay, dz=x[3*d+2]-r*prev[id+2]-az;
      const u=r*(bend[b]-bend[a])+s*(peak[b]-peak[a]);
      const v=r*(bend[c]-bend[a])+s*(peak[c]-peak[a]);
      const z=r*(bend[d]-bend[a])+s*(peak[d]-peak[a]);
      current[k]=det(bx,by,bz, cx,cy,cz, dx,dy,dz);
      trial[k]=det(bx+nx*u,by+ny*u,bz+nz*u, cx+nx*v,cy+ny*v,cz+nz*v, dx+nx*z,dy+ny*z,dz+nz*z);
    }
    toBernstein(current);
    toBernstein(trial);
    const min=.6*tp[TP*t+TP_VOL];
    for(let k=0;k<4;k++) {
      if(trial[k]<min && trial[k]<current[k]) {
        if(current[k]<=min) return 0;
        scale=Math.min(scale,(current[k]-min)/(current[k]-trial[k]));
      }
    }
  }
  return scale;
}

// Convert samples at 0, 1/3, 2/3 and 1 to cubic Bernstein coefficients.
function toBernstein(v) {
  const p=18*v[1]-9*v[2], q=18*v[2]-9*v[1];
  v[1]=(p-5*v[0]+2*v[3])/6;
  v[2]=(q+2*v[0]-5*v[3])/6;
}
