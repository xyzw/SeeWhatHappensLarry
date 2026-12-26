import * as T from 'three';
import { materials } from '../ui/materials.js';

// The architecture is static. Paint the panel joints, skylight pools and
// contact shading once, leaving a single shadow map for moving objects.
const density = 160; // texture pixels per metre

function canvas(w,h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c.getContext('2d');
}

function texture(ctx) {
  const map = new T.CanvasTexture(ctx.canvas);
  map.colorSpace = T.SRGBColorSpace;
  map.anisotropy = 4;
  return map;
}

function grainTile() {
  const ctx = canvas(192,192), pixels = ctx.createImageData(192,192);
  let seed = 17;
  for (let i=0; i<pixels.data.length; i+=4) {
    seed = (Math.imul(1664525,seed)+1013904223) >>> 0;
    const v = seed>>>24;
    pixels.data[i] = pixels.data[i+1] = pixels.data[i+2] = v;
    pixels.data[i+3] = 255;
  }
  ctx.putImageData(pixels,0,0);
  return ctx.canvas;
}

function wash(ctx,x,y,w,h,tint) {
  ctx.save();
  ctx.translate(x,y); ctx.scale(w,h);
  const g = ctx.createRadialGradient(0,0,0,0,0,1);
  g.addColorStop(0,tint); g.addColorStop(1,'transparent');
  ctx.fillStyle = g; ctx.fillRect(-1,-1,2,2);
  ctx.restore();
}

function concrete(grain,w,h,floor) {
  const ctx = canvas(w*density,h*density);
  ctx.scale(density,density);
  ctx.fillStyle = floor ? '#aaa69e' : '#bdb9b0';
  ctx.fillRect(0,0,w,h);
  ctx.save();
  ctx.fillStyle = ctx.createPattern(grain,'repeat');
  ctx.globalCompositeOperation = 'soft-light';
  for (const [scale,alpha] of [[1,.21],[4,.07],[19,.04],[72,.035]]) {
    ctx.setTransform(scale,0,0,scale,0,0);
    ctx.globalAlpha = alpha;
    ctx.fillRect(0,0,w*density/scale,h*density/scale);
  }
  ctx.restore();
  const cols = floor ? 5 : 3, rows = floor ? 6 : 2;
  const dx = w/cols, dy = h/rows;
  for (let i=0; i<cols; i++) for (let j=0; j<rows; j++) {
    const x = i*dx, y = j*dy;
    ctx.fillStyle = (i+2*j)%3===0 ? '#241b1007' : '#fffaf404';
    ctx.fillRect(x,y,dx,dy);
    ctx.strokeStyle = '#ffffff38'; ctx.lineWidth = .007;
    ctx.strokeRect(x+.006,y+.006,dx,dy);
    ctx.strokeStyle = '#251e153d'; ctx.lineWidth = .005;
    ctx.strokeRect(x,y,dx,dy);
    if (!floor) {
      // Formwork ties recessed in the cast wall.
      for (const px of [x+.18,x+dx-.18]) for (const py of [y+.18,y+dy-.18]) {
        ctx.beginPath(); ctx.arc(px,py,.019,0,2*Math.PI);
        ctx.fillStyle = '#5b534770'; ctx.fill();
        ctx.strokeStyle = '#ffffff59'; ctx.stroke();
      }
    }
  }
  // Occlusion along the floor, wall and ceiling junctions.
  for (const [x,y] of [[1,0],[0,1]]) {
    const g = ctx.createLinearGradient(0,0,w*x,h*y);
    for (const [pos,a] of [[0,.58],[.014,.25],[.08,.07],[.2,0]]) {
      g.addColorStop(pos,`rgba(24,21,18,${a})`);
      g.addColorStop(1-pos,`rgba(24,21,18,${a})`);
    }
    ctx.fillStyle = g; ctx.fillRect(0,0,w,h);
  }
  return ctx;
}

