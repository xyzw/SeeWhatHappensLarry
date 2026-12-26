import * as T from 'three';

// Reuse the same dimpled shell for the held ball and the live projectiles.
export function ballMaterial() {
  const c=document.createElement('canvas');
  c.width=1024; c.height=512;
  const ctx=c.getContext('2d');
  ctx.fillStyle='#f6521d';
  ctx.fillRect(0,0,1024,512);
  ctx.fillStyle='#9d270b38';
  for(let i=0;i<128;i++) for(let j=0;j<256;j++) {
    ctx.fillRect(j*4+(i%2)*2,i*4,1.6,1.6);
  }
  ctx.fillStyle='#fff1db';
  ctx.fillRect(0,177,1024,9);
  ctx.fillRect(0,333,1024,3);
  ctx.fillStyle='#922607';
  ctx.fillRect(0,166,1024,3);
  ctx.fillRect(0,342,1024,3);
  ctx.fillStyle='#341914';
  ctx.translate(215,212);
  ctx.scale(2.7,2.7);
  ctx.fill(new Path2D('M2 2h29l-6.7 7H13.4L7 15.7zM2 6.4l4.1 11L2 30zM8.2 17.1l5.4-5.5h9.1l-6.1 6.6h-5L4 31z'));
  const map=new T.CanvasTexture(c);
  map.colorSpace=T.SRGBColorSpace;
  map.anisotropy=4;
  return new T.MeshStandardMaterial({map,roughness:.39,metalness:.14});
}

// A separate foreground pass keeps the hand in view near walls. Curved
// finger pads wrap the ball, with the thumb on the near side of the grip.
export class Grip {
  constructor(environment,material) {
    this.scene=new T.Scene();
    this.scene.environment=environment;
    this.scene.environmentIntensity=.46;
    this.camera=new T.OrthographicCamera(-1,1,1,-1,.01,10);
    this.camera.position.z=5;
    const key=new T.DirectionalLight(0xfff4e0,1.95);
    key.position.set(-2,4,2);
    const rim=new T.DirectionalLight(0xe2ecff,2.15);
    rim.position.set(2,2,-3);
    this.scene.add(key,rim,new T.HemisphereLight(0xfff7f0,0xf7cbb0,.32));
    this.pose=new T.Group();
    this.scene.add(this.pose);
    this.ball=new T.Mesh(new T.SphereGeometry(1,64,42),material);
    this.ball.rotation.set(.13,-.04,-.28);
    this.pose.add(this.ball);
    this.glove=new T.Group();
    this.pose.add(this.glove);
    const fabric=new T.MeshStandardMaterial({color:0x272a2f,roughness:.87});
    const rubber=new T.MeshStandardMaterial({color:0x15171b,roughness:.62});
    const seam=new T.MeshStandardMaterial({color:0x55585d,roughness:.81});
    const orange=new T.MeshStandardMaterial({color:0xe45825,roughness:.65});
    const pad=(p,scale,rot,mat)=>{
      const mesh=new T.Mesh(new T.SphereGeometry(1,24,16),mat);
      mesh.position.set(...p); mesh.scale.set(...scale);
      mesh.rotation.set(...rot);
      this.glove.add(mesh);
    };
    const cord=(points,r,mat)=>{
      const curve=new T.CatmullRomCurve3(points.map(p=>new T.Vector3(...p)));
      this.glove.add(new T.Mesh(new T.TubeGeometry(curve,18,r,10,false),mat));
    };
    pad([.83,-1.96,.8],[.77,1.42,.63],[-.42,0,.5],fabric);
    pad([.54,-1.46,.49],[.79,.33,.66],[-.38,0,.47],rubber);
    pad([.59,-1.55,.54],[.8,.21,.66],[-.38,0,.47],orange);
    pad([.2,-1.05,.15],[.94,.61,.78],[-.45,0,.32],fabric);
    for(let i=0;i<4;i++) {
      const a=.34+i*.25,b=-.75+i*.31, h=-.12+.19*Math.sin(i*1.05)-.04*i;
      cord([[.17+i*.11,-1.09,b+.16],[a,-.68,b-.04],[a+.09,h-.26,b],[a+.02,h,b+.04]],.199,fabric);
      pad([a+.025,h,b+.04],[.201,.245,.196],[0,0,.31],rubber);
      cord([[a+.14,h-.2,b-.13],[a+.21,h-.19,b],[a+.14,h-.23,b+.15]],.014,seam);
    }
    pad([-.21,-.95,.57],[.42,.78,.41],[.12,.12,.71],fabric);
    pad([-.57,-.62,.69],[.282,.495,.277],[.15,0,.36],rubber);
    cord([[-.71,-.47,.92],[-.57,-.73,.966],[-.35,-.92,.95],[-.02,-1.26,.97]],.018,seam);
    cord([[-.765,-.72,.76],[-.615,-.84,.91],[-.42,-.892,.945],[-.29,-.85,.902]],.021,fabric);
    this.phase=0;
  }

  draw(renderer,aspect,dt,speed,elapsed) {
    this.camera.left=-aspect;
    this.camera.right=aspect;
    this.camera.updateProjectionMatrix();
    const amount=Math.min(1,speed/2.3);
    this.phase+=dt*speed*4.7;
    const release=Math.max(0,1-elapsed/.21);
    const recover=Math.min(1,Math.max(0,(elapsed-.19)/.23));
    const lift=1-recover*recover*(3-2*recover);
    const scale=.204*Math.min(1,aspect);
    this.pose.scale.setScalar(scale);
    this.pose.position.set(aspect*.69-.22*release+amount*.018*Math.sin(this.phase),
      -.646-.73*lift+.85*release+amount*.014*Math.cos(2*this.phase),0);
    this.pose.rotation.z=-.12+.53*release;
    this.ball.visible=elapsed>.2;
    renderer.autoClear=false;
    renderer.clearDepth();
    renderer.render(this.scene,this.camera);
    renderer.autoClear=true;
  }
}
