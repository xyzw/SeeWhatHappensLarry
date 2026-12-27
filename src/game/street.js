import * as T from 'three';

const tau = Math.PI*2;
const pieces = [-29,-17,0,17,29];
const streetlights = [[-12,5.92],[10.8,-1.94],[23,-1.93],[-26,5.91]];

function twilight(scene,environment) {
  scene.environment = environment;
  scene.environmentIntensity = .32;
  scene.fog = new T.FogExp2(0xe18a95,.021);
  const sky = new T.Mesh(new T.BoxGeometry(),new T.ShaderMaterial({
    side:T.BackSide, depthWrite:false, fog:false,
    vertexShader:`
      varying vec3 ray;
      void main(){
        ray = position;
        gl_Position = (projectionMatrix * vec4(mat3(viewMatrix)*ray,1.)).xyww;
      }
    `,
    fragmentShader:`
      varying vec3 ray;
      void main(){
        vec3 d = normalize(ray);
        float h = max(d.y,0.);
        float west = smoothstep(-.86,.86,-d.x);
        vec3 pink = mix(vec3(.91,.44,.62),vec3(1.,.42,.43),west);
        vec3 horizon = mix(vec3(1.,.67,.59),vec3(1.,.82,.48),west);
        vec3 c = mix(horizon,pink,smoothstep(.025,.26,h));
        c = mix(c,vec3(.45,.29,.66),smoothstep(.19,.46,h));
        c = mix(c,vec3(.115,.14,.36),smoothstep(.5,.96,h));
        float gap = max(0.,1.-dot(d,normalize(vec3(-1.,.33,-1.1))));
        c += vec3(.10,.21,.04)*exp(-gap*13.) + vec3(.14,.25,.13)*exp(-gap*150.);
        c = mix(c,vec3(1.,1.,.825),1.-smoothstep(.00124,.00134,gap));
        gl_FragColor = vec4(c,1.);
      }
    `,
  }));
  sky.frustumCulled=false;
  sky.renderOrder=-1000;
  scene.add(sky);
  const sun=new T.DirectionalLight(0xffab6d,2.55);
  sun.position.set(-16,9,-17);
  sun.castShadow=true;
  sun.shadow.mapSize.set(2048,2048);
  Object.assign(sun.shadow.camera,{left:-11,right:11,top:10,bottom:-10,near:.4,far:43});
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias=-.00015;
  sun.shadow.normalBias=.004;
  sun.shadow.radius=3;
  const fill=new T.DirectionalLight(0xe4c1fa,.59);
  fill.position.set(2,5,6);
  scene.add(sun,fill,new T.HemisphereLight(0xa3a2ff,0xcd75a1,1.21));
}

function surface(w,h) {
  const canvas=document.createElement('canvas');
  canvas.width=w; canvas.height=h;
  return canvas.getContext('2d');
}
function map(ctx) {
  const texture=new T.CanvasTexture(ctx.canvas);
  texture.colorSpace=T.SRGBColorSpace;
  texture.anisotropy=4;
  return texture;
}
function pool(ctx,x,z,w,d,tint) {
  ctx.save();
  ctx.translate(x,z); ctx.scale(w,d);
  const gradient=ctx.createRadialGradient(0,0,0,0,0,1);
  gradient.addColorStop(0,tint); gradient.addColorStop(1,'transparent');
  ctx.fillStyle=gradient;
  ctx.fillRect(-1,-1,2,2);
  ctx.restore();
}

