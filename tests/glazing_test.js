import { Raycaster, Scene, Triangle, Vector3 } from '../vendor/three/three.module.js';
import { car } from '../src/game/car.js';
import { glassMesh } from '../src/game/glazing.js';
import { DETAILS } from '../src/game/detail.js';
import { meshStats } from '../src/sim/platemesh.js';
import { check, summary } from './harness.js';

// Compare the solver's geometry against the actual draw mesh. In particular,
// the steep taper of the quarter window needs to leave a usable FEM timestep.
const targets=car(new Scene());
const panes=targets.filter(t=>t.kind==='glass'),lamps=targets.filter(t=>t.kind==='lamp');
const windshield=panes.find(t=>t.name==='Windshield');
for(const u of [.25,.5,.75]) {
  const hit=new Vector3(...windshield.root.userData.glassSurface(u,.52));
  const {mesh}=glassMesh(windshield,hit);
  let core=0,near=0,far=0;
  for(let j=0;j<mesh.X.length;j+=6) {
    const d=hit.distanceTo(new Vector3().fromArray(mesh.X,j));
    if(d<.10) core++;
    if(d<.19) near++;
    if(d>.35) far++;
  }
  check(core>=18 && near>=65 && far<110 && mesh.nTets<1450,
    'dense windshield sampling follows the strike without refining the entire surface at u='+u);
  check(mesh.massBudgetFraction>.045 && mesh.massBudgetFraction<.065,
    'the fine disk covers about 5.5% of the windshield at u='+u);
}
check(panes.length===6,'the coupe has six individually meshed panes');
check(lamps.length===4,'four light covers share the curved glass mesh path');
for(const t of [...panes,...lamps]) {
  const centre=new Vector3(...t.root.userData.glassSurface(.5,.5));
  const levels=DETAILS.map((_,i)=>glassMesh(t,centre,i));
  check(levels.every(({mesh,spacing},i)=>spacing===levels[0].spacing &&
    (i===0 || mesh.nTets>levels[i-1].mesh.nTets) && meshStats(mesh).minAltitude>.008),
    t.name+' gains well-shaped elements at every level with the same physical contact area');
  const geom=t.root.children[0].geometry;
  const faces=[];
  let area=0;
  for(let i=0;i<geom.index.count;i+=3) {
    const tri=new Triangle().setFromAttributeAndIndices(geom.attributes.position,
      geom.index.getX(i),geom.index.getX(i+1),geom.index.getX(i+2));
    faces.push(tri);
    area+=tri.getArea();
  }
  let fits=true,volume=true,quality=true,boundary=true;
  const near=new Vector3(),normal=new Vector3();
  const [minTets,maxTets]=t===windshield?[650,1450]:t.kind==='lamp'?[160,400]:[400,1100];
  // Establish the unrefined rim count before testing strikes near the frame.
  const samples=[[.5,.5],[0,0],[.93,.98],[.12,.6],[1,0]];
  if(t===windshield) samples.push([.025,.5],[.97,.45],[.5,.03],[.5,.97]);
  let centreRim=0;
  for(const [u,v] of samples) {
    const p=new Vector3(...t.root.userData.glassSurface(u,v));
    const {mesh,clamp}=glassMesh(t,p);
    const st=meshStats(mesh);
    volume &&= Math.abs(st.volume/(.014*area)-1)<.003;
    quality &&= st.nTets>=minTets && st.nTets<=maxTets && st.minVolume>0 && st.minAltitude>.008;
    let clamped=0;
    for(let j=0;j<mesh.X.length;j+=6) {
      const a=new Vector3().fromArray(mesh.X,j), b=new Vector3().fromArray(mesh.X,j+3);
      const fixed=clamp(a.x,a.y,a.z,j/3);
      boundary &&= fixed===clamp(b.x,b.y,b.z,j/3+1);
      if(fixed) clamped++;
      if(u!==.5 || v!==.5) continue;
      const mid=a.clone().lerp(b,.5);
      let min=Infinity;
      for(const tri of faces) {
        const distance=tri.closestPointToPoint(mid,near).distanceTo(mid);
        if(distance<min) { min=distance;tri.getNormal(normal); }
      }
      fits &&= min<.0003 && Math.abs(a.distanceTo(b)-.014)<1e-10 && normal.dot(a.sub(b).normalize())>.99;
    }
    if(u===.5 && v===.5) centreRim=clamped;
    if(t===windshield && Math.min(u,v,1-u,1-v)<.05)
      boundary &&= clamped>centreRim && st.minAltitude>.009;
    // Euler's formula for the triangulated disk, with 3 tets per prism.
    boundary &&= clamped>0 && clamped<mesh.columns/2 && mesh.nTets===3*(2*mesh.columns-2-clamped);
  }
  check(fits && volume,t.name+' nodes follow the rendering within 0.3 mm, with consistent normals and volume');
  check(quality && boundary,t.name+' has a clamped rim and well-shaped tets for centre and edge strikes');
}
for(const t of lamps) {
  const mid=new Vector3(...t.root.userData.glassSurface(.5,.5));
  const dir=new Vector3(-Math.sign(mid.x),0,0);
  const ray=new Raycaster(mid.clone().addScaledVector(dir,-.5),dir);
  const first=ray.intersectObjects(targets.map(part=>part.root))[0];
  const socket=ray.intersectObjects(targets.filter(part=>part!==t).map(part=>part.root))[0];
  check(first.object.parent===t.root && socket.object.parent.name.endsWith('bumper') &&
    socket.distance-first.distance>.007 && socket.distance-first.distance<.04,
    t.name+' cover stands clear of its recessed backing');
}
summary('glazing_test');
