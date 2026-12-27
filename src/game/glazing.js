import { Vector3 } from '../../vendor/three/three.module.js';
import { delaunay, focusedScale, poissonDisk } from '../sim/delaunay.js';
import { focusedAreaFraction } from '../sim/platemesh.js';
import { prismMesh } from '../sim/prisms.js';
import { mulberry32 } from '../sim/rng.js';
import { DEFAULT_DETAIL, DETAILS } from './detail.js';

// Unroll the panel to a trapezoid measured in metres. Uniform UV samples
// would squeeze the quarter window's columns together at its narrow tip.
export function glassMesh(target,point,detail=DEFAULT_DETAIL) {
  const surface=target.root.userData.glassSurface;
  const at=(u,v)=>new Vector3(...surface(u,v));
  const origin=at(0,0), base=at(1,0).sub(origin), left=at(0,1), right=at(1,1);
  const bottom=base.length(),top=right.distanceTo(left);
  const along=base.normalize(), offset=left.sub(origin);
  const skew=along.dot(offset), rise=offset.addScaledVector(along,-skew);
  const height=rise.length(), up=rise.normalize();
  const width=v=>bottom+(top-bottom)*v;
  const corners=[[0,0],[bottom,0],[skew+top,height],[skew,height]];
  const fixed=[];
  const area=height*(bottom+top)*.5;
  const lamp=target.kind==='lamp';
  const baseSpacing=Math.sqrt(area/(lamp?50:105));
  const spacing=baseSpacing*(lamp ? DETAILS[detail].spacing : DETAILS[detail].glass);
  // Refine the strike and grade back to the coarse mesh outside it. Keep
  // the crowbar contact radius tied to the original pane spacing.
  const impact=new Vector3().subVectors(point,origin);
  const fx=impact.dot(along), fy=impact.dot(up);
  const radius=target.root.userData.focusRadius;
  const focus=radius && {aim:[fx,fy],radius,outer:1.42*spacing};
  const h=focus ? .48*spacing : spacing;
  const scale=focus ? focusedScale(h,focus,.28)
    : (x,y)=>Math.min(1.42,1+.10*Math.hypot(x-fx,y-fy)/spacing);
  if(!focus) scale.max=1.42;

  // Space rim nodes on light covers slightly farther apart to preserve
  // a mobile interior across the narrowest strip of glass.
  const rimSpacing=lamp?1.14*spacing:spacing;
  for(let j=0;j<4;j++) {
    const [x,y]=corners[j], [a,b]=corners[(j+1)%4];
    const length=Math.hypot(a-x,b-y);
    const count=Math.max(1,Math.round(length/rimSpacing));
    for(let i=0;i<count;i++) {
      fixed.push(x+(a-x)*i/count,y+(b-y)*i/count);
      // Split long rim edges near a strike to avoid thin boundary tets.
      if(focus) {
        const t=(i+.5)/count, mx=x+(a-x)*t, my=y+(b-y)*t;
        if(length/count>1.5*h*scale(mx,my)) fixed.push(mx,my);
      }
    }
  }

  // Reserve clearance along both slanted pillars and the two parallel edges.
  const clearance=(x,y)=>{
    const v=y/height, dx=x-skew*v;
    return Math.min(y,height-y,dx/Math.hypot(1,skew/height),
      (width(v)-dx)/Math.hypot(1,(skew+top-bottom)/height));
  };
  const rim=fixed.length/2;
  if(clearance(fx,fy)>.75*h) fixed.push(fx,fy);
  const rng=mulberry32(1237+Math.round(area*1000));
  const points=poissonDisk(Math.min(0,skew),0,Math.max(bottom,skew+top),height,
    .58*h,rng,fixed,.48*h,30,scale);
  for(let i=fixed.length;i<points.length;i+=2) {
    const x=points[i], y=points[i+1];
    if(clearance(x,y)>=.48*h*scale(x,y)) fixed.push(x,y);
  }
  const pts=Float64Array.from(fixed);
  const triangles=delaunay(pts);
  const X=new Float64Array(fixed.length*3);
  const thickness=.014;
  for(let i=0;i<fixed.length;i+=2) {
    const v=fixed[i+1]/height, u=(fixed[i]-v*skew)/width(v);
    const p=at(u,v), eps=.0001;
    const du=at(u+eps,v).sub(at(u-eps,v)), dv=at(u,v+eps).sub(at(u,v-eps));
    const normal=du.cross(dv).normalize();
    // The car is centred at (0,0,0). Order each column outside to inside.
    const d=normal.dot(p)>0 ? thickness/2 : -thickness/2;
    p.addScaledVector(normal,d).toArray(X,3*i);
    p.addScaledVector(normal,-2*d).toArray(X,3*i+3);
  }
  const mesh=prismMesh(X,triangles,1,rng);
  if(focus) mesh.massBudgetFraction=focusedAreaFraction(fixed,triangles,focus,area);
  // Boundary columns precede the interior samples. Clamp both faces to
  // the frame, leaving the interior free to bend and tear on impact.
  const clamp=(x,y,z,node)=>node<2*rim;
  return {mesh,clamp,spacing:baseSpacing,tri2d:{pts,tris:triangles}};
}
