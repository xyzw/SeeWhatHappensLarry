import * as T from '../../vendor/three/three.module.js';

// Dimensions in centimetres. Batch the small parts by finish, then bake
// the conversion to metres so the pickup's transform stays available.
const black=0x18171a, rubber=0x29282a, graphite=0x42404a, silver=0xd9d7ce;
const chrome=0xf5f3ee, gold=0xfbb94c, brass=0xd99a4f, cream=0xffe4af, red=0xdd3820;
const finishes={
  paint:[.49,.1], enamel:[.24,.27], steel:[.28,.76], brushed:[.4,.56],
  glass:[.12,.52], gilt:[.22,.86], cloth:[.85,0],
};

function ink(w,h,draw,finish='paint',glow=0) {
  if(typeof document==='undefined') return finish;
  const canvas=document.createElement('canvas');
  canvas.width=w; canvas.height=h;
  const ctx=canvas.getContext('2d');
  if(!ctx) return finish;
  draw(ctx,w,h);
  const map=new T.CanvasTexture(canvas);
  map.colorSpace=T.SRGBColorSpace;
  map.anisotropy=4;
  return {map,finish,glow};
}

function lettering(ctx,text,x,y,height,color='#fff4dd') {
  ctx.font='bold '+height+'px monospace';
  ctx.textAlign='center';
  ctx.fillStyle=color;
  ctx.fillText(text,x,y);
}

function fill(ctx,color,x,y,w,h) {
  ctx.fillStyle=color;
  ctx.fillRect(x,y,w,h);
}

function grain(ctx,w,h,scale=1) {
  let seed=231;
  const rand=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
  for(let i=0;i<h*2;i++) {
    const y=rand()*h;
    ctx.lineWidth=(.4+1.6*rand())*scale;
    ctx.strokeStyle=rand()<.6?'#240a0018':'#ffb35e21';
    ctx.beginPath();
    for(let x=0;x<=w;x+=8) {
      const dy=scale*(Math.sin(x*.014+y*.06)*3+Math.sin(x*.028+y*.018)*2+rand());
      ctx.lineTo(x,y+dy);
    }
    ctx.stroke();
  }
}

function shape(points) {
  return new T.Shape(points.map(([x,y])=>new T.Vector2(x,y)));
}

function extrude(path,d,b=0) {
  return new T.ExtrudeGeometry(path,{
    depth:d-2*b, bevelEnabled:b>0, bevelSize:b, bevelThickness:b,
    bevelSegments:2,curveSegments:5,
  }).translate(0,0,b-d/2);
}

// A rounded face with a small edge bevel to catch the window light.
function cabinet(w,h,d,r) {
  if(!r) return new T.BoxGeometry(w,h,d);
  const b=Math.min(r*.48,d*.24), x=w/2-b, y=h/2-b;
  const p=new T.Shape();
  r=Math.min(r-b,x,y);
  p.moveTo(-x+r,-y);
  p.lineTo(x-r,-y); p.quadraticCurveTo(x,-y,x,-y+r);
  p.lineTo(x,y-r); p.quadraticCurveTo(x,y,x-r,y);
  p.lineTo(-x+r,y); p.quadraticCurveTo(-x,y,-x,y-r);
  p.lineTo(-x,-y+r); p.quadraticCurveTo(-x,-y,-x+r,-y);
  return extrude(p,d,b);
}

class Model {
  batches=new Map();

  add(g,x,y,z,color,finish='paint') {
    let data=this.batches.get(finish);
    if(!data) {
      data={p:[],n:[],uv:[],rgb:[],indices:[]};
      this.batches.set(finish,data);
    }
    const {position:p,normal:n,uv}=g.attributes, base=data.p.length/3;
    const rgb=new T.Color(color);
    for(let i=0;i<p.count;i++) {
      data.p.push(p.getX(i)+x,p.getY(i)+y,p.getZ(i)+z);
      data.n.push(n.getX(i),n.getY(i),n.getZ(i));
      if(finish.map) data.uv.push(uv.getX(i),uv.getY(i));
      data.rgb.push(rgb.r,rgb.g,rgb.b);
    }
    if(g.index) for(const i of g.index.array) data.indices.push(base+i);
    else for(let i=0;i<p.count;i++) data.indices.push(base+i);
    g.dispose();
  }