function floorMap(grain,{width:w, depth:d, stands}) {
  const ctx = concrete(grain,w,d,true);
  // Daylight through the mullions. Blur on a quarter-size light map.
  const sky = canvas(w*40,d*40);
  sky.scale(40,40);
  sky.translate(w*.57,d*.43); sky.rotate(-.28);
  sky.fillStyle = '#ffefd1';
  for (let i=-1; i<2; i++) for (let j=-2; j<=1; j++) {
    sky.fillRect(i*1.34-.62,j*1.82,1.24,1.66);
  }
  ctx.save();
  ctx.globalAlpha = .26;
  ctx.filter = 'blur(14px)';
  ctx.drawImage(sky.canvas,0,0,w,d);
  ctx.restore();
  for (const stand of stands) {
    const x = stand.x+w/2, y = stand.z+d/2, r = stand.half;
    wash(ctx,x,y,1.36,1.36,'#fff4d931');
    wash(ctx,x,y,.94,.94,'#15110d90');
    ctx.save();
    ctx.shadowColor = '#171414be'; ctx.shadowBlur = .12*density;
    ctx.fillStyle = '#1b1b1a';
    ctx.fillRect(x-r+.042,y-r+.042,2*r-.084,2*r-.084);
    ctx.restore();
  }
  return texture(ctx);
}

function wordmark(ctx,x,y) {
  ctx.save();
  ctx.translate(x-1.02,y-.21);
  ctx.scale(.014,.014);
  ctx.shadowColor = '#261e1750'; ctx.shadowBlur = 2; ctx.shadowOffsetY = 3;
  ctx.fillStyle = '#f05d29';
  ctx.fill(new Path2D('M2 2h29l-6.7 7H13.4L7 15.7z M2 6.4l4.1 11L2 30z M8.2 17.1l5.4-5.5h9.1l-6.1 6.6h-5L4 31z'));
  ctx.fillStyle = '#252525';
  ctx.font = 'bold 32px Arial, sans-serif';
  ctx.fillText('frakture',35,26);
  ctx.restore();
}

function wallMap(grain,w,h,index,fins) {
  const ctx = concrete(grain,w,h,false);
  for (const center of [.28,.5,.72]) wash(ctx,w*center,.78,1.5,2.44,'#fff8e88a');
  if (index===0) wordmark(ctx,w/2,h-2.57);
  if (index===3) {
    ctx.save();
    ctx.translate(w*.25,0); ctx.transform(1,0,-.44,1,0,0);
    ctx.filter = 'blur(6px)';
    ctx.fillStyle = '#fff7dc5d';
    for (let i=0;i<4;i++) ctx.fillRect(i*1.58,0,1.48,2.78);
    ctx.restore();
  }
  ctx.shadowColor = '#312722bd'; ctx.shadowBlur = .18*density;
  ctx.fillStyle = '#3c332b';
  for (const sign of [-1,1]) ctx.fillRect(w/2+sign*fins.offset-fins.width/2,.24,fins.width,h-.4);
  return texture(ctx);
}

// Per-vertex colour tints the same vertical grain differently on each fin.
// The dark edges sit at the floor and under the lip of the top slab.
function finishMap(grain,wood) {
  const w = wood ? 96 : 384, h = 512;
  const ctx = canvas(w,h);
  const g = ctx.createLinearGradient(0,0,0,h);
  g.addColorStop(0,wood ? '#e3dada' : '#979491');
  g.addColorStop(.05,'#f8f5f2');
  g.addColorStop(.45,'#e9e6e2');
  g.addColorStop(.93,'#c7c3c0');
  g.addColorStop(1,'#aba6a3');
  ctx.fillStyle=g; ctx.fillRect(0,0,w,h);
  ctx.globalCompositeOperation='multiply';
  ctx.globalAlpha=.095;
  ctx.fillStyle=ctx.createPattern(grain,'repeat');
  if (wood) ctx.scale(1,48);
  ctx.fillRect(0,0,w,h);
  return texture(ctx);
}

