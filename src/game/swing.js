import { Vector3, Euler, Quaternion, MathUtils } from '../../vendor/three/three.module.js';

// The same metre-scale centreline drives the visible steel and its rounded
// cylinders. One short segment spans the two very close tips of the claw.
export const BAR_SCALE=1.25;
export const STOCK=[
  [0,.055,0,1,1],[0,.372,0,1,1],[0,.407,0,1.03,1.08],
  [-.004,.434,.23,1.06,1.12],[-.014,.451,.59,1.05,1.15],
  [-.031,.464,1.07,.97,1.21],[-.052,.469,1.53,.9,1.24],
  [-.072,.466,1.94,.76,1.28],[-.086,.455,2.38,.66,1.34],
  [-.097,.443,2.52,.48,1.41],
];
const claw=[-.113,.411];
const spine=[STOCK[0],STOCK[2],STOCK[4],STOCK[6],STOCK[8],STOCK[9],claw]
  .map(([x,y])=>new Vector3(x,y,0).multiplyScalar(BAR_SCALE));
export const RADII=[.0165,.017,.019,.019,.016,.013].map(r=>r*BAR_SCALE);
export const REACH=1.6, WINDUP=.09, CONTACT=.29, FOLLOW=.33, CYCLE=.56;
// Allow 2 mm for the curved claw to meet a flat face at the reach limit.
const limits=spine.map((_,i)=>(REACH+.002-Math.max(RADII[i-1]??0,RADII[i]??0))**2);
const clamp=t=>MathUtils.clamp(t,0,1);
const smooth=t=>t*t*(3-2*t);
const angle=(x,y,z)=>new Quaternion().setFromEuler(new Euler(x,y,z,'ZXY'));
const cocked=angle(.07,.26,-.32);
const raised=new Vector3(.36,-.17,-.365);

// Camera-local grip and wrist. The sight sets the intended extension of
// the arm. Only the swept steel determines which surface receives a hit.
export class Swing {
  constructor() {
    this.begin(REACH);
  }
  begin(distance,depression=0) {
    const reach=MathUtils.clamp(distance,.42,REACH);
    const pitch=.32+.88*clamp((reach-.42)/.90);
    this.turn=angle(-pitch,.09,.48);
    this.low=clamp((depression-.35)/.55);
    this.grip=new Vector3(.006,.009,-reach+.019)
      .sub(spine[4].clone().applyQuaternion(this.turn));
    this.stopped=null;
    // Split the sweep where extension stops. A chord crossing that instant
    // would average the fast approach and slow turn at the reach limit.
    this.extension=FOLLOW;
    if(this.pose(FOLLOW).limited) {
      let lo=WINDUP,hi=FOLLOW;
      for(let i=0;i<14;i++) {
        const mid=(lo+hi)/2;
        if(this.pose(mid).limited) hi=mid;
        else lo=mid;
      }
      this.extension=lo;
    }
  }
  stop(strike,elapsed,start,end) {
    // Re-express the contact pose in the current camera frame. The player
    // may have stepped or turned between first touch and the next draw.
    const {time,hit:{tool}}=strike;
    const f=(time-start.time)/(elapsed-start.time);
    const inverse=end.quaternion.clone().invert();
    const offset=start.position.clone().lerp(end.position,f).sub(end.position).applyQuaternion(inverse);
    const rotation=start.quaternion.clone().slerp(end.quaternion,f).premultiply(inverse);
    const normal=tool.normal.clone().applyQuaternion(inverse);
    this.stopped={time,elapsed,offset,rotation,normal,speed:tool.speed};
  }
  pose(time,aspect=1,walk=0,phase=0) {
    const p=new Vector3(.23*Math.min(1.9,aspect)+.014*walk*Math.sin(phase),
      -.332+.014*walk*Math.sin(2*phase),-.735);
    const q=angle(-.24,.34,-.157+.023*walk*Math.sin(phase));
    if(time>=CYCLE) return {p,q};
    if(time<WINDUP) {
      const f=smooth(clamp(time/WINDUP));
      return {p:p.lerp(raised,f),q:q.slerp(cocked,f)};
    }
    const end=this.stopped?.elapsed ?? FOLLOW;
    const t=this.stopped?.time ?? Math.min(time,FOLLOW);
    const u=(t-WINDUP)/(CONTACT-WINDUP);
    // Accelerate into contact. Without an obstruction the wrist continues
    // past the aim point and decelerates through the follow-through.
    const f=u<=1 ? u*u*(1.65-.65*u) : 1+1.35*(u-1)*(1-2.5*(u-1));
    const grip=raised.clone().lerp(this.grip,f);
    // Tuck the elbow for low swings, keeping the arc clear of the fender.
    grip.y+=(.18-1.05*this.low)*f*(1-f);
    grip.z+=.37*f*(1-f);
    const turn=cocked.clone().slerp(this.turn,f);
    // At full extension the wrist may keep turning, but the steel must
    // stay within reach even if the swing meets no resistance.
    const freeZ=grip.z;
    const tip=new Vector3();
    for(let i=0;i<spine.length;i++) {
      tip.copy(spine[i]).applyQuaternion(turn);
      const depth=Math.sqrt(limits[i]-(grip.x+tip.x)**2-(grip.y+tip.y)**2);
      grip.z=Math.max(grip.z,-depth-tip.z);
    }
    const limited=grip.z>freeZ;
    if(this.stopped) {
      grip.applyQuaternion(this.stopped.rotation).add(this.stopped.offset);
      turn.premultiply(this.stopped.rotation);
    }
    if(time>end) {
      const back=clamp((time-end)/(CYCLE-end));
      if(this.stopped) {
        const recoil=this.stopped.speed*Math.sin(Math.PI*Math.min(1,back*2.2));
        grip.addScaledVector(this.stopped.normal,.01*recoil);
        turn.slerp(cocked,.014*recoil);
      }
      grip.lerp(p,smooth(back));
      turn.slerp(q,smooth(back));
    }
    return {p:grip,q:turn,limited};
  }
  sample(time,eye,orientation) {
    const {p,q}=this.pose(time);
    const points=spine.map(v=>v.clone().applyQuaternion(q).add(p).applyQuaternion(orientation).add(eye));
    return {time,points};
  }
}