  box(x,y,z,w,h,d,color,finish='paint',r=0) {
    this.add(cabinet(w,h,d,r),x,y,z,color,finish);
  }

  panel(x,y,z,w,h,texture,fallback=black) {
    this.add(new T.PlaneGeometry(w,h),x,y,z,texture.map?0xffffff:fallback,texture);
  }

  disc(x,y,z,r,d,color,finish='paint',sides=24) {
    this.add(new T.CylinderGeometry(r,r,d,sides).rotateX(Math.PI/2),x,y,z,color,finish);
  }

  knob(x,y,z,r,d,color,finish='brushed',sides=16) {
    this.add(new T.CylinderGeometry(r,r,d,sides),x,y,z,color,finish);
  }

  ring(x,y,z,r,t,color,finish='steel') {
    this.add(new T.TorusGeometry(r,t,6,32),x,y,z,color,finish);
  }

  ball(x,y,z,r,color,finish='paint',depth=r) {
    this.add(new T.SphereGeometry(1,20,12).scale(r,r,depth),x,y,z,color,finish);
  }

  lathe(x,y,z,profile,color,finish='gilt',front=false) {
    const g=new T.LatheGeometry(profile.map(([r,y])=>new T.Vector2(r,y)),32);
    if(front) g.rotateX(Math.PI/2);
    this.add(g,x,y,z,color,finish);
  }

  bar(a,b,r,color,finish='paint',sides=8) {
    const p=new T.Vector3(...a),q=new T.Vector3(...b);
    const g=new T.CylinderGeometry(r,r,p.distanceTo(q),sides);
    g.applyQuaternion(new T.Quaternion().setFromUnitVectors(new T.Vector3(0,1,0),q.clone().sub(p).normalize()));
    p.lerp(q,.5);
    this.add(g,p.x,p.y,p.z,color,finish);
  }

  tube(points,r,color,finish='paint') {
    const path=new T.CatmullRomCurve3(points.map(p=>new T.Vector3(...p)));
    this.add(new T.TubeGeometry(path,3*points.length,r,8),0,0,0,color,finish);
  }

  build(name) {
    const out=new T.Group();
    out.name=name;
    const bounds=new T.Box3();
    for(const [surface,data] of this.batches) {
      const g=new T.BufferGeometry();
      for(const [attr,array,size] of [['position',data.p,3],['normal',data.n,3],['color',data.rgb,3],['uv',data.uv,2]]) {
        if(array.length) g.setAttribute(attr,new T.Float32BufferAttribute(array,size));
      }
      g.setIndex(data.indices);
      g.computeBoundingBox();
      bounds.union(g.boundingBox);
      const [roughness,metalness]=finishes[surface.finish||surface];
      // Fracture exposes the back faces. Use that shader from the first draw.
      const m=new T.MeshStandardMaterial({roughness,metalness,vertexColors:true,side:T.DoubleSide});
      if(surface.map) {
        m.map=surface.map;
        if(surface.glow) {
          m.emissive.setScalar(surface.glow);
          m.emissiveMap=m.map;
        }
        m.addEventListener('dispose',()=>surface.map.dispose());
      }
      const piece=new T.Mesh(g,m);
      piece.castShadow=piece.receiveShadow=true;
      out.add(piece);
    }
    const center=bounds.getCenter(new T.Vector3());
    for(const {geometry:g} of out.children) {
      g.translate(-center.x,-bounds.min.y,-center.z).scale(.01,.01,.01);
    }
    return out;
  }
}

function feet(m,x,z,h=1.6) {
  for(const i of [-x,x]) for(const j of [-z,z]) m.knob(i,h/2,j,1.85,h,black,'paint',10);
}