// Pack the numbers and material names together in a single draw.
function plaques(scene,stands) {
  const ctx = canvas(512,128*stands.length);
  const pos=[], uv=[], index=[];
  stands.forEach(({x,y,z,half,yaw,key},i)=>{
    ctx.save();
    ctx.translate(0,128*i);
    ctx.fillStyle='#111216'; ctx.fillRect(0,0,512,128);
    ctx.fillStyle='#222326'; ctx.fillRect(3,3,506,122);
    ctx.fillStyle='#ff6a32'; ctx.fillRect(0,0,9,128);
    ctx.fillStyle='#f3f1ea'; ctx.font='500 74px monospace';
    ctx.fillText(String(i+1).padStart(2,'0'),34,90);
    ctx.fillStyle='#ffffff40'; ctx.fillRect(151,29,2,70);
    ctx.fillStyle='#e8e6de'; ctx.font='bold 44px Arial, sans-serif';
    ctx.fillText((materials[key] || key).toUpperCase(),181,80,310);
    ctx.restore();
    const a = Math.round(yaw/(Math.PI/2))*Math.PI/2, s = Math.sin(a), c = Math.cos(a);
    const r = half-.013;
    for (const [u,v] of [[0,0],[1,0],[1,1],[0,1]]) {
      const d = .284*(u-.5);
      pos.push(x+r*s+d*c,y-.17+.071*(v-.5),z+r*c-d*s);
      uv.push(u,1-(i+1-v)/stands.length);
    }
    const k=4*i;
    index.push(k,k+1,k+2,k,k+2,k+3);
  });
  const g = new T.BufferGeometry();
  g.setAttribute('position',new T.Float32BufferAttribute(pos,3));
  g.setAttribute('uv',new T.Float32BufferAttribute(uv,2));
  g.setIndex(index);
  scene.add(new T.Mesh(g,new T.MeshBasicMaterial({map:texture(ctx)})));
}

