// Collide a tool of finite effective mass against a weighted patch of nodes.
// a_i = m_i w_i / sum(m w) interpolates the contact velocity and distributes
// the equal & opposite impulse. This avoids injecting unbounded energy when
// the crowbar happens to land exactly on a very light node.
export function strikeNodes(sim,point,direction,radius,speed,mass=2.1,component) {
  const {world:w,fragments:fr}=sim;
  fr.syncPositions();
  const {x,v,clamped}=w;
  function distance2(n) {
    const j=3*n;
    return (x[j]-point.x)**2+(x[j+1]-point.y)**2+(x[j+2]-point.z)**2;
  }
  let closest=-1,dist=Infinity;
  for(let i=0;i<(component?.nodes.length ?? w.nNodes);i++) {
    const n=component ? component.nodes[i] : i;
    if(clamped[n] || w.nodeHead[n]<0) continue;
    const d=distance2(n);
    if(d<dist) {closest=n;dist=d;}
  }
  if(closest<0) return 0;
  const body=component ?? fr.rigids[fr.nodeRigid[closest]];
  const nodes=body?.nodes ?? w.activeNodes.subarray(0,w.nActiveNodes);
  if(body) fr.thaw(body);
  // Expand to the nearest mobile sample even near a clamped frame.
  const weight=n=>clamped[n]?0:Math.max(0,1-(distance2(n)-dist)/(radius*radius))**2;
  const {x:dx,y:dy,z:dz}=direction;
  let m1=0,m2=0,momentum=0;
  for(const n of nodes) {
    const g=weight(n),m=w.mass[n]*g,j=3*n;
    m1+=m;m2+=m*g;
    momentum+=m*(dx*v[j]+dy*v[j+1]+dz*v[j+2]);
  }
  if(!m1) return 0;
  const impulse=1.08*Math.max(0,speed-momentum/m1)/(1/mass+m2/(m1*m1));
  for(const n of nodes) {
    const dv=impulse*weight(n)/m1,j=3*n;
    v[j]+=dx*dv;v[j+1]+=dy*dv;v[j+2]+=dz*dv;
  }
  return impulse;
}

// Preserve the post-fracture topology, linear and angular momentum. The
// solver has already split the bonds. Detached pieces now fall as rigids.
export function finishFEM(sim) {
  const {fragments:fr,world:w}=sim;
  if(w.nActiveTets) fr.scan(true,w.time,true);
  w.nHot=0;
  fr._setDt();
}