function stereo(m) {
  feet(m,32,6);
  m.box(0,20,-.8,78,37,17,graphite,'paint',1.7);
  m.box(0,20,7.5,77.7,36.6,2,silver,'brushed',1.35);
  m.box(0,15.8,8.45,75.7,26.9,.5,black,'paint',.9);
  for(const x of [-24.2,24.2]) {
    m.disc(x,15.8,8.85,12.8,1.3,graphite,'enamel',36);
    m.ring(x,15.8,9.52,12.4,.38,chrome);
    m.lathe(x,15.8,9.5,[[12,0],[11.6,.4],[11.3,1],[10.7,1.2],[10,1.1],[9.6,.4],[5,.14],[0,.1]],0x28262c,'cloth',true);
    m.ring(x,15.8,9.94,9.5,.17,0x65626d,'brushed');
    m.ring(x,15.8,9.85,5.1,.14,black);
    m.ball(x,15.8,9.8,4.75,0x928f8a,'brushed',1.25);
    for(const i of [-1,1]) for(const j of [-1,1]) m.disc(x+i*10.5,15.8+j*10.55,8.79,.32,.23,silver,'steel',8);
    m.box(x,39,0,2.1,2.6,5,silver,'steel');
    m.box(x,44,0,1.6,9,2.7,black,'brushed');
    m.knob(x*1.34,39.2,-.2,2.4,2.6,black);
    m.knob(x*1.34,40.6,-.2,2.2,.4,silver);
  }
  m.box(0,48.7,0,50,2.7,3.2,rubber,'paint',1.1);
  m.box(0,49.98,0,47,.25,2.4,chrome,'steel');
  m.knob(31,39,-6,1.6,2,chrome);
  m.bar([31,39,-6],[-4,51,-6],.37,chrome,'steel');
  m.bar([-4,51,-6],[-29,59.6,-6],.23,chrome,'steel');
  m.ball(-29,59.6,-6,.58,black);
  for(let i=0;i<7;i++) m.box((i-3)*4.15,39,4.3,3.75,1.8,4,i===0?red:black,'enamel',.24);

  // Illuminated radio scale and mechanical slider.
  m.box(0,33.8,8.54,73,6.6,.48,graphite,'enamel',.42);
  m.panel(0,33.8,8.8,72,5.8,ink(1024,88,(ctx,w,h)=>{
    fill(ctx,'#101a23',0,0,w,h);
    fill(ctx,'#e9a337',18,52,w-36,2);
    for(let i=0;i<=100;i++) {
      const x=88+i*8.78;
      fill(ctx,'#d1d9cd',x,34,2,i%5?7:14);
      if(i%10===0) lettering(ctx,88+i/5,x,26,20);
      if(i%20===0) lettering(ctx,550+i*10,x,78,16,'#ffbd68');
    }
    lettering(ctx,'FM',36,28,18);
    lettering(ctx,'AM',36,76,18,'#ffbd68');
  },'glass',.15));
  m.box(8.1,33.8,8.89,.31,5.6,.12,0xff4821,'enamel');
  m.box(0,12.2,8.9,21.4,16.1,1.4,graphite,'enamel',.7);
  m.box(0,12.6,9.62,19.5,12.7,.3,silver,'brushed',.48);
  m.panel(0,12.6,9.8,18.6,11.9,ink(384,246,(ctx,w,h)=>{
    fill(ctx,'#202022',0,0,w,h);
    fill(ctx,'#efce93',12,12,w-24,160);
    fill(ctx,'#d85325',12,48,w-24,17);
    fill(ctx,'#262628',47,79,w-94,73);
    lettering(ctx,'A     90   •   NORMAL',w/2,40,24,'#352721');
    lettering(ctx,'AUTO STOP',w/2,222,23);
  },'glass'));
  for(const i of [-1,1]) {
    const x=i*4.95;
    m.disc(x,13,9.91,1.4,.25,cream);
    m.disc(x,13,10.12,.85,.29,black,'paint',6);
    m.panel(x,25,8.74,9.2,5.3,ink(160,96,(ctx,w,h)=>{
      fill(ctx,'#edc384',0,0,w,h);
      for(let j=-7;j<=7;j++){
        ctx.save(); ctx.translate(80,107); ctx.rotate(j*.103);
        fill(ctx,j>3?'#b22416':'#39291c',0,-91,3,12); ctx.restore();
      }
      ctx.save(); ctx.translate(80,107); ctx.rotate(i*.39);
      fill(ctx,'#201715',0,-88,3,88); ctx.restore();
      lettering(ctx,'VU',80,74,16,'#553524');
    },'glass',.28),cream);
  }
  for(let k=0;k<5;k++) m.box((k-2)*4,21,8.9,3.6,1.6,.85,silver,'brushed');
  for(let j=0;j<6;j++) m.box(0,24+j*1.55,-9.35,60,.65,.25,black);
}