export function gallery(scene,environment,layout) {
  const {width:w,depth:d,height:h,stands} = layout;
  const grain = grainTile();
  scene.background = new T.Color(0xc5c3bc);
  scene.environment = environment;
  scene.environmentIntensity = .35;

  const sun = new T.DirectionalLight(0xfff4df,1.78);
  sun.position.set(-4.2,8,3.5);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048,2048);
  const span = Math.hypot(w,d)*.5;
  Object.assign(sun.shadow.camera,{left:-span,right:span,bottom:-span,top:span,near:.1,far:20});
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias=-.00018;
  sun.shadow.normalBias=.003;
  sun.shadow.radius=3;
  const fill = new T.DirectionalLight(0xd4e5ff,.67);
  fill.position.set(3.5,3,-4);
  scene.add(sun,fill,new T.HemisphereLight(0xfff8f1,0xe3d4c5,.22));

  const floor = new T.Mesh(new T.PlaneGeometry(w,d),new T.MeshStandardMaterial({
    map:floorMap(grain,layout),roughness:.54,metalness:.08,
  }));
  floor.rotation.x = -Math.PI/2;
  floor.receiveShadow = true;
  scene.add(floor);

  // All repeated parts of the room are grouped into a few instanced draws.
  const trim=[], luminous=[], bases=[], oak=[], pedestals=[];
  const box=(group,color,x,y,z,sx,sy,sz)=>group.push([color,x,y,z,sx,sy,sz]);
  const dark = 0x28292b, graphite = 0x484849;
  for (let i=0; i<4; i++) {
    const side = i%2, length = side ? d : w, extent = (side ? w : d)/2;
    const angle = i*Math.PI/2, s = Math.sin(angle), c = Math.cos(angle);
    const count = side ? 17 : 19, pitch = .072;
    const fins = { offset:length*.5-(side ? 1.94 : .91), width:count*pitch };
    const wall = new T.Mesh(new T.PlaneGeometry(length,h),
      new T.MeshBasicMaterial({map:wallMap(grain,length,h,i,fins)}));
    wall.rotation.y = angle;
    wall.position.set(-s*extent,h/2,-c*extent);
    scene.add(wall);
    function strip(group,color,x,y,z,width,height,depth) {
      box(group,color,c*x+s*(z-extent),y,-s*x+c*(z-extent),
        side ? depth : width,height,side ? width : depth);
    }
    strip(trim,dark,0,.056,.012,length,.112,.024);
    strip(trim,dark,0,h-.09,.048,length,.18,.096);
    strip(luminous,0xffe6bc,0,h-.19,.04,length-.18,.018,.036);
    for (const sign of [-1,1]) {
      const center = sign*fins.offset;
      strip(trim,0x211d19,center,h*.49,.014,fins.width+.024,h-.28,.028);
      for (let j=0; j<count; j++) {
        const tone = [0xad7950,0xc89164,0xb98555,0xc08b60,0xb7845c][j%5];
        strip(oak,tone,center+(j-count*.5+.5)*pitch,h*.49,.052,.043,h-.32,.056);
      }
    }
  }

  // Deep roof lights with a charcoal grid, solid perimeter and tracks.
  box(trim,0xc8c5bd,0,h+.05,0,w,.1,d);
  for (const x of [-1.27,1.27]) for (const z of [-2.1,2.1]) {
    box(trim,dark,x,h-.055,z,2.28,.11,3.54);
    box(luminous,0xfff9eb,x,h-.114,z,2.14,.01,3.4);
    for (const dz of [-.85,0,.85]) box(trim,graphite,x,h-.139,z+dz,2.18,.04,.026);
    box(trim,graphite,x,h-.139,z,.034,.04,3.4);
  }
  for (const x of [-2.96,2.96]) {
    box(trim,dark,x,h-.094,0,.064,.11,d-.26);
    for (const z of [-3.6,-1.2,1.2,3.6]) {
      box(trim,dark,x,h-.238,z,.122,.18,.122);
      box(luminous,0xffedcf,x,h-.33,z,.094,.008,.094);
    }
  }

  for (const {x,y,z,half} of stands) {
    const size = 2*half;
    box(bases,0x1c1c1d,x,.038,z,size-.09,.076,size-.09);
    box(pedestals,0x525458,x,(y+.014)/2,z,size-.03,y-.138,size-.03);
    box(bases,0x191a1b,x,y-.055,z,size-.054,.016,size-.054);
    box(bases,0xa8a49b,x,y-.027,z,size,.046,size);
    box(bases,0xbebbb3,x,y-.002,z,size-.004,.004,size-.004);
  }
  plaques(scene,stands);
  function batch(parts,material,shadows) {
    const mesh = new T.InstancedMesh(new T.BoxGeometry(),material,parts.length);
    const matrix = new T.Matrix4(), color = new T.Color();
    parts.forEach(([tint,x,y,z,sx,sy,sz],i)=>{
      mesh.setMatrixAt(i,matrix.makeScale(sx,sy,sz).setPosition(x,y,z));
      mesh.setColorAt(i,color.set(tint));
    });
    mesh.castShadow = mesh.receiveShadow = shadows;
    scene.add(mesh);
  }
  batch(trim,new T.MeshStandardMaterial({roughness:.67}),false);
  batch(luminous,new T.MeshBasicMaterial(),false);
  batch(oak,new T.MeshStandardMaterial({map:finishMap(grain,true),roughness:.69}),false);
  batch(pedestals,new T.MeshStandardMaterial({map:finishMap(grain,false),roughness:.59,metalness:.17}),true);
  batch(bases,new T.MeshStandardMaterial({roughness:.48,metalness:.14}),true);
}