// One continuous ground sheet. The apron, sidewalk and road meet at y=0
// so rolling balls cross the painted curb cuts without a spurious bounce.
function pavement(scene,rand) {
  const ctx=surface(3072,1152);
  ctx.setTransform(48,0,0,48,1536,576);
  const rect=(color,x,z,w,d)=>{ctx.fillStyle=color;ctx.fillRect(x,z,w,d);};
  rect('#57565c',-32,-12,64,24);
  rect('#4f6250',-32,-12,64,10.5);
  rect('#4f6250',-32,5.6,64,6.4);
  for (const side of [-1,1]) {
    const curb=side<0?-1.5:5.6;
    rect('#27264099',-32,curb,64,-side*.44);
    rect('#777180',-32,curb,64,-side*.18);
    rect('#312f49',-32,curb,64,-side*.065);
    rect('#dfc7b6',-32,curb,64,side*.18);
    rect('#afa29e',-32,curb+side*.18,64,side*1.27);
    for(let i=-32;i<=32;i+=1.6) rect('#3129396a',i,curb,.022,side*1.48);
    for(const x of pieces) {
      const main=x===0 && side<0;
      const half=main?4.52:1.62, center=main?0:x-2;
      rect(main?'#c5adac':'#a39292',center-half,curb,half*2,side*7.3);
      for(let j=0;j<4;j++) rect('#42334d7a',center-half,curb+side*(.18+j*1.73),half*2,.026);
      for(let j=0;j<(main?5:2);j++) {
        rect('#42334d73',center-half+j*half*.5,curb,.022,side*7);
      }
      rect('#edcbbb73',center-half,curb,half*2,side*.086);
      pool(ctx,x,curb+side*6.4,7,2.8,'#1d173bdd');
    }
  }
  // A few faded road repairs and the joints along the rain gutter.
  for(let i=0;i<145;i++) {
    const x=rand()*64-32, z=rand()*6.8-1.3;
    rect(i%2?'#ffceac0c':'#211f330f',x,z,rand()*2.4,.03+rand()*.18);
  }
  for(let i=0;i<23;i++) {
    let x=rand()*64-32,z=rand()*6.8-1.3;
    ctx.strokeStyle='#221e3544'; ctx.lineWidth=.019; ctx.beginPath(); ctx.moveTo(x,z);
    for(let j=0;j<10;j++) ctx.lineTo(x+=.15*rand(),z+=.29*(rand()-.43));
    ctx.stroke();
  }
  for (const side of [-1,1]) {
    // Faded lane paint farther down the block, with curbside drains.
    for (let x=9;x<31;x+=5) rect('#ffe4a082',side*x,2.04,side*2.37,.084);
    rect('#e8c19799',side*24.5,-1.45,.18,6.95);
    rect('#423349',side*6.26,-1.48,.74,.234);
    for(let j=1;j<11;j++) rect('#171425',side*6.26+.065*j,-1.46,.035,.194);
    for (let x=7.4;x<11;x+=.35) rect('#b75858',side*x,-1.618,.329,.125);
  }
  pool(ctx,0,0,2.85,1.36,'#160f27a0');
  for(const [x,z] of streetlights) pool(ctx,x,z,4.4,3.5,'#ffd5898f');
  for(const [x,z] of [[-11,4.7],[14,4.62],[-22,-.56]]) pool(ctx,x,z,3.14,1.36,'#100f22e6');
  for(const x of [-5.2,5.2]) pool(ctx,x,-4.6,1.6,2.9,'#201932af');
  // Coloured washes on the drive come from the garage strip and porch.
  ctx.globalCompositeOperation='lighter';
  pool(ctx,-1.3,-6.6,4,3.6,'#29bbf277');
  pool(ctx,2.9,-6.5,2.4,3.6,'#ff9a5578');
  pool(ctx,-8,1.9,11,3.1,'#ff775724');
  const grain=surface(160,160), data=grain.createImageData(160,160);
  for(let i=0;i<data.data.length;i+=4) {
    data.data[i]=data.data[i+1]=data.data[i+2]=rand()*255; data.data[i+3]=255;
  }
  grain.putImageData(data,0,0);
  ctx.resetTransform(); ctx.globalCompositeOperation='overlay'; ctx.globalAlpha=.072;
  ctx.fillStyle=ctx.createPattern(grain.canvas,'repeat'); ctx.fillRect(0,0,3072,1152);
  const road=new T.Mesh(new T.PlaneGeometry(64,24),new T.MeshLambertMaterial({map:map(ctx)}));
  road.rotation.x=-Math.PI/2; road.receiveShadow=true; scene.add(road);
}