function camera(m) {
  m.box(0,9.2,0,34.6,17.4,11,black,'paint',1.9);
  m.box(0,1.15,0,34.7,2.3,11.1,silver,'brushed',.82);
  m.box(0,16.9,0,34.9,4.5,11.2,silver,'brushed',1.2);
  m.box(-13.8,9.6,5.9,6.4,15,4,rubber,'paint',1.7);
  for(let j=0;j<6;j++) m.box(-13.8,5+j*1.5,7.85,5.7,.46,.42,black);
  m.add(extrude(shape([[-8,0],[-6,5],[-3.6,8.1],[3.6,8.1],[6,5],[8,0]]),12,.35),0,15.7,.3,silver,'brushed');
  m.box(0,24.25,0,6.4,.42,5,black);
  m.box(0,24.54,0,5.9,.24,4.6,silver,'steel');
  m.box(0,19.7,-6.4,6.8,4,2,black,'paint',.65);
  m.box(0,19.7,-7.41,4.8,2.3,.28,0x294057,'glass');
  m.panel(0,20.25,6.69,8.2,2.62,ink(256,80,(ctx,w,h)=>{
    fill(ctx,'#242325',0,0,w,h);
    lettering(ctx,'35  AUTO',128,58,43);
  }));
  for(const i of [-1,1]) {
    m.knob(i*11.5,19.85,-.65,3.42,2,black,'enamel',24);
    m.knob(i*11.5,20.94,-.65,2.95,.3,chrome);
    m.box(17*i,15,-.1,2,1.4,2,chrome,'steel');
  }
  m.knob(-12,20,3.55,1.35,2,red,'enamel');
  m.box(12.7,16.8,5.68,3.5,1.7,.5,black);
  m.box(12.7,16.8,5.97,2.5,.94,.3,0x244465,'glass');
  m.disc(9.65,11.9,5.52,.57,.5,red,'enamel');
  m.disc(0,10,5.8,9.25,2.8,silver,'steel',32);
  m.disc(0,10,11.3,8.6,9.25,black,'enamel',32);
  for(const z of [7.4,9.4,14.2,15.9]) m.ring(0,10,z,8.52,.21,chrome);
  for(let i=0;i<36;i++) {
    const a=i*Math.PI/18;
    m.bar([8.52*Math.sin(a),10+8.52*Math.cos(a),10],[8.52*Math.sin(a),10+8.52*Math.cos(a),13.8],
      .27,graphite,'paint',5);
  }
  m.disc(0,10,16.12,7.55,.5,graphite,'paint',32);
  m.ring(0,10,16.4,7.65,.12,brass);
  m.ring(0,10,16.65,6.5,.56,black);
  m.disc(0,10,16.7,5.95,.6,0x152339,'glass',32);
  m.ring(0,10,17,5.52,.24,0x387683,'glass');
  m.ball(0,10,16.9,5.2,0x222552,'glass',1.33);
  m.ball(0,10,18,2.55,0x080b20,'glass',.36);
  m.ball(-2.04,12.82,17.97,1.05,0x92dae6,'glass',.24);
  m.ball(-.33,13.53,17.96,.43,0xf7d1fc,'glass',.2);
}

