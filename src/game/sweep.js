import { Triangle, Vector3 } from '../../vendor/three/three.module.js';

// Metres. All scratch storage is shared by the synchronous narrow phase.
// Only successful contacts allocate vectors that escape the query.
const tolerance=1e-7;
const tri=new Triangle(),face=new Vector3();
const p=new Vector3(),q=new Vector3(),axis=new Vector3();
const dp=new Vector3(),dq=new Vector3(),edge=new Vector3(),offset=new Vector3();
const cross=new Vector3(),tmp=new Vector3(),onAxis=new Vector3(),onEdge=new Vector3();
const point=new Vector3(),normal=new Vector3();
const clamp=t=>Math.max(0,Math.min(1,t));
let along,best;

// Closest pair on two finite segments, including parallel and collapsed
// edges. Use cross products to avoid subtracting nearly equal squared dots.
function edgePair(a,b,length2) {
  edge.subVectors(b,a);
  offset.subVectors(p,a);
  const ee=edge.lengthSq(),ae=axis.dot(edge),ar=axis.dot(offset);
  const det=cross.crossVectors(axis,edge).lengthSq();
  let s=det ? clamp(tmp.crossVectors(edge,offset).dot(cross)/det) : 0;
  let t=ee ? (ae*s+edge.dot(offset))/ee : 0;
  if(t<0 || !ee) {
    t=0;
    s=length2 ? clamp(-ar/length2) : 0;
  } else if(t>1) {
    t=1;
    s=length2 ? clamp((ae-ar)/length2) : 0;
  }
  onAxis.copy(p).addScaledVector(axis,s);
  onEdge.copy(a).addScaledVector(edge,t);
  const d2=onAxis.distanceToSquared(onEdge);
  if(d2<best) {
    best=d2;
    point.copy(onEdge);
    normal.subVectors(onAxis,onEdge);
    along=s;
  }
}

function distance(a0,b0,time) {
  p.copy(a0).addScaledVector(dp,time);
  q.copy(b0).addScaledVector(dq,time);
  axis.subVectors(q,p);
  const {a,b,c}=tri;
  // An interior closest point lies under the end nearest the plane or
  // where the axis pierces it. Otherwise a boundary edge attains the minimum.
  if(face.lengthSq()) {
    const h=offset.subVectors(p,a).dot(face),dh=axis.dot(face);
    along=dh ? clamp(-h/dh) : 0;
    const height=h+along*dh;
    point.copy(p).addScaledVector(axis,along).addScaledVector(face,-height);
    if(tri.containsPoint(point)) {
      normal.copy(face);
      if(height<0) normal.negate();
      return Math.abs(height);
    }
  }
  best=Infinity;
  const length2=axis.lengthSq();
  edgePair(a,b,length2);
  edgePair(b,c,length2);
  edgePair(c,a,length2);
  const d=Math.sqrt(best);
  if(d) normal.multiplyScalar(1/d);
  return d;
}

function contact(time,d) {
  // An axis already intersecting the face has no separation direction.
  if(d<1e-12) {
    const v=tmp.lerpVectors(dp,dq,along);
    if(!face.lengthSq()) {
      if(v.lengthSq()) normal.copy(v).normalize().negate();
      else normal.set(0,1,0);
    } else {
      normal.copy(face);
      if(normal.dot(v)>0) normal.negate();
    }
  }
  return {time,point:point.clone(),normal:normal.clone(),along};
}

// Very shallow grazing with rotating stock can stall advancement. Search
// the remaining interval in time order, rejecting entire spans when both
// moving ends stay outside a separating plane throughout the span.
function bisect(a0,b0,radius,lo,hi,speed) {
  const time=(lo+hi)*.5,half=(hi-lo)*.5;
  const d=distance(a0,b0,time);
  if(!(d<=radius+half*speed+tolerance)) return null;
  if(half*speed<=tolerance || time===lo || time===hi)
    return d<=radius+tolerance ? contact(time,d) : null;
  if(d>radius) {
    const support=Math.max(tri.a.dot(normal),tri.b.dot(normal),tri.c.dot(normal))+radius+1e-12;
    if(p.dot(normal)-Math.abs(dp.dot(normal))*half>support &&
       q.dot(normal)-Math.abs(dq.dot(normal))*half>support) return null;
  }
  return bisect(a0,b0,radius,lo,time,speed) || bisect(a0,b0,radius,time,hi,speed);
}

// The two end centres travel linearly from a0,b0 to a1,b1. Time is a
// fraction of this interval. The result's point is on the triangle, the
// normal faces the tool, and along interpolates between its end centres.
export function sweepCapsule(a0,b0,a1,b1,radius,a,b,c,limit=1) {
  if(!(limit>=0 && radius>=0)) return null;
  limit=Math.min(1,limit);
  tri.set(a,b,c);
  tri.getNormal(face);
  dp.subVectors(a1,a0);
  dq.subVectors(b1,b0);
  let time=0;
  for(let i=0;i<16;i++) {
    const d=distance(a0,b0,time);
    if(d<=radius+tolerance) return contact(time,d);
    if(time>=limit) return null;
    // The capsule cannot touch until one endpoint reaches the triangle's
    // support plane offset by the radius. A rotating bar has two different
    // approach speeds, so retain the earlier of the two crossing times.
    const support=Math.max(a.dot(normal),b.dot(normal),c.dot(normal))+radius+1e-12;
    const gapP=p.dot(normal)-support,gapQ=q.dot(normal)-support;
    if(!Number.isFinite(gapP+gapQ)) return null;
    if(gapP<=0 || gapQ<=0) break;
    const vp=dp.dot(normal),vq=dq.dot(normal);
    const step=Math.min(vp<0 ? -gapP/vp : Infinity,vq<0 ? -gapQ/vq : Infinity);
    time+=step;
    if(time>limit) return null;
  }
  const speed=Math.max(dp.length(),dq.length());
  return Number.isFinite(speed) ? bisect(a0,b0,radius,time,limit,speed) : null;
}