// A folded rib down each blade catches the last orange light. Segment
// cut-outs and hanging older leaves break up the outline against the sky.
function palmCrown(rand,count=23,segments=7) {
  const points=[], colors=[];
  const tri=(a,b,c,color)=>{
    points.push(...a,...b,...c);
    for(let k=0;k<3;k++) colors.push(color.r,color.g,color.b);
  };
  for(let i=0;i<count;i++) {
    const angle=i*2.4, cosine=Math.cos(angle), sine=Math.sin(angle);
    const ring=i%3, reach=(ring===0?1.28:ring===1?2.14:1.95)*(.82+rand()*.35);
    const lift=ring===0 ? .76 : ring===1 ? .08 : -.85;
    const tone=new T.Color([0x365045,0x24403f,0x202e3a,0x46604b][i%4]);
    function point(t,offset) {
      const length=t*reach;
      return [cosine*length-sine*offset,t*lift+1.96*t*(1-t)-Math.abs(offset)*.64,sine*length+cosine*offset];
    }
    for(const side of [-1,1]) {
      const shade=tone.clone().multiplyScalar(side<0 ? .68 : 1);
      for(let j=0;j<segments;j++) {
        const t=j/segments, next=(j+1)/segments;
        const w=side*Math.sin(Math.PI*t)*.22;
        const end=side*Math.sin(Math.PI*next)*.27;
        const a=point(t,0),b=point(t+.032,w),c=point(next+.026,end),d=point(next,0);
        tri(a,b,c,shade); tri(a,c,d,shade);
      }
    }
  }
  const geom=new T.BufferGeometry();
  geom.setAttribute('position',new T.Float32BufferAttribute(points,3));
  geom.setAttribute('color',new T.Float32BufferAttribute(colors,3));
  geom.computeVertexNormals();
  return geom;
}