// Map veneer along the long axis of each cabinet face, including the bevel.
function veneer(m) {
  const finish=ink(512,512,(ctx,w,h)=>{
    fill(ctx,'#90512e',0,0,w,h);
    grain(ctx,w,h,2);
  },'enamel');
  const g=cabinet(78,52,42,2.3), {position:p,normal:n,uv}=g.attributes;
  for(let i=0;i<p.count;i++) {
    const top=Math.abs(n.getY(i))>.6, side=Math.abs(n.getX(i))>.6;
    uv.setXY(i,.5+(side?p.getZ(i)/42:p.getX(i)/78),.5+(top?p.getZ(i)/42:p.getY(i)/52));
  }
  m.add(g,0,28,0,finish.map?0xffffff:0x98502b,finish);
}

function tv(m) {
  feet(m,31,15,2.4);
  veneer(m);
  for(const side of [-1,1]) for(let j=0;j<11;j++) {
    m.box(39*side,30+j*1.39,-9,.11,.58,15,0x331811);
  }
  m.box(0,28,-23,66,46,10,black,'paint',2.8);
  for(let j=0;j<10;j++) m.box(0,31+1.8*j,-28.1,48,.65,.35,graphite);
  m.box(0,28,21,75.6,49.7,2,black,'paint',1.45);
  m.box(-7,28,22,59,46,3,0x64594f,'brushed',4.4);
  m.box(-7,28,23,57.6,44.6,3,black,'paint',4.9);
  const screen=ink(512,384,(ctx,w,h)=>{
    const base=ctx.createRadialGradient(210,155,20,256,192,325);
    base.addColorStop(0,'#487172'); base.addColorStop(.76,'#263f45'); base.addColorStop(1,'#0b111a');
    fill(ctx,base,0,0,w,h);
    for(let j=0;j<h;j+=4) fill(ctx,'#05121844',0,j,w,1.5);
    lettering(ctx,'CH 03',91,68,32,'#bbffb1');
    const glare=ctx.createLinearGradient(0,0,68,205);
    glare.addColorStop(0,'#f6ffff78'); glare.addColorStop(.95,'#e1ffff08');
    fill(ctx,glare,0,0,w,157);
  },'glass',.22);
  const g=new T.PlaneGeometry(2,2,24,18), p=g.attributes.position;
  for(let i=0;i<p.count;i++) {
    const u=p.getX(i),v=p.getY(i);
    p.setXYZ(i,27.55*u*(1-.065*v**8),21*v*(1-.083*u**8),2.3*(1-u*u)*(1-v*v));
  }
  g.computeVertexNormals();
  m.add(g,-7,28,24.6,screen.map?0xffffff:0x354859,screen);
  m.box(30,28,22.25,12.8,46,1.8,graphite,'brushed',.65);
  for(const y of [32.8,44.8]) {
    m.disc(30,y,23.4,5.13,.8,black);
    for(let j=0;j<12;j++){
      const angle=(j-1)*Math.PI/6;
      m.disc(30+4.56*Math.cos(angle),y+4.56*Math.sin(angle),23.88,.17,.18,cream,'paint',6);
    }
    m.disc(30,y,24.55,3.91,2.15,silver,'brushed');
    m.disc(30,y,25.72,3.48,.54,0x292325,'enamel');
    m.add(new T.BoxGeometry(1.25,6.6,1.8).rotateZ(y>40?-.64:.4),30,y,26.7,rubber,'enamel');
  }
  m.box(30,24.5,23.32,11.7,4.3,.5,black);
  for(let j=0;j<3;j++) m.disc(26.6+3.1*j,24.5,24.1,1.21,1.25,silver,'brushed');
  m.disc(35.1,24.5,23.83,.46,.6,red,'enamel');
  m.box(30,14.3,23.3,11.5,14.6,.5,black);
  for(let j=0;j<15;j++) m.box(30,7.6+j*.96,23.72,10.85,.43,.49,0x917568,'brushed');
}

