import * as T from 'three';
import { BAR_SCALE, STOCK, Swing } from './swing.js';

function steel(color,metalness=.65,roughness=.36) {
  return new T.MeshStandardMaterial({color,metalness,roughness});
}

// Loft octagonal stock along the bend. The two tapered, flattened tips
// separate to form a real nail slot, visible as the hook swings past.
function hook(parent,metal,edge) {
  function loft(secs,mat) {
    const pos=[],idx=[];
    secs.forEach(([x,y,a,w,h,z=0],i)=>{
      for(let j=0;j<8;j++) {
        const t=Math.PI*(j+.5)/4, v=.0155*w*Math.cos(t);
        pos.push(x+Math.cos(a)*v,y+Math.sin(a)*v,z+.0155*h*Math.sin(t));
        if(i) {
          const k=i*8+j,l=i*8+(j+1)%8;
          idx.push(k-8,k,l,l,l-8,k-8);
        }
      }
    });
    const base=(secs.length-1)*8;
    for(let i=1;i<7;i++) idx.push(base,base+i+1,base+i);
    const g=new T.BufferGeometry();
    g.setAttribute('position',new T.Float32BufferAttribute(pos,3));
    g.setIndex(idx);g.computeVertexNormals();
    const m=new T.Mesh(g,mat);
    parent.add(m);
  }
  loft(STOCK,metal);
  for(const sign of [-1,1]) loft([[-.096,.444,2.52,.51,.715,.010*sign],
    [-.105,.428,2.63,.35,.63,.012*sign],[-.113,.411,2.77,.14,.53,.014*sign]],edge);
}

export class Crowbar {
  constructor(environment) {
    const scene=this.scene=new T.Scene();
    this.cam=new T.PerspectiveCamera(63,1,.038,120);
    this.swing=new Swing();
    this.pivot=new T.Group();
    this.pivot.scale.setScalar(BAR_SCALE);
    scene.add(this.pivot);
    scene.environment=environment;
    scene.environmentIntensity=.62;
    const warm=new T.DirectionalLight(0xffaf7c,3.6);
    warm.position.set(-2,1,-1);
    const fill=new T.DirectionalLight(0xb3ceff,1.45);
    fill.position.set(2,2,1);
    scene.add(warm,fill,new T.HemisphereLight(0xffe6c0,0x503b60,.87));
    const red=steel(0xc7391c,.45), chrome=steel(0xafb8bd,.83,.27), iron=steel(0x374450,.8,.32);
    const leather=steel(0x241d24,.05,.72), glove=steel(0x47383b,.04,.8), tape=steel(0x181921,.07,.88);
    const seam=steel(0x9a7154,.08,.87);
    const ring=(at,h,r,mat)=>{
      const m=new T.Mesh(new T.CylinderGeometry(r,r,h,8),mat);
      m.position.y=at;
      this.pivot.add(m);
      return m;
    };
    hook(this.pivot,iron,chrome);
    ring(.208,.283,.0165,red);
    ring(.338,.01,.0166,chrome);
    ring(.321,.009,.0167,tape);
    ring(.307,.01,.0167,tape);
    ring(-.047,.274,.019,tape);
    for(let i=0;i<23;i++) ring(-.166+i*.011,.002,.0195,iron).rotation.z=.12;
    ring(.09,.013,.02,iron);
    ring(-.184,.02,.0195,chrome);
    ring(-.239,.09,.016,iron);
    // A padded work glove curled around the taped grip.
    function pad(p,s,rot,mat) {
      const o=new T.Mesh(new T.SphereGeometry(1,20,14),mat);
      o.position.set(...p);
      o.rotation.set(...rot);
      o.scale.set(...s);
      return o;
    }
    const grip=new T.Group();
    this.pivot.add(grip);
    grip.add(pad([.081,-.143,.099],[.066,.134,.068],[-.49,0,.52],tape));
    grip.add(pad([.027,-.065,.054],[.075,.036,.066],[-.52,0,.5],tape));
    grip.add(pad([.027,-.055,.052],[.073,.011,.064],[-.52,0,.5],seam));
    grip.add(pad([.027,-.009,.016],[.064,.072,.053],[-.26,0,.28],leather));
    for(let i=0;i<4;i++) {
      const x=-.019+.002*i,y=.048-i*.027;
      grip.add(pad([x,y,-.006],[.021,.016,.041],[0,-.3,.08],glove));
      grip.add(pad([x+.011,y,.024],[.033,.015,.016],[0,-.2,.09],leather));
      grip.add(pad([x-.01,y,.013],[.012,.014,.015],[0,0,0],leather));
    }
    grip.add(pad([.018,.029,.047],[.023,.052,.022],[-.06,.3,.61],glove));
    grip.add(pad([-.005,.062,.033],[.023,.022,.018],[.3,.4,.75],leather));
    // The extended hand can leave the bottom of the view during a swing.
    this.sleeve=new T.Mesh(new T.CylinderGeometry(.088,.126,1,16),steel(0x272336,.05,.88));
    this.cuff=new T.Mesh(new T.CylinderGeometry(.091,.096,.052,16),glove);
    scene.add(this.sleeve,this.cuff);
    this.step=0;
  }
  draw(renderer,aspect,motion,time,dt) {
    this.cam.aspect=aspect;
    this.cam.updateProjectionMatrix();
    const walking=Math.min(1,motion/2.3);
    this.step+=dt*motion*4.4;
    const {p,q}=this.swing.pose(time,aspect,walking,this.step);
    this.pivot.position.copy(p);
    this.pivot.quaternion.copy(q);
    const wrist=new T.Vector3(.081,-.143,.099).multiplyScalar(BAR_SCALE).applyQuaternion(q).add(p);
    const elbow=new T.Vector3(.42,-.54,-.1);
    const axis=wrist.clone().sub(elbow);
    this.sleeve.position.lerpVectors(wrist,elbow,.5);
    this.sleeve.scale.y=axis.length();
    this.sleeve.quaternion.setFromUnitVectors(new T.Vector3(0,1,0),axis.normalize());
    this.cuff.position.copy(wrist).addScaledVector(axis,-.017);
    this.cuff.quaternion.copy(this.sleeve.quaternion);
    renderer.autoClear=false;
    renderer.clearDepth();
    renderer.render(this.scene,this.cam);
    renderer.autoClear=true;
  }
}
