import * as T from 'three';

function steel(color,metalness=.65,roughness=.36) {
  return new T.MeshStandardMaterial({color,metalness,roughness});
}

// Loft octagonal stock along the bend. The two tapered, flattened tips
// separate to form a real nail slot, visible as the hook swings past.
function hook(parent,metal,edge) {
  const sections=[
    [0,.055,0,1,1],[0,.372,0,1,1],[0,.407,0,1.03,1.08],
    [-.004,.434,.23,1.06,1.12],[-.014,.451,.59,1.05,1.15],
    [-.031,.464,1.07,.97,1.21],[-.052,.469,1.53,.9,1.24],
    [-.072,.466,1.94,.76,1.28],[-.086,.455,2.38,.66,1.34],
    [-.097,.443,2.52,.48,1.41],
  ];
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
  loft(sections,metal);
  for(const sign of [-1,1]) loft([[-.096,.444,2.52,.51,.715,.010*sign],
    [-.105,.428,2.63,.35,.63,.012*sign],[-.113,.411,2.77,.14,.53,.014*sign]],edge);
}

export class Crowbar {
  constructor(environment) {
    const scene=this.scene=new T.Scene();
    this.cam=new T.PerspectiveCamera(54,1,.01,5);
    this.pivot=new T.Group();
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
    this.step=0;
  }
  draw(renderer,aspect,motion,time,dt) {
    this.cam.aspect=aspect;
    this.cam.updateProjectionMatrix();
    const size=Math.min(1,aspect*1.28);
    const walking=Math.min(1,motion/2.3);
    this.step+=dt*motion*4.4;
    // The claw meets the centre of the sight at the contact tick (160 ms).
    const u=Math.min(time/.16,1), f=1-Math.min(1,Math.max(0,(time-.16)/.31));
    const strike=(u*u*(3-2*u))*(f*f*(3-2*f));
    const pull=Math.sin(u*Math.PI)*Math.max(0,1-u*1.3);
    const x=.189*aspect;
    this.pivot.position.set(x*(1-.67*strike)+.012*walking*Math.sin(this.step)+.075*pull,
      -.266+.011*walking*Math.sin(2*this.step)+.093*pull+.071*strike,-.69-.105*strike);
    this.pivot.scale.setScalar(size);
    this.pivot.rotation.set(-.24- .82*strike+.82*pull, .34-.44*strike,
      -.157+.18*strike-.38*pull+.023*walking*Math.sin(this.step),'ZXY');
    renderer.autoClear=false;
    renderer.clearDepth();
    renderer.render(this.scene,this.cam);
    renderer.autoClear=true;
  }
}