function trophy(m) {
  m.box(0,1.4,0,30,2.8,19,0x271412,'enamel',.9);
  m.box(0,3,0,29,.68,18,gold,'gilt',.24);
  m.box(0,6.5,0,26,6.5,16,0x441e17,'enamel',.65);
  m.box(0,6.5,8,20,4.8,.54,gold,'gilt',.35);
  const plaque=ink(384,80,(ctx,w,h)=>{
    fill(ctx,'#d39d49',0,0,w,h);
    lettering(ctx,'LEAGUE CHAMPION',192,36,30,'#39211a');
    lettering(ctx,'★   1986   ★',192,65,23,'#39211a');
  },'brushed');
  m.panel(0,6.5,8.3,18.5,4,plaque,gold);
  m.lathe(0,9.5,0,[[10,0],[10,.7],[9,1],[8,1.8],[6,2.5],[4.5,3.5],[4.5,5],
    [6,5.6],[6,6.2],[4.7,6.8],[4.7,8],[6,8.5],[8.3,9.8],[11,12.5],
    [12.4,15.6],[13,19.4],[13.8,19.8],[13.8,21],[11.7,21],[11.7,20],[0,20]],gold);
  for(const i of [-1,1]) {
    m.tube([[12,27,0],[18,29,0],[19.6,24,0],[16,20.5,0],[9.7,20.6,0]].map(([x,y,z])=>[x*i,y,z]),1.03,gold,'gilt');
  }
  for(const i of [-1,0,1]) {
    const x=6*i, y=i?26.6:29, z=i?-2:-6.6;
    m.lathe(x,y,z,[[1.5,0],[2,1],[3.15,5],[3.25,7],[2.85,9],[1.65,12],
      [1.47,14],[1.95,16],[2.15,17.65],[1.88,19.5],[1,20.75],[0,21]],0xffda79);
    for(const h of [12.7,14]) m.knob(x,y+h,z,1.73,.74,red,'enamel');
  }
  m.ball(0,35.6,3.25,7.8,gold,'gilt');
  for(const [x,y] of [[-2.3,3],[.3,4.3],[1.1,.4]]) {
    const z=Math.sqrt(7.8**2-x*x-y*y);
    const cap=new T.CircleGeometry(.89,16);
    cap.applyQuaternion(new T.Quaternion().setFromUnitVectors(new T.Vector3(0,0,1),new T.Vector3(x,y,z).normalize()));
    m.add(cap,x,35.6+y,3.26+z,0x311608);
  }
}


function amp(m) {
  feet(m,25,9,2.3);
  m.box(0,25.5,0,60,47,26,0x713422,'paint',2.4);
  m.box(0,22.1,13,56.5,35.9,1,cream,'paint',1.15);
  m.box(0,22.1,13.21,55.8,35,1.1,0x332020,'paint',.83);
  const grill=ink(768,480,(ctx,w,h)=>{
    const shade=ctx.createRadialGradient(w/2,h/2,100,w/2,h/2,229);
    shade.addColorStop(0,'#372623'); shade.addColorStop(.68,'#584434');
    shade.addColorStop(.87,'#32281b'); shade.addColorStop(1,'#855e36');
    fill(ctx,shade,0,0,w,h);
    for(let x=0;x<w;x+=7) {
      fill(ctx,'#cea76c80',x,0,3,h);
      fill(ctx,'#18110d66',x+3,0,2,h);
    }
    for(let y=0;y<h;y+=6) {
      fill(ctx,'#ffdea05e',0,y,w,2);
      fill(ctx,'#100c0cc4',0,y+3,w,2);
      for(let x=0;x<w;x+=14) fill(ctx,'#fff2bb91',x+(y%12?7:0),y,3,3);
    }
  },'cloth');
  m.panel(0,22.1,13.8,55.15,34.45,grill,0xb48749);
  m.box(0,44,13,56.2,6.8,1,black,'paint',.7);
  m.box(0,44,13.56,54.8,6.1,.22,0xd4a456,'brushed',.38);
  const labels=ink(960,96,(ctx,w,h)=>{
    fill(ctx,'#ac7942',0,0,w,h);
    for(let i=0;i<6;i++) {
      const x=195+105*i;
      lettering(ctx,['GAIN','LOW','MID','HIGH','REVERB','LEVEL'][i],x,94,17,'#2e1911');
      for(let k=-5;k<=5;k++){
        ctx.save(); ctx.translate(x,42); ctx.rotate(k*.43);
        fill(ctx,'#211513',-1,-39,3,6); ctx.restore();
      }
    }
    lettering(ctx,'INPUT',82,94,17,'#251713');
    lettering(ctx,'POWER',881,94,17,'#251713');
  },'brushed');
  m.panel(0,44,13.7,54,5.4,labels,brass);
  for(let i=0;i<6;i++){
    const x=-16+5.9*i,a=(i*2.32)%4.5-2.25;
    m.disc(x,44.34,14.52,1.65,1.65,black,'enamel',16);
    m.bar([x,44.34,15.45],[x+Math.sin(a)*1.45,44.34+Math.cos(a)*1.45,15.45],.135,cream);
  }
  for(const x of [-24.3,-20.65]){
    m.disc(x,44.34,14,1.35,.75,silver,'steel',6);
    m.disc(x,44.34,14.45,.75,.29,black);
  }
  m.disc(20.3,44.3,14,1.27,.74,silver,'steel');
  m.ball(20.3,44.3,14.47,1,0xfe3520,'enamel',.6);
  m.box(24.3,44.3,14,2.25,3.36,1.2,black,'enamel',.24);
  for(const i of [-1,1]){
    m.box(i*12,49.1,0,4,1.7,4.6,chrome,'steel',.62);
    for(const y of [4.25,46.7]) m.box(i*28,y,0,4.2,4.55,26.5,0x3b2c2c,'brushed',1);
  }
  m.tube([[-12,49.2,0],[-9,51.7,0],[-6,52,0],[6,52,0],[9,51.7,0],[12,49.2,0]],1.28,0x241918);
  m.box(18,35.5,13.99,13.6,3.3,.59,0x241c18,'enamel',.25);
  m.panel(18,35.5,14.31,12.8,2.8,ink(256,56,(ctx,w,h)=>{
    fill(ctx,'#241d17',0,0,w,h);
    lettering(ctx,'TUBE  65',128,42,38,'#ffdfa4');
  },'brushed'));
}

