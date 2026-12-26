import * as T from 'three';
import { launchState } from '../sim/lane.js';

// Contact footprint in the floor's XZ plane, in metres.
const feet = {
  vase: [.076,.076], pot: [.112,.112], bowl: [.078,.078], sculpture: [.043,.034],
};

// The floor is an analytic grid, filtered in screen space, with a broad
// pool of light, contact occlusion and a fading horizon.
function makeFloor(footprint, shape, drop) {
  const material = new T.ShaderMaterial({
    defines: drop ? { DROP_TEST: 1 } : {},
    uniforms: {
      grid: { value: true }, ball: {value: new T.Vector3(0,5,0)}, radius: {value:.04},
      footRadii: { value: footprint ? new T.Vector2(...footprint) : new T.Vector2() },
      footCenter: { value: shape==='sculpture' ? new T.Vector2(-.044,.006) : new T.Vector2() },
      contact: { value: new T.Vector4(0,0,1,1) }, contactShade: { value: 0 },
    },
    vertexShader: `
      varying vec3 world;
      void main() {
        world = (modelMatrix*vec4(position,1.)).xyz;
        gl_Position = projectionMatrix*viewMatrix*vec4(world,1.);
      }
    `,
    fragmentShader: `
      varying vec3 world;
      uniform bool grid;
      uniform vec3 ball;
      uniform float radius;
      uniform vec2 footRadii, footCenter;
      uniform vec4 contact;
      uniform float contactShade;
      float lines(vec2 p, float weight){
        vec2 delta = max(fwidth(p),vec2(.0001));
        vec2 d = abs(fract(p-.5)-.5) / delta;
        return (1.-smoothstep(0.,weight,min(d.x,d.y))) * (1.-smoothstep(.16,.65,max(delta.x,delta.y)));
      }
      void main(){
        vec2 p=world.xz;
        float r = length(p-vec2(0.,.18));
        float focus = exp(-1.18*r*r);
        vec3 base = vec3(.073,.078,.089) + vec3(.105,.119,.142)*focus;
        float mask = exp(-.38*r*r);
        if (grid) {
          float a = .072*lines(p*10.,1.03) + .045*lines(p*2.,1.45);
          base += a * mask;
        }
        #ifdef DROP_TEST
        // Keep the landing circle thin even when seen at a grazing angle.
        float ring = abs(length(p)-.34);
        float pixel = clamp(fwidth(length(p)),.0005,.025);
        vec2 dp = max(fwidth(p),vec2(.0005));
        if (ring < .02+pixel) {
          float line = 1.-smoothstep(.15,1.15,ring/pixel);
          float phase = atan(p.y,p.x)*6.36619772; // 40 dashes per turn
          float dash = 1.-smoothstep(.21,.33,abs(fract(phase+.5)-.5));
          float axis = min(abs(p.x)/dp.x,abs(p.y)/dp.y);
          float tick = (1.-smoothstep(.25,1.25,axis))*(1.-smoothstep(.016,.016+pixel,ring));
          base += vec3(.18,.19,.21)*max(line*dash,1.45*tick);
        }
        vec2 delta = (p-contact.xy)/contact.zw;
        base *= 1.-contactShade*exp(-dot(delta,delta));
        #else
        if (footRadii.x > 0.) {
          float gap = max(length((p-footCenter)/footRadii)-1.,0.)*footRadii.y;
          base *= 1.-.32*exp(-gap*gap*900.)-.42*exp(-gap*gap*24000.);
        } else {
          vec2 d = max(vec2(0.),abs(p)-vec2(.267,.031));
          float foot = length(d);
          base *= 1.-.56*exp(-foot*foot*1600.)-.35*exp(-foot*foot*25000.);
        }
        float h = max(ball.y-radius,0.);
        vec2 bp = (p-ball.xz-vec2(.3,-.35)*h) / (radius+.21*h);
        base *= 1.-.8*exp(-dot(bp,bp)*.68)/(1.+h*9.);
        #endif
        float noise = fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))));
        gl_FragColor = vec4(base+(noise-.5)*.011,1.);
      }
    `,
  });
  const plane = new T.Mesh(new T.PlaneGeometry(400,400),material);
  plane.rotation.x = -Math.PI/2;
  plane.position.y = footprint || drop ? 0 : -.001;
  return plane;
}