export function street(scene,environment) {
  let state=33;
  const rand=()=>((state=Math.imul(state,1664525)+1013904223>>>0)/4294967296);
  twilight(scene,environment);
  pavement(scene,rand);
  const obstacles=[];
  const solid=(x,z,hx,hz)=>obstacles.push({x,z,hx,hz});

  // Submit each repeated primitive as one instanced batch. Only nearby
  // details need to participate in the dynamic shadow map.
  const matte=new T.MeshLambertMaterial(), lit=new T.MeshBasicMaterial();
  const distant=new T.MeshBasicMaterial({fog:false});
  const batches=[];
  const temp=new T.Object3D();
  function batch(geometry,material=matte,cast=false) {
    const instances=[];
    batches.push({geometry,material,cast,instances});
    return (color,x,y,z,w,h,d,turn=0,tilt=0)=>{
      temp.position.set(x,y,z); temp.scale.set(w,h,d);
      if (typeof turn==='number') temp.rotation.set(0,turn,tilt,'YXZ');
      else temp.quaternion.copy(turn);
      temp.updateMatrix();
      instances.push({matrix:temp.matrix.clone(),color:new T.Color(color)});
    };
  }
  const cube=new T.BoxGeometry();
  const box=batch(cube,matte,true), block=batch(cube), light=batch(cube,lit);
  const skyBox=batch(cube,distant), bush=batch(new T.DodecahedronGeometry(),matte,true);
  const pole=batch(new T.CylinderGeometry(.82,1,1,8),matte,true);
  const wheel=batch(new T.CylinderGeometry(1,1,1,10));
  // Distant silhouettes stay outside the shadow frustum. A lighter leaf
  // mesh keeps them in the same two opaque draws at every viewing angle.
  const leaves=new T.MeshLambertMaterial({side:T.DoubleSide,vertexColors:true});
  const crown=batch(palmCrown(rand),leaves,true);
  const farCrown=batch(palmCrown(()=>.5,17,4),leaves);
  const farBush=batch(new T.IcosahedronGeometry());
  const up=new T.Vector3(0,1,0), axis=new T.Vector3(), rotation=new T.Quaternion();
  function rod(make,color,x,y,z,X,Y,Z,r) {
    axis.set(X-x,Y-y,Z-z);
    const dist=axis.length();
    rotation.setFromUnitVectors(up,axis.normalize());
    make(color,(x+X)/2,(y+Y)/2,(z+Z)/2,r,dist,r,rotation);
  }
  const ink=0x2d253c, trim=0x463249, clay=0x91454a, amber=0xffb455;

  // Painted layers of hills, a distant group of towers and thin streaks
  // of cloud. Keep these warm silhouettes outside the street's local fog.
  const backdrop=[], shades=[];
  function facet(tint,a,b,c) {
    backdrop.push(...a,...b,...c);
    const color=new T.Color(tint);
    for(let j=0;j<3;j++) shades.push(color.r,color.g,color.b);
  }
  for(let tier=0;tier<2;tier++) {
    const r=tier?46:66, tint=tier?0x995474:0xcb6e79;
    let last, first;
    for(let i=0;i<=96;i++) {
      const a=tau*i/96;
      const y=r*(.071+.04*Math.sin(5*a)+.028*Math.cos(9*a)+.038*rand()+(tier?0:.028));
      const p=i===96?first:[r*Math.cos(a),y,r*Math.sin(a)];
      if(i===0) first=p;
      else {
        const u=[p[0],-2,p[2]],v=[last[0],-2,last[2]];
        facet(tint,last,p,u); facet(tint,last,u,v);
      }
      last=p;
    }
  }
  for(let i=0;i<38;i++) {
    const z=rand()*47-28,x=-49-rand()*9;
    const w=1.4+rand()*2.1, h=3.8+rand()*3.2+Math.max(0,4.5-Math.abs(z-9)*.43);
    const tint=[0x894c72,0x985776,0xb06076,0xa75971][i%4];
    skyBox(tint,x,h/2,z,w,h,w);
    skyBox(tint,x,h+.24,z,w*.62,.48,w*.62);
    if(i%6===2) skyBox(tint,x,h+.85,z,.067,1.7,.067);
    for(let j=0;j<5;j++) skyBox(0xf4a580,x+w/2+.01,h*(.5+.09*j),z,.02,.05,w*.68);
  }
  for(let i=0;i<31;i++) {
    const a=rand()*tau,y=10+rand()*17,span=.048+rand()*.18;
    const point=(t,rise)=>[57*Math.cos(a+t*span),y+rise,57*Math.sin(a+t*span)];
    const tint=y<16?0xff987f:0xe285a2;
    facet(tint,point(-1,0),point(.14,.75),point(1,.12));
    facet(tint,point(-.5,.1),point(-.15,1.09),point(.5,.21));
  }
  const terrain=new T.BufferGeometry();
  terrain.setAttribute('position',new T.Float32BufferAttribute(backdrop,3));
  terrain.setAttribute('color',new T.Float32BufferAttribute(shades,3));
  scene.add(new T.Mesh(terrain,new T.MeshBasicMaterial({side:T.DoubleSide,vertexColors:true,fog:false})));
  // The road disappears over a crest between low rooflines.
  for (const dir of [-1,1]) for (let j=0;j<14;j++) {
    const height=.9+Math.sin(j*.86+dir)*.34;
    block(0x6b4866,dir*36,height*.5,j*2.6-16,3.7,height,2.71);
    block(0x533654,dir*36,height,j*2.6-16,4,.16,2.74);
  }
  block(0x594257,0,-.18,0,92,.3,59);
  block(0x494150,0,-.085,2,85,.15,7);

  // Sawtooth parapets, a recessed painted garage and the lantern-lit
  // entrance. The whole front of the house stays behind the walk boundary.
  function roof(x,y,z,length,depth,slope) {
    block(ink,x,y,z,length,.19,depth,0,slope);
    block(0xb16e56,x,y+.116,z,length+.055,.053,depth+.055,0,slope);
    block(clay,x,y-.11,z,length-.12,.058,depth-.1,0,slope);
  }
  function windowBay(x,y,z,w,h,side,panes) {
    const offset=t=>z+t*side;
    block(ink,x,y,offset(.051),w+.15,h+.16,.12);
    light(0xf49a60,x,y,offset(.114),w,h,.018);
    light(0xffce7b,x,y+h*.1,offset(.128),w-.02,h*.76,.014);
    for(let j=0;j<panes;j++) {
      const cx=x+w*((j+.5)/panes-.5);
      if(j) block(trim,cx-w/(2*panes),y,offset(.159),.049,h,.052);
      if(j===0 || j===panes-1) {
        const direction=j===0?-1:1;
        for(let k=0;k<4;k++) {
          light([0xde7650,0xec8a59][k%2],cx+direction*w/panes*(.44-.085*k),y,offset(.15),w/panes*.091,h,.018);
        }
      }
    }
    for(let j=0;j<4;j++) light(0xcf7252,x,y+h*(.27+.063*j),offset(.164),w,.021,.009);
    block(trim,x,y+h*.18,offset(.16),w+.05,.039,.038);
    block(0xc4856a,x,y-h*.5-.066,offset(.145),w+.26,.085,.25);
  }
  block(0xd8a282,-1.88,1.46,-10,7.84,2.92,6.4);
  block(0xe6ac8f,5.01,1.52,-10.39,6.55,3.04,6.7);
  for(let j=0;j<12;j++) {
    const x=-5.62+j*.65;
    block(0xc48d73,x,2.7,-9.93,.66,.64-.11*(x+1.82),6.22);
    const X=2.07+j*.52;
    block(0xe6ac8f,X,2.7,-10.41,.53,.68+.18*(X-5),6.66);
  }
  roof(-2.02,3.1,-9.91,8.61,7.37,-.054);
  roof(5.42,3.28,-10.02,6.89,7.48,.114);
  // Low clerestory above the garage. Cyan tubes tint the upper slats.
  const door=-1.33;
  block(0x2c2033,door,1.3,-6.725,5.81,2.6,.18);
  const planks=[0x564052,0x624655,0x684e5d,0x6e5262,0x705565,0x715768,0x6e5b70,0x656479,0x537387,0x458898];
  for(let i=0;i<10;i++) {
    block(planks[i],door,.121+i*.197,-6.61,5.55,.183,.076);
    block(ink,door,.022+i*.197,-6.603,5.55,.012,.08);
  }
  for(let j=0;j<7;j++) {
    const x=door+(j-3)*.793;
    block(0x514860,x,2.218,-6.605,.778,.446,.07);
    light(j===4 || j===0?0xf6a86e:0xffce82,x,2.225,-6.561,.684,.298,.03);
    block(ink,x,2.225,-6.54,.025,.30,.018);
  }
  for(const x of [door-1.39,door+1.39]) block(ink,x,1,-6.553,.021,1.962,.032);
  block(ink,door,.87,-6.513,.27,.051,.104);
  block(0x21566b,door,2.622,-6.553,5.76,.125,.18);
  light(0x68f8ff,door,2.622,-6.451,5.64,.056,.031);
  for(const x of [-4.48,1.83]) {
    for(let j=0;j<15;j++) block([0xa45e51,0xad6454,0x904948][j%3],x,.096+j*.195,-6.589,.46,.183,.41);
    block(ink,x,1.78,-6.348,.164,.56,.122);
    light(0xffd187,x,1.78,-6.278,.123,.36,.065);
  }
  // Project the number plate just beyond the face of the brick pier.
  const address=surface(512,196);
  address.fillStyle='#372338';address.fillRect(0,0,512,196);
  address.fillStyle='#ffdaa4'; address.font='600 153px Arial,sans-serif';
  address.textAlign='center';address.fillText('1438',256,152);
  const plaque=new T.Mesh(new T.PlaneGeometry(.94,.36),new T.MeshBasicMaterial({map:map(address)}));
  block(0x98554c,-5.267,1.78,-6.53,.976,.392,.48);
  plaque.position.set(-5.267,1.78,-6.288);scene.add(plaque);
  block(trim,3.06,1.22,-6.933,1.55,2.44,.27);
  block(0x23525b,2.88,1.17,-6.726,1.1,2.34,.16);
  for(let j=0;j<3;j++) light(0xffce7b,2.88,1.59+j*.26,-6.639,.76,.13,.02);
  light(0xffb566,3.64,1.23,-6.783,.27,2.22,.04);
  block(0xcc9964,3.27,1.12,-6.574,.047,.45,.058);
  windowBay(6.08,1.56,-7.04,3.78,1.54,1,5);
  for(let i=0;i<7;i++) block(0x7a4943,3.97+.105*i,1.55,-6.56,.048,3.1,.13);
  block(0x844650,7.41,2.09,-8.7,.91,4.18,1.08);
  block(ink,7.41,4.22,-8.7,1.08,.098,1.22);
  for (const index of [-1,1]) {
    const z=index<0?-8.54:10.46, face=-index;
    for(const x of pieces) {
      if(index<0&&x===0) continue;
      const h=2.7+rand()*.65,w=x===0?14:10.1;
      const color=[0x8c7e95,0xdd916e,0x8ba1a5,0xd3a189][Math.floor(rand()*4)];
      block(color,x,h/2,z-face*3,w,h,6);
      const peak=rand()>.5 ? .125 : -.079;
      for(const sign of [-1,1]) roof(x+sign*w*.25,h+.12,z-face*2.81,w*.5+.76,7,sign*peak);
      block(0x66434c,x+w*.36,h*.74,z-face*1.2,.71,h,.8);
      windowBay(x+w*.29,1.42,z,w*.29,1.32,face,4);
      windowBay(x-w*.29,1.46,z,w*.24,1.24,face,3);
      block(ink,x,1.09,z+face*.07,1.1,2.18,.16);
      block([0x3b5e63,0x865151][x%2===0?0:1],x,1.06,z+face*.16,.94,2.1,.046);
      light(0xffae6a,x,1.72,z+face*.19,.67,.31,.024);
      block(0xe3a263,x+.32,1.1,z+face*.25,.07,.09,.15);
      light(amber,x+.72,1.78,z+face*.199,.11,.31,.11);
      block(trim,x,2.32,z+face*.4,2,.13,.97);
    }
  }

  function palm(x,z,h,size,lean) {
    const bend=lean*.25;
    rod(pole,0x523445,x,0,z,x+bend,h*.49,z,.163*size);
    rod(pole,0x634051,x+bend,h*.49,z,x+lean,h,z,.126*size);
    bush(0x563040,x+lean,h-.22,z,.32*size,.58*size,.34*size);
    const top=Math.abs(x)>13 || z<-11 ? farCrown : crown;
    top(0xffffff,x+lean,h,z,size,size,size,rand()*tau);
    if(Math.abs(x)<8 && z>=-6.15 && z<=5.4) solid(x,z,.24,.24);
  }
  for(const p of [
    [-6.44,-3.6,7.45,.93,.48],[-6.98,-4.2,5.68,.89,-.43],[6.3,-3.86,7.34,1.05,-.55],
    [-5.6,-14.3,6.67,.98,-.5],[-3.4,-14.3,7.12,.93,.6],[4.5,-13.8,7.7,1.24,.3],
    [-12.5,-6.5,5.9,1.02,.76],[-15.9,-6.4,7.8,1.21,.39],[-18,-7,5.8,1,-.9],
    [-23.5,-4.2,8.1,1.22,.34],[-28,-6,9.4,1.22,.65],[-33,-5.8,8.3,1.08,.43],
    [9.73,-5,6.22,1,.8],[14.66,-5.6,8.4,.88,.56],[23.83,-4.55,6.7,1.29,-.75],
  ]) palm(...p);
  for(let x=-31;x<=30;x+=4.6) palm(x,7.65+rand()*1.69,5.5+rand()*3.91,.95+rand()*.38,rand()*1.4-.7);

  function foliage(x,y,z,r) {
    const color=[0x47664b,0x344442,0x25484a,0x637141][Math.floor(rand()*4)];
    const plant=Math.abs(x)>12 ? farBush : bush;
    plant(color,x,y,z,r,r*(.69+rand()*.48),r*.88,tau*rand());
  }
  for(let j=0;j<2;j++) {
    const x=j?6.29:-5.53,z=j?-5.45:-5.86,w=j?3.24:1.83;
    box(0xba8b7a,x,.185,z,w,.37,.95);
    box(0xe4af8e,x,.38,z,w+.06,.066,.99);
    box(0x4b353d,x,.426,z,w-.12,.03,.86);
    solid(x,z,w*.5+.03,.495);
    for(let k=0;k<11;k++) {
      const xx=x+(rand()-.5)*(w-.46),zz=z+rand()*.42-.21;
      foliage(xx,.63,zz,.29+rand()*.21);
      for(let n=0;n<3;n++) {
        bush(n%2?0xe44175:0xdf6568,xx+.13*rand(),.9+rand()*.074,zz,.084,.083,.073);
      }
    }
  }
  for(const [x,z] of [[-8.7,-5.8],[-14,8.6],[8.93,-4.13],[9.21,8.37],[-21,-5.27],[23,-5.52]]) {
    rod(pole,0x523239,x,0,z,x,2.21,z,.22);
    for(let i=0;i<7;i++) {
      const a=x+rand()*2.1-1.05, b=2+rand()*1.58, c=z+rand()*1.62-.81;
      rod(pole,0x513245,x,1.36,z,a,b,c,.076);
      foliage(a,b,c,.72+rand()*.63);
      bush(0x405943,a+.29,b+.63,c-.18,.74,.67,.73,2.4*i);
    }
  }
  for(const face of [-1,1]) {
    for(let j=0;j<12;j++) {
      const x=-31+5.61*j;
      if(Math.abs(x)<8) continue;
      for(let k=0;k<6;k++) foliage(x+rand()*2.5-.94,.53,face<0?-5.6:8.16,.51+rand()*.38);
    }
  }
  // Low redwood boundary fence, ornamental agaves and a post box.
  for(const x of [-8.3,8.4]) {
    for(let j=0;j<41;j++) block([0x744348,0x8d5546,0x9b624e][j%3],x,.69,-9.18+j*.146,.096,1.38,.135);
    box(0x613d43,x,1.39,-6.26,.13,.06,6.14);
  }
  for(const [x,z] of [[-5.23,-3.72],[5.67,-3.47],[7.08,-4.14],[-7.24,-3.42]]) {
    for(let i=0;i<11;i++) {
      const a=2.4*i;
      bush(i%2?0x3e7869:0x31585b,x+Math.cos(a)*.156,.2,z-Math.sin(a)*.156,
        .092,.31+rand()*.159,.064,a,-.78);
    }
  }
  box(ink,5.18,.526,-1.89,.104,1.05,.104);
  box(0x416173,5.18,1.12,-1.89,.33,.273,.486);
  box(ink,5.18,1.12,-1.638,.34,.282,.03);
  box(0xe46c52,5.37,1.28,-1.81,.03,.24,.04);
  box(0xe46c52,5.37,1.386,-1.89,.031,.078,.167);
  solid(5.18,-1.89,.19,.27);

  // Narrow halos are transparent quads, batched in one draw.
  const glow=surface(96,96);
  pool(glow,48,48,48,48,'#ffffffcc');
  const halo=batch(new T.PlaneGeometry(),new T.MeshBasicMaterial({
    map:map(glow),transparent:true,depthWrite:false,blending:T.AdditiveBlending,side:T.DoubleSide,
  }));
  halo(0x42caff,door,2.626,-6.41,8.34,1.07,1);
  for(const x of [-4.48,1.83]) halo(0xff9234,x,1.78,-6.225,1.54,1.78,1);
  for(const [x,z] of streetlights) {
    const sign=z>0?-1:1;
    pole(ink,x,2.43,z,.079,4.86,.079);
    pole(ink,x,.43,z,.14,.86,.14);
    rod(pole,ink,x,4.63,z,x,5.05,z+sign*.64,.049);
    rod(pole,ink,x,5.05,z+sign*.64,x,5.05,z+sign*1.31,.05);
    block(trim,x,5.01,z+sign*1.37,.37,.18,.66);
    light(0xffebad,x,4.91,z+sign*1.37,.313,.061,.55);
    halo(0xff963f,x,4.86,z+sign*1.37,2.3,2.22,1,Math.PI/2);
  }
  const wires=[];
  function cable(x,z,y,X,Z,Y,sag) {
    for(let i=0;i<16;i++) for(const t of [i/16,(i+1)/16]) {
      wires.push(x+(X-x)*t,y+(Y-y)*t-4*sag*t*(1-t),z+(Z-z)*t);
    }
  }
  for(const z of [-10,8.8]) {
    for(let j=0;j<5;j++) {
      const x=-31+j*15.7, h=7.28+.19*(j%2);
      pole(0x513241,x,h/2,z,.126,h,.126);
      block(ink,x,h-.43,z,.11,.129,1.96);
      for(const dz of [-.82,.82]) {
        block(ink,x,h-.29,z+dz,.128,.28,.139);
        if(j<4) cable(x,z+dz,h-.18,x+15.7,z+dz,7.29-.19*(j%2),.76);
      }
      if(z<0 && (j===1 || j===3)) cable(x,z,h-.42,x,8.8,h-.42,1.14);
    }
  }
  const lines=new T.BufferGeometry();
  lines.setAttribute('position',new T.Float32BufferAttribute(wires,3));
  scene.add(new T.LineSegments(lines,new T.LineBasicMaterial({color:ink})));

  const cabinGeometry=new T.BoxGeometry();
  const vertices=cabinGeometry.attributes.position;
  for(let i=0;i<vertices.count;i++) if(vertices.getY(i)>0) {
    vertices.setX(i,vertices.getX(i)*.7);
    vertices.setZ(i,vertices.getZ(i)*.82);
  }
  cabinGeometry.computeVertexNormals();
  const cabin=batch(cabinGeometry);
  function parked(x,z,paint) {
    box(ink,x,.29,z,3.69,.26,1.49);
    box(paint,x,.615,z,4.06,.535,1.69);
    cabin(0x272942,x-.17,1.14,z,2.72,.55,1.542);
    box(paint,x-.17,1.429,z,2.017,.085,1.334);
    for(const sign of [-1,1]) {
      rod(pole,paint,x-.25,1.43,z+sign*.65,x-.25,.87,z+sign*.78,.057);
      box(ink,x,.553,z+sign*.85,3.91,.056,.03);
      box(0xb5a596,x,.808,z+sign*.851,3.93,.032,.023);
      box(paint,x+.89,.939,z+sign*.915,.15,.1,.19);
      for (const dx of [-1.25,-.13]) box(ink,x+dx,.722,z+sign*.861,.19,.05,.035);
      box(0xad9b9a,x+sign*2.05,.404,z,.11,.134,1.65);
      box(ink,x+sign*2.038,.666,z,.071,.244,.798);
      for(let j=0;j<3;j++) box(0x72657a,x+sign*2.084,.578+j*.069,z,.022,.024,.757);
      box(0xc9ba91,x+sign*2.118,.384,z,.062,.16,.39);
      for(const side of [-1,1]) {
        const cx=x+sign*1.289,cz=z+side*.8;
        rod(wheel,ink,cx,.34,cz-.113,cx,.34,cz+.113,.34);
        rod(wheel,0xaf9a93,cx,.34,cz-.119,cx,.34,cz+.119,.188);
        light(sign>0?0xffd59c:0xd65254,x+sign*2.042,.692,z+side*.618,.047,.18,.31);
        rod(pole,paint,x-.17+sign*.935,1.44,z+side*.619,x-.17+sign*1.36,.87,z+side*.77,.071);
      }
    }
  }
  parked(-11,4.7,0x447380); parked(14,4.62,0xab8052); parked(-22,-.56,0x72536b);

  for(const {geometry,material,cast,instances} of batches) {
    const mesh=new T.InstancedMesh(geometry,material,instances.length);
    mesh.castShadow=cast;
    mesh.receiveShadow=material===matte;
    instances.forEach(({matrix,color},i)=>{
      mesh.setMatrixAt(i,matrix);
      mesh.setColorAt(i,color);
    });
    scene.add(mesh);
  }
  return obstacles;
}