function guitarBody() {
  const p=new T.Shape();
  p.moveTo(0,7);
  p.bezierCurveTo(-14,7,-22,15,-16,27);
  p.bezierCurveTo(-10,38,-17,39,-13,50);
  p.bezierCurveTo(-10,58,-8,55,-8,51);
  p.bezierCurveTo(-8,44,-4,43,0,43);
  p.bezierCurveTo(5,43,6,39,9,44);
  p.bezierCurveTo(12,50,16,44,13,39);
  p.bezierCurveTo(9,31,17,29,17,19);
  p.bezierCurveTo(17,11,10,7,0,7);
  return p;
}

function guitar(m) {
  // Fold-out stand with padded hooks and a neck cradle.
  for(const sign of [-1,1]) {
    m.tube([[sign*14,1,11],[sign*10,3,4],[0,7,-6]],.89,black);
    m.tube([[sign*9,9,-6],[sign*9,8.5,0],[sign*9,8.6,4],[sign*9,12.5,5]],.79,graphite);
    m.bar([.5*sign,61,-6],[sign*4.8,61,0],.88,black);
    m.bar([sign*4.8,61,0],[sign*4.8,63,2],.99,black);
  }
  m.bar([0,7,-6],[0,1,-15],1,black);
  m.bar([0,7,-6],[0,61,-6],.82,graphite,'brushed');
  m.bar([0,16,-6],[0,21,-6],1.3,black);

  // Paint the burst along the actual body outline so both horns and
  // the waist have the same progression from dark edge to warm centre.
  const path=guitarBody();
  m.add(extrude(path,5,.57),0,0,0,0x461614,'enamel');
  const sunburst=ink(384,512,(ctx,w,h)=>{
    fill(ctx,'#eda236',0,0,w,h);
    grain(ctx,w,h);
    ctx.translate(192,560); ctx.scale(10,-10);
    ctx.beginPath();
    for(const p of path.getPoints(18)) ctx.lineTo(p.x,p.y);
    ctx.closePath();
    ctx.lineJoin='round';
    for(const [width,tint] of [[26,'#c9390f24'],[20,'#c72d143b'],[16,'#a7260b4f'],[12,'#971f1066'],
      [10,'#7e100db7'],[7,'#440f12da'],[4,'#230a0ec9'],[1,'#f5c677']]){
      ctx.lineWidth=width; ctx.strokeStyle=tint; ctx.stroke();
    }
  },'enamel');
  const face=new T.ShapeGeometry(path,16), {position,uv}=face.attributes;
  for(let i=0;i<position.count;i++) uv.setXY(i,.5+position.getX(i)*10/384,(position.getY(i)*10-48)/512);
  m.add(face,0,0,2.53,sunburst.map?0xffffff:0xc54818,sunburst);
  m.box(0,68.3,.47,5.1,55.1,4,0x9b5328,'enamel',.45);
  m.box(0,68.3,2.64,5.4,55,.41,cream);
  m.box(0,68.3,2.95,5.1,55,.35,0x351b13,'enamel');
  const head=shape([[-2.57,94],[-4.2,101],[-4.05,112],[-1.4,114.8],[3,113.5],[4.3,111.4],[4.3,101],[2.55,94]]);
  m.add(extrude(head,3.8,.28),0,0,.6,0xb56c2a,'enamel');
  m.add(new T.ShapeGeometry(head),0,0,2.52,0x4b1b14,'enamel');
  for(const sign of [-1,1]) for(let j=0;j<3;j++) {
    const y=101.5+j*4.4;
    m.disc(sign*2.7,y,2.8,.61,.98,chrome,'steel',12);
    m.bar([sign*4,y,0],[sign*5.6,y,0],.34,silver,'steel');
    m.box(sign*5.7,y,0,1.46,2.3,1.44,silver,'steel',.56);
  }
  for(let i=1;i<=22;i++){
    const y=30.5+65*2**(-i/12);
    m.box(0,y,3.18,5.04,.14,.16,silver,'steel');
    if([3,5,7,9,12,15,17,19,21].includes(i)) {
      for(const x of i===12?[-1.1,1.1]:[0]) m.disc(x,y+(y-30.5)*.03,3.14,.46,.095,cream);
    }
  }

  const guard=shape([[-6,25],[-4,40],[-2.7,42],[3,42],[6.6,38.5],[7.6,35.5],[6.4,28],
    [13,22.5],[12,16.5],[8.5,15.7],[5.2,21.5],[-3.8,22]]);
  m.add(extrude(guard,.36,.09),0,0,2.75,0xffecd1,'enamel');
  for(const y of [27.1,37]) {
    m.box(0,y,3.2,8.7,4.55,.8,black,'enamel',.45);
    m.box(0,y-.7,3.64,7,1.76,.4,silver,'brushed',.23);
    for(let i=0;i<6;i++) m.disc(i-2.5,y+.91,3.68,.29,.2,chrome,'steel',8);
  }
  for(const [x,y] of [[8.2,24],[10.6,21.2],[9.1,18.3]]) {
    m.disc(x,y,3.55,1.25,1.42,cream,'enamel',16);
    m.disc(x,y,4.29,.85,.2,brass,'steel',12);
  }
  m.box(0,21.8,3.03,8.4,2.64,1.1,chrome,'steel',.44);
  m.box(0,95.6,3.25,5.2,.67,.5,cream);
  for(let i=0;i<6;i++) {
    const x=i-2.5;
    m.box(x,21.6,3.76,.82,1.65,.74,graphite,'brushed');
    m.bar([x,21.5,4.21],[x*.77,95.6,3.59],.06,chrome,'steel',4);
    m.bar([x*.77,95.6,3.59],[Math.sign(x)*2.7,101.5+(2.5-Math.abs(x))*4.4,3.25],.054,chrome,'steel',4);
  }
  m.bar([3.3,21.6,4.2],[6.6,31.2,5.1],.16,silver,'steel');
  m.bar([6.6,31.2,5.1],[6.6,33.1,5.1],.37,cream);
}

const objects={stereo,camera,tv,trophy,amp,guitar};

export function loot(kind) {
  const model=new Model();
  objects[kind](model);
  return model.build(kind);
}