// Sample a bounded number of nodes. Weight the lowest ones most heavily, so
// the contact patch follows a tilted lip or corner as it approaches the floor.
function dropShadow(floor) {
  const {contact,contactShade} = floor.material.uniforms;
  let splitTime, splitShade;
  return ({pos,stats,time=stats.time}) => {
    if (stats.splits) {
      if (splitTime === undefined) {
        splitTime = time;
        splitShade = contactShade.value;
      }
      contactShade.value = splitShade*Math.max(0,1-(time-splitTime)/.04);
      return;
    }
    const stride = 3*Math.max(1, Math.ceil(pos.length/(3*1024)));
    let h = Infinity;
    for (let i=1; i<pos.length; i+=stride) h = Math.min(h,pos[i]);
    h = Math.max(0,h);
    let weight=0, x=0, z=0, xx=0, zz=0;
    for (let i=0; i<pos.length; i+=stride) {
      const dx=pos[i], dz=pos[i+2], dy=(pos[i+1]-h)/(.045+.35*h);
      const w=1/((1+dy*dy)*(1+dy*dy));
      weight+=w;
      x+=w*dx; z+=w*dz;
      xx+=w*dx*dx; zz+=w*dz*dz;
    }
    x/=weight; z/=weight;
    const blur=.025+.22*h;
    contact.value.set(x,z,
      blur+1.65*Math.sqrt(Math.max(0,xx/weight-x*x)),
      blur+1.65*Math.sqrt(Math.max(0,zz/weight-z*z)));
    contactShade.value=.47/(1+5*h);
  };
}

function rail(w,h,d,r,mat) {
  const shape = new T.Shape();
  const x = w/2-r, y = h/2-r;
  shape.moveTo(-x,-y); shape.lineTo(x,-y); shape.lineTo(x,y); shape.lineTo(-x,y); shape.closePath();
  const geom = new T.ExtrudeGeometry(shape,{ depth: d-2*r, bevelThickness:r, bevelSize:r, bevelSegments:3 });
  geom.translate(0,0,-d/2+r);
  return new T.Mesh(geom,mat);
}

function fixture(thickness) {
  const assembly = new T.Group();
  const brushed = new T.MeshStandardMaterial({ color:0x707781, metalness:.85, roughness:.36 });
  const steel = new T.MeshStandardMaterial({ color:0x444853,metalness:.88,roughness:.38 });
  const rubber = new T.MeshStandardMaterial({ color:0x101116, roughness:.9 });
  const recess = new T.MeshStandardMaterial({ color:0x08090b, roughness:.7 });
  const shiny = new T.MeshStandardMaterial({ color:0xa4abb3, metalness:.93, roughness:.32 });
  function part(thing,x,y,z) {
    thing.position.set(x,y,z);
    assembly.add(thing);
    return thing;
  }
  part(rail(.558,.009,.096,.0017,steel),0,.004,0);
  part(rail(.547,.005,.085,.0009,rubber),0,.010,0);
  const front = thickness*.5;
  const bolt = new T.CylinderGeometry(.0055,.0055,.002,24);
  const ring = new T.CylinderGeometry(.007,.007,.001,28);
  const hex = new T.CylinderGeometry(.003,.003,.0006,6);
  for (const side of [1,-1]) {
    part(rail(.525,.024,.003,.0005,rubber),0,.022,side*(front+.0015));
    part(rail(.539,.025,.024,.0015,brushed),0,.022,side*(front+.014));
    part(rail(.528,.002,.0006,.0002,steel),0,.013,side*(front+.026));
    for (const x of [-.244,-.122,0,.122,.244]) {
      const z = front+.026;
      for (const [geometry, material, depth] of [[ring,steel,0],[bolt,shiny,.0009],[hex,recess,.002]]) {
        const screw = part(new T.Mesh(geometry,material),x,.022,side*(z+depth));
        screw.rotation.x = Math.PI/2;
      }
    }
  }
  return assembly;
}

export function studio(environment, thickness, glass, wall = {}, drop) {
  const footprint = feet[wall.shape];
  const scene = new T.Scene();
  scene.background = new T.Color(0x131417);
  scene.environment = environment;
  // Less ambient fill gives curved surfaces a readable light-to-shadow gradient.
  scene.environmentIntensity = footprint ? .36 : .86;
  const sun = new T.DirectionalLight(0xfff6ea,footprint ? 1.28 : 2);
  if (footprint) sun.position.set(-1.1,2.5,2.1);
  else sun.position.set(-1.8,3,1.6);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024,1024);
  // Raise the light and extend its frustum upwards for the released object.
  if (drop) sun.position.multiplyScalar(2);
  const top = drop ? Math.max(1.1,.7*drop.height+.75) : 1.1;
  Object.assign(sun.shadow.camera,{ left:-1.1,right:1.1,top,bottom:-1.1,near:.1,far:drop ? 12 : 7 });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias = -.0005;
  sun.shadow.radius=3;
  const rim = new T.DirectionalLight(0xe1eeff,footprint ? .88 : 2.4);
  rim.position.set(1.3,1.6,-1);
  const floor = makeFloor(footprint, wall.shape, drop);
  const span = drop ? 8 : 5;
  const shadows = new T.Mesh(new T.PlaneGeometry(span,span),new T.ShadowMaterial({
    opacity:glass ? .16 : footprint ? .52 : .43, depthWrite:false,
  }));
  shadows.rotation.x = -Math.PI/2;
  if (footprint || drop) shadows.position.y = .0002; // Avoid coplanar depth artifacts.
  shadows.receiveShadow = true;
  shadows.renderOrder = -1;
  scene.add(sun,rim,floor,shadows);
  if (!footprint && !drop) scene.add(fixture(thickness));
  return {scene,floor,updateDrop:drop ? dropShadow(floor) : undefined};
}

