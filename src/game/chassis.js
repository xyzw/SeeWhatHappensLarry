import { World } from '../sim/world.js';
import { getMaterial } from '../sim/materials.js';
import { frameMesh } from './frameMesh.js';
import { DEFAULT_DETAIL } from './detail.js';

// Homogenised sections stand in for the much thinner steel stampings,
// reinforcements and empty space between them. No gravity preload: X is
// the parked equilibrium, supported at the four suspension mounts.
const section={...getMaterial('steel'),density:245,young:8e6,damping:.38,
  gamma1:.005,gamma2:.09};
const ringDown=.047;
const clock=()=>globalThis.performance?.now() ?? Date.now();

// Each patch has a much shorter stable timestep than the chassis. Its
// supports carry exactly the momentum lost by the tool + mobile sheet
// (no gravity or other contacts in the patch). Sample the resultant, as
// opposing tangential reactions largely cancel within the unsupported span.
function momentum(w,p) {
  const ball=w.balls[0];
  for(let k=0;k<3;k++) p[k]=ball.mass*ball.vel[k];
  for(let n=0;n<w.nNodes;n++) {
    const m=w.mass[n],j=3*n;
    p[0]+=m*w.v[j];p[1]+=m*w.v[j+1];p[2]+=m*w.v[j+2];
  }
}

class Support {
  constructor(frame,patch,point,basis) {
    this.patch=patch;
    this.basis=basis.elements;
    this.start=frame.time;
    this.pending=[];
    this.previous=new Float64Array(3);
    this.current=new Float64Array(3);
    momentum(patch,this.previous);
    // A compact, mass-weighted footprint covers the rim of the detail
    // solve. Measure it on the already deformed structure, including when
    // a hit lands on protruding trim. Fixed mounts absorb their share.
    const d2=new Float64Array(frame.nNodes);
    let nearest=Infinity;
    for(let i=0;i<d2.length;i++) {
      const j=3*i;
      d2[i]=(frame.x[j]-point.x)**2+(frame.x[j+1]-point.y)**2+(frame.x[j+2]-point.z)**2;
      nearest=Math.min(nearest,d2[i]);
    }
    this.nodes=[];
    let mass=0;
    for(let i=0;i<d2.length;i++) {
      const weight=1-(d2[i]-nearest)/(.41*.41);
      if(weight<=0) continue;
      mass+=frame.mass[i]*weight;
      if(frame.invMass[i]) this.nodes.push({j:3*i,weight});
    }
    for(const node of this.nodes) node.weight/=mass;
  }

  sample(last) {
    const {patch,previous:p,current:q,basis:b}=this;
    momentum(patch,q);
    const x=p[0]-q[0],y=p[1]-q[1],z=p[2]-q[2];
    p.set(q);
    this.pending.push({time:this.start+patch.time,last,
      x:b[0]*x+b[3]*y+b[6]*z,y:b[1]*x+b[4]*y+b[7]*z,z:b[2]*x+b[5]*y+b[8]*z});
  }

  transfer(v) {
    const {x,y,z,last}=this.pending.shift();
    for(const {j,weight} of this.nodes) {
      v[j]+=weight*x;v[j+1]+=weight*y;v[j+2]+=weight*z;
    }
    return last;
  }
}

export class Chassis {
  constructor(detail=DEFAULT_DETAIL) {
    this.detail=detail;
    const {mesh,clamp}=frameMesh(detail);
    const w=this.world=new World({gravity:0,groundY:-1,fractureEnabled:false});
    w.addBody({mesh,clamp,material:section,name:'Chassis'});
    w.finalize();
    this.supports=new Set();
    this.stress=new Float32Array(w.nNodes);
    this.plastic=new Float32Array(w.nNodes);
    this.stats={tets:w.nTets,peakStress:0,peakPlastic:0,steps:0};
    this.goal=this.stop=0;
  }

  connect(patch,point,basis) {
    const support=new Support(this.world,patch,point,basis);
    this.supports.add(support);
    return support;
  }

  fields() {
    const {world:w,stress,plastic,stats}=this;
    // Retain the maximum at each incident node, like the fine steel model.
    for(let t=0;t<w.nTets;t++) {
      const s=Math.sqrt(w.sNorm2[t]),p=w.plasticStrain(t);
      stats.peakStress=Math.max(stats.peakStress,s);
      stats.peakPlastic=Math.max(stats.peakPlastic,p);
      for(let j=t*4;j<t*4+4;j++) {
        const i=w.tet[j];
        stress[i]=Math.max(stress[i],s);
        plastic[i]=Math.max(plastic[i],p);
      }
    }
    stats.steps=w.stepCount;
  }

  // Merge concurrent panels by sample time. Wait for a slow patch rather
  // than advancing the car once per dent, or collapsing a frame of forces
  // into one impulse. Leave the deformed nodes and plastic history in place.
  step(budget,dt) {
    if(dt<=0 || budget<=0) return true;
    const end=clock()+budget,w=this.world;
    if(!this.supports.size) this.goal=Math.min(this.stop,this.goal+dt*.25);
    do {
      if(this.supports.size) {
        let next;
        for(const support of this.supports) {
          if(!support.pending.length) return true;
          if(!next || support.pending[0].time<next.pending[0].time) next=support;
        }
        this.goal=next.pending[0].time;
        if(w.time>=this.goal) {
          if(next.transfer(w.v)) this.supports.delete(next);
          if(!this.supports.size) {
            this.goal=w.time;
            this.stop=w.time+ringDown;
          }
          continue;
        }
      }
      if(w.time>=this.goal) break;
      w.step();
      // Suspension and joints dissipate low-frequency motion that the
      // strain-rate damping inside each element barely affects.
      const decay=Math.exp(-105*w.dtLast);
      for(let i=0;i<3*w.nNodes;i++) w.v[i]*=decay;
      if(w.stepCount%4===0 || (!this.supports.size && w.time>=this.stop)) this.fields();
    } while(clock()<end);
    if(this.supports.size || w.time<this.stop) return true;
    w.v.fill(0);
    return false;
  }
}