// Ballistic preview uses the same launch calculation as LaneSim.shoot.
export function previewPath(shot, thickness) {
  const {pos:[x,y,z],vel,flightTime}=launchState(shot, thickness);
  const points=[];
  for(let i=0; i<=40; i++){
    const t=flightTime*i/40;
    points.push(new T.Vector3(x,y+vel[1]*t-4.905*t*t,z+vel[2]*t));
  }
  points.push(new T.Vector3(x,y,shot.aim[2] ?? thickness/2));
  return points;
}

function reticle() {
  const map = document.createElement('canvas');
  map.width=map.height=256;
  const ctx=map.getContext('2d');
  ctx.translate(128,128);
  ctx.beginPath();
  ctx.arc(0,0,72,0,2*Math.PI);
  for(let i=0; i<4; i++) {
    ctx.rotate(Math.PI/2);
    ctx.moveTo(46,0); ctx.lineTo(113,0);
  }
  ctx.shadowColor='#081013aa';
  ctx.shadowBlur=8;
  ctx.strokeStyle='#fff';
  ctx.lineWidth=7;
  ctx.stroke();
  ctx.beginPath(); ctx.arc(0,0,14,0,2*Math.PI);
  ctx.fillStyle='#ff622e'; ctx.fill();
  const texture=new T.CanvasTexture(map);
  texture.colorSpace=T.SRGBColorSpace;
  const sprite=new T.Sprite(new T.SpriteMaterial({map:texture,depthTest:false,depthWrite:false}));
  sprite.renderOrder=10;
  sprite.scale.setScalar(.068);
  return sprite;
}

export class Projectiles {
  constructor(scene, floor) {
    this.scene=scene;
    this.floor=floor.material.uniforms;
    this.material=new T.MeshPhysicalMaterial({
      color:0xff4c08, metalness:.32, roughness:.3, clearcoat:.5, clearcoatRoughness:.17,
      envMapIntensity:.46,
    });
    this.sphere=new T.SphereGeometry(1,56,36);
    this.balls=[];
    this.ghost=new T.Mesh(this.sphere,this.material);
    this.target=reticle();
    this.path=new T.Line(new T.BufferGeometry(),new T.LineDashedMaterial({
      color:0xff8350, dashSize:.015, gapSize:.010, transparent:true, opacity:.92,
    }));
    this.path.renderOrder=5;
    scene.add(this.path,this.target,this.ghost);
  }

  aim(shot, thickness, initial) {
    const points=previewPath(shot,thickness);
    this.path.geometry.dispose();
    this.path.geometry=new T.BufferGeometry().setFromPoints(points);
    this.path.computeLineDistances();
    this.ghost.position.copy(points[0]);
    this.ghost.scale.setScalar(shot.radius);
    this.target.position.copy(points.at(-1));
    this.floor.radius.value=shot.radius;
    this.initial=initial;
    this.preview(true);
  }

  preview(show) {
    this.target.visible=this.path.visible=show;
    this.ghost.visible=this.initial && show;
    if (this.ghost.visible) this.floor.ball.value.copy(this.ghost.position);
  }

  update(balls) {
    while(this.balls.length*8<balls.length) {
      const ball=new T.Mesh(this.sphere,this.material);
      ball.castShadow=true;
      this.balls.push(ball);
      this.scene.add(ball);
    }
    for(let j=0; j<this.balls.length; j++) {
      const ball=this.balls[j], i=j*8;
      ball.visible=!!balls[i+7];
      if (!ball.visible) continue;
      ball.position.fromArray(balls,i);
      ball.scale.setScalar(balls[i+3]);
      this.floor.ball.value.copy(ball.position);
      this.floor.radius.value=balls[i+3];
    }
  }
}
