import * as T from '../../vendor/three/three.module.js';

const { sin, cos, PI, exp, sqrt, abs } = Math;
const mix = (a,b,t) => a + (b-a)*t;
const lerp = (a,b,t) => a.map((x,i) => mix(x,b[i],t));
const smooth = (a,b,x) => {
  const t = Math.min(1, Math.max(0, (x-a)/(b-a)));
  return t*t*(3-2*t);
};
const bell = (x,k) => exp(-x*x/(k*k));
const material = (color, roughness, metalness = 0, options = {}) =>
  new T.MeshStandardMaterial({color, roughness, metalness, side:T.DoubleSide, ...options});

// Build an indexed sheet, preserving a lattice of vertices for local dents.
// Parameter seams between two sheets are independent, even on adjacent doors.
function sheet(nx,ny,point,flip = false) {
  const pos = [], uv = [], triangles = [];
  for (let j=0;j<=ny;j++) {
    for (let i=0;i<=nx;i++) {
      const u = i/nx, v = j/ny;
      pos.push(...point(u,v));
      uv.push(u,v);
      if (i===nx || j===ny) continue;
      const a = j*(nx+1)+i, b = a+1, c = a+nx+1, d = c+1;
      if (flip) triangles.push(a,c,b, b,c,d);
      else triangles.push(a,b,c, b,d,c);
    }
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute('position',new T.Float32BufferAttribute(pos,3));
  geo.setAttribute('uv',new T.Float32BufferAttribute(uv,2));
  geo.setIndex(triangles);
  geo.computeVertexNormals();
  return geo;
}

// Batch decorative details within a single damage zone and finish. The
// resulting meshes use world-space vertices and have no shared buffers.
function combine(geometries) {
  if (geometries.length===1) return geometries[0];
  const merged = new T.BufferGeometry(), indices = [];
  for (const key of ['position','normal','uv']) {
    const n = geometries[0].attributes[key].itemSize;
    const data = new Float32Array(geometries.reduce((a,g)=>a+g.attributes[key].array.length,0));
    let start = 0;
    for (const g of geometries) {
      const src = g.attributes[key].array;
      data.set(src,start);
      start += src.length;
    }
    merged.setAttribute(key,new T.BufferAttribute(data,n));
  }
  let offset = 0;
  for (const g of geometries) {
    const n = g.attributes.position.count;
    if (g.index) for (const i of g.index.array) indices.push(offset+i);
    else for (let i=0;i<n;i++) indices.push(offset+i);
    offset += n;
  }
  merged.setIndex(indices);
  return merged;
}

// A stamped, two-tone sunset plate. Use a small pixel alphabet so the
// graphic is the same with or without a browser's font collection.
function plateTexture() {
  const letters = {
    A:[14,17,17,31,17,17,17], F:[31,16,16,30,16,16,16], T:[31,4,4,4,4,4,4],
    R:[30,17,17,30,20,18,17], H:[17,17,17,31,17,17,17], S:[15,16,16,14,1,1,30],
  };
  const data = new Uint8Array(256*128*4);
  for (let y=0;y<128;y++) for (let x=0;x<256;x++) {
    const i = (y*256+x)*4;
    let col = y>115 ? 0xff6335 : y>109 ? 0xffae37 : y>103 ? 0xffd558 : 0xfaf2d5;
    if (x<5 || x>250 || y<5 || y>122) col = 0x172038;
    const c = Math.floor((x-23)/30), row = Math.floor((92-y)/10), k = Math.floor((x-23-30*c)/5);
    if (k<5 && letters['AFTRHRS'[c]]?.[row] & (16>>k)) col = 0x112747;
    data[i]=col>>16; data[i+1]=col>>8; data[i+2]=col; data[i+3]=255;
  }
  const tex = new T.DataTexture(data,256,128);
  tex.colorSpace = T.SRGBColorSpace;
  tex.magFilter = T.LinearFilter;
  tex.minFilter = T.LinearMipMapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

export function car(scene) {
  const paint = new T.MeshPhysicalMaterial({
    color:0xcd071d, roughness:.235, metalness:.36, clearcoat:.97, clearcoatRoughness:.13,
    side:T.DoubleSide, envMapIntensity:.93,
  });
  const trim = material(0x161922,.34,.24);
  const rubber = material(0x111117,.78);
  const black = material(0x070910,.58);
  const chrome = material(0xe2e7ef,.2,.79);
  const alloy = material(0xced0d2,.31,.67);
  const graphite = material(0x353540,.34,.56);
  const oxblood = material(0x690e1b,.5,.18);
  const leather = material(0xbc6938,.62);
  const upholstery = material(0x753e28,.73);
  const ivory = material(0xffedc8,.24,.34,{emissive:0xffdfb3,emissiveIntensity:.57});
  const amber = material(0xff7e13,.28,.26,{emissive:0xff5504,emissiveIntensity:.5});
  const ruby = material(0xc70d1c,.24,.26,{emissive:0xff0010,emissiveIntensity:.32});
  const glass = material(0x192635,.145,.31,{
    transparent:true, opacity:.72, depthWrite:false, envMapIntensity:1.38, forceSinglePass:true,
  });
  // The distant sky is drawn by a shader, outside the lighting probe.
  // Reflect its sunset gradient in the safety glass, strongest at grazing angles.
  glass.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>',`
      vec3 toEye = normalize(vViewPosition);
      vec3 ray = inverseTransformDirection(reflect(-toEye,normal),viewMatrix);
      float glancing = pow(1.-clamp(abs(dot(toEye,normal)),0.,1.),3.);
      vec3 dusk = mix(vec3(1.,.40,.25),vec3(.19,.20,.51),smoothstep(.05,.78,ray.y));
      outgoingLight += dusk * (.115+.36*glancing) * smoothstep(-.025,.16,ray.y);
      diffuseColor.a += .21 * glancing;
      #include <opaque_fragment>
    `);
  };
  const parts = [], batches = new Map();
  function group(name,kind='metal',value=100) {
    const root = new T.Group();
    root.name = name;
    scene.add(root);
    batches.set(root,new Map());
    if (kind) parts.push({root,name,kind,value});
    return root;
  }
  const inside = group('Interior',null);
  function add(root,m,g) {
    const batch = batches.get(root);
    if (!batch.has(m)) batch.set(m,[]);
    batch.get(m).push(g);
  }
  function patch(root,m,nx,ny,fn,flip) { add(root,m,sheet(nx,ny,fn,flip)); }
  function box(root,m,p,size,rz=0,ry=0) {
    const seg = root===inside ? [1,1,1] : size.map(d=>Math.ceil(d/.095));
    const g = new T.BoxGeometry(...size,...seg);
    if (rz) g.rotateZ(rz);
    if (ry) g.rotateY(ry);
    add(root,m,g.translate(...p));
  }
  // Round the bolsters and instrument binnacle with an analytic fillet.
  function pad(m,p,size,r,rz=0) {
    const g = new T.BoxGeometry(...size,5,5,5);
    const {position,normal} = g.attributes;
    const d = new T.Vector3(), base = new T.Vector3();
    for (let i=0;i<position.count;i++) {
      d.fromBufferAttribute(position,i);
      for (let j=0;j<3;j++) {
        const x = d.getComponent(j), edge = size[j]/2;
        base.setComponent(j,Math.sign(x)*(edge-r));
        d.setComponent(j,Math.sign(x)*Math.round((abs(x)/edge-.2)*2.5));
      }
      d.normalize();
      normal.setXYZ(i,d.x,d.y,d.z);
      base.addScaledVector(d,r);
      position.setXYZ(i,base.x,base.y,base.z);
    }
    add(inside,m,g.rotateZ(rz).translate(...p));
  }
  function pipe(root,m,r,points,n=points.length-1) {
    const pts = points.map(p=>new T.Vector3(...p));
    const path = pts.length===2 ? new T.LineCurve3(...pts) : new T.CatmullRomCurve3(pts);
    add(root,m,new T.TubeGeometry(path,n,r,6,false));
  }
  function line(root,m,r,n,fn) {
    pipe(root,m,r,Array.from({length:n+1},(_,i)=>fn(i/n)));
  }
  function disc(root,m,p,r,d,axis='z',n=28) {
    const g = new T.CylinderGeometry(r,r,d,n);
    if (axis==='z') g.rotateX(PI/2);
    if (axis==='x') g.rotateZ(PI/2);
    add(root,m,g.translate(...p));
  }
  function ring(root,m,p,r,d,axis='z',n=36) {
    const g = new T.TorusGeometry(r,d,6,n);
    if (axis==='x') g.rotateY(PI/2);
    add(root,m,g.translate(...p));
  }

  const hood = group('Hood','metal',200), deck = group('Deck lid','metal',150);
  const roof = group('Targa roof','metal',175);
  const front = group('Front bumper','metal',150), back = group('Rear bumper','metal',150);
  const frontGlass = group('Windshield','glass',250);
  frontGlass.userData.focusRadius = .14;
  const rearGlass = group('Rear windshield','glass',225);

  // Body stations. The wheel shoulders rise above the hood, while the
  // centre of the nose leads the outer corners and the sides tuck inward.
  const nose = 2.20, tail = -2.19, cowl = .68, hatch = -1.83;
  const W = .72, frontAxle = 1.365, rearAxle = -1.38;
  const hump = x => bell(x-frontAxle,.52) + .77*bell(x-rearAxle,.52);
  const width = x => .895 + .057*hump(x) - .046*smooth(1.8,2.24,abs(x));
  const height = x => .785 - .024*x - .117*smooth(1.12,2.34,x) - .038*smooth(1.81,2.27,-x);
  const camber = (x,z) => height(x) + .021*(1-z*z/(W*W));
  const sweep = (x,z) => x - .14*smooth(1.69,nose,x)*(z/.91)**6
    + .065*smooth(1.89,-tail,-x)*(z/.91)**6;
  const arch = x => {
    const d = Math.min(abs(x-frontAxle),abs(x-rearAxle));
    return .168 + .174*smooth(.404,.379,d) + sqrt(Math.max(0,.378**2-d*d));
  };
  const crown = (x,z) => camber(x,z) + .035*smooth(.70,1.08,x)*smooth(2.1,1.6,x)
    * smooth(.41,.304,abs(z)+.032*(x-1.1));
  function bonnet(u,v) {
    const x = mix(cowl,nose,u), z = mix(-W,W,v);
    return [sweep(x,z),crown(x,z),z];
  }
  patch(hood,paint,40,44,bonnet,true);
  patch(deck,paint,12,40,(u,v)=>{
    const x = mix(tail,hatch,u), z = mix(-W,W,v);
    return [sweep(x,z),camber(x,z),z];
  },true);

  // Body sides run from the edge of the hood down to the wheel openings.
  // Each row is a bright rolled shoulder, a taut door skin or a lower bevel.
  function side(x,j,s) {
    const w = width(x), y = height(x), base = arch(x), lift = .083*hump(x);
    const shoulder = y+lift-.06;
    const section = [
      [W,y], [W+.025,y+.002+.35*lift], [w-.095,y+.008+.93*lift],
      [w-.063,y+.009+lift], [w-.033,y+.002+lift], [w-.013,y-.018+lift],
      [w-.005,shoulder], [w, mix(shoulder,base,.17)], [w-.004,mix(shoulder,base,.38)],
      [w-.012,mix(shoulder,base,.6)], [w-.018,mix(shoulder,base,.8)],
      [w-.029,mix(shoulder,base,.94)], [w-.044,base],
    ];
    const [z,h] = section[j];
    return [sweep(x,z),h,z*s];
  }
  const widths = x => width(x)-.01;
  function molding(root,s,a,b) {
    const n = Math.max(4,Math.ceil((b-a)/.035));
    patch(root,trim,n,2,(u,v)=>{
      const x = mix(a,b,u), z = widths(x)+.013+.005*sin(PI*v);
      return [sweep(x,z),.399+.039*v,s*z];
    },s<0);
    line(root,graphite,.003,n,u=>{
      const x = mix(a,b,u), z = widths(x)+.017;
      return [sweep(x,z),.433,s*z];
    });
  }
  function flank(root,s,a,b) {
    const steps = Math.ceil((b-a)/.024);
    patch(root,paint,steps,12,(u,v)=>side(mix(a,b,u),Math.round(12*v),s),s>0);
    line(root,oxblood,.004,30,u=>side(mix(a,b,u),0,s));
    for (const axle of [frontAxle,rearAxle]) {
      if (axle<a || axle>b) continue;
      // Roll the exposed edge back into the wheel well.
      const lip = t => side(axle+.402*(2*t-1),12,s);
      patch(root,oxblood,60,2,(u,v)=>{
        const p = lip(u);
        p[2] -= s*.15*v;
        return p;
      },s>0);
      patch(inside,black,60,1,(u,v)=>{
        const p = lip(u);
        p[2] = s*mix(abs(p[2])-.145,.572,v);
        return p;
      },s>0);
      line(root,paint,.012,60,lip);
      molding(root,s,a,axle-.38);
      molding(root,s,axle+.38,b);
    }
  }

  for (const s of [-1,1]) {
    const which = s<0 ? 'Left' : 'Right';
    const wing = group(which+' front fender','metal',125);
    const quarter = group(which+' rear fender','metal',125);
    const door = group(which+' door','metal',175);
    flank(wing,s,cowl,nose);
    flank(quarter,s,tail,-.81);
    flank(door,s,-.81,cowl);
    molding(door,s,-.81,cowl);
    for (const x of [-.81,cowl]) {
      pipe(door,black,.0045,Array.from({length:13},(_,j)=>side(x,j,s)));
    }
    line(door,trim,.023,38,u=>side(mix(-.975,.96,u),12,s));
    box(door,trim,[-.628,.685,s*(width(-.628)+.003)],[.196,.052,.027]);
    box(door,alloy,[-.628,.691,s*(width(-.628)+.018)],[.146,.017,.011]);
    // Raked brake cooling gills behind the front axle.
    for (let j=0;j<3;j++) {
      const x = .762+.064*j;
      const vent = (u,v,d)=>{
        const q = x+.055*v+.035*(u-.5);
        return [q,.48+.161*v,s*(width(q)+d)];
      };
      patch(wing,black,4,5,(u,v)=>vent(u,v,.003),s<0);
      patch(wing,graphite,1,5,(u,v)=>vent(u*.16,v,.005),s<0);
    }
    for (const [root,x,lens] of [[wing,1.945,amber],[quarter,-1.984,ruby]]) {
      patch(root,lens,6,2,(u,v)=>{
        const q = x+.146*(u-.5);
        return [sweep(q,width(q)),.49+.036*v,s*(width(q)+.011)];
      },s<0);
    }

    // Slotted extractor panels on the hood and a fine panel gap.
    for (let j=0;j<7;j++) {
      const x = .90 + j*.041;
      patch(hood,trim,2,6,(u,v)=>{
        const z = s*(.427+.162*v), q = x+.024*u+.023*v;
        return [q,crown(q,z)+.004+.003*sin(PI*u),z];
      },s>0);
    }
    line(hood,trim,.004,36,t=>bonnet(t,(s+1)/2));
  }

  // Fascias conform to the swept ends of the loft. The light lenses, their
  // reflectors and all grille bars share this curvature.
  function fascia(root,m,end,left,right,bottom,top,depth,nu=16,nv=4) {
    const e = Math.sign(end);
    const surface = (u,v)=>{
      const z = mix(left,right,u), y = mix(bottom,top,v);
      return [sweep(end,z)+e*depth, y, z];
    };
    patch(root,m,nu,nv,surface,e>0);
    return surface;
  }
  for (const [root,x] of [[front,nose],[back,tail]]) {
    const edge = Array.from({length:13},(_,j)=>side(x,j,1));
    // Reuse the exact fender and hood vertices at the rolled corners.
    const cols = [], centre = x>0?44:40;
    for (let i=6;i>0;i--) cols.push([edge[i][1],-edge[i][2]]);
    for (let i=0;i<=centre;i++) {
      const z = mix(-W,W,i/centre);
      cols.push([camber(x,z),z]);
    }
    for (let i=1;i<=6;i++) cols.push([edge[i][1],edge[i][2]]);
    patch(root,paint,cols.length-1,6,(u,v)=>{
      const [y,w] = cols[Math.round(u*(cols.length-1))];
      const p = edge[12-Math.round(v*6)], z = w*p[2]/edge[6][2];
      return [sweep(x,z),mix(p[1],y,v**6),z];
    },x>0);
    // Rub strip, body-coloured impact bar and black air dam.
    const e = Math.sign(x);
    const bumper = [[.424,.004],[.421,.058],[.402,.09],[.363,.094],[.310,.079],[.286,.03],[.282,0]];
    patch(root,paint,54,6,(u,v)=>{
      const [y,d] = bumper[Math.round(v*6)], z = (2*u-1)*(width(x)-.021);
      return [sweep(x,z)+e*d*(1-(2*u-1)**10), y, z];
    },x<0);
    patch(root,trim,56,3,(u,v)=>{
      const z = (2*u-1)*(width(x)+.003);
      const d = (.079-.012*v)*(1-(2*u-1)**12);
      return [sweep(x,z)+e*d,.399+.039*v,z];
    },x>0);
    fascia(root,black,x,-.693,.693,.195,.273,.009,32,2);
    const lip = [[.168,-.015],[.18,.035],[.151,.062],[.13,.054],[.128,-.047]];
    const airDam = (u,v)=>{
      const [y,d] = lip[Math.round(v*4)], z = (2*u-1)*(width(x)-.044);
      return [sweep(x,z)+e*d, y, z];
    };
    patch(root,trim,50,4,airDam,x<0);
    for (const side of [0,1]) {
      patch(root,trim,5,4,(u,v)=>{
        const p = airDam(side,v);
        const a = side===0?-1:1;
        const q = mix(x,x-e*.275,u);
        const z = width(q)-.044;
        const t = smooth(0,.72,u);
        return [mix(p[0]-e*.082*u,sweep(q,z),t), mix(p[1],.166-.014*v,t),a*z];
      },e*(2*side-1)>0);
    }
  }
  fascia(front,black,nose,-.802,.802,.452,.606,.008,56);
  for (let j=0;j<5;j++) fascia(front,graphite,nose,-.267,.267,.462+j*.028,.472+j*.028,.019,16,1);
  for (let j=-6;j<=6;j++) box(front,graphite,[2.221,.233,.089*j],[.03,.074,.012]);
  fascia(back,trim,tail,-.823,.823,.463,.731,.012,48,6);
  for (const s of [-1,1]) {
    const head = group((s>0?'Right':'Left')+' headlights','lamp',150);
    const tailLight = group((s>0?'Right':'Left')+' tail lights','lamp',125);
    const lamp = (m,a,b,y,h,d,nu=10,nv=2) =>
      fascia(head,m,nose,s>0?a:-b,s>0?b:-a,y,y+h,d,nu,nv);
    // One curved lens per light cluster. The recessed socket and the lower
    // marker stay with the bumper when the main lens breaks.
    head.userData.glassSurface = lamp(trim,.273,.816,.444,.169,.021,36);
    fascia(front,black,nose,s>0 ? .273 : -.816,s>0 ? .816 : -.273,.444,.613,.011,36,2);
    for (const z of [.293,.509]) {
      lamp(chrome,z,z+.206,.461,.137,.028);
      lamp(ivory,z+.009,z+.197,.472,.115,.032);
      for (let j=0;j<4;j++) lamp(alloy,z+.01,z+.196,.486+.026*j,.003,.034,9,1);
    }
    lamp(amber,.725,.804,.466,.128,.033);
    fascia(front,amber,nose,s>0 ? .581 : -.765,s>0 ? .765 : -.581,.227,.279,.028,10,2);
    for (let j=0;j<3;j++) {
      const z = .743+.021*j;
      lamp(chrome,z,z+.002,.467,.121,.035,1,3);
    }
    const rear = (m,a,b,y,h,d,nu=12) =>
      fascia(tailLight,m,tail,s>0?a:-b,s>0?b:-a,y,y+h,d,nu,3);
    tailLight.userData.glassSurface = rear(black,.257,.804,.488,.216,.021,36);
    fascia(back,black,tail,s>0 ? .257 : -.804,s>0 ? .804 : -.257,.488,.704,.013,36,3);
    for (let j=0;j<3;j++) {
      const z = .268+.177*j;
      rear(ruby,z,z+.162,.502,.123,.028);
      rear(j===0?ivory:j===2?amber:ruby,z,z+.162,.634,.054,.028);
      for (let k=0;k<3;k++) rear(oxblood,z,z+.162,.531+k*.033,.006,.032);
    }
    for (const z of [.516,.625]) {
      disc(back,chrome,[-2.232,.19,z*s],.051,.116,'x');
      disc(back,black,[-2.292,.19,z*s],.043,.003,'x');
    }
  }

  // Raised rear spoiler on two feet, number plate and four retaining bolts.
  for (const s of [-1,1]) box(deck,trim,[-2.068,.838,.565*s],[.112,.087,.043]);
  const wing = (u,v)=>{
    const z = (2*v-1)*.873;
    return [-2.225+.194*u+.048*z*z,.91-.035*u-.025*z*z+.012*sin(PI*u),z];
  };
  patch(deck,paint,10,44,wing,true);
  patch(deck,trim,8,36,(u,v)=>{
    const p = wing(u,v);
    p[1] -= .017;
    return p;
  });
  for (const v of [0,1]) line(deck,paint,.012,8,t=>wing(t,v));
  line(deck,trim,.015,36,t=>{
    const z = .873*(2*t-1);
    return [-2.223+.048*z*z,.899-.025*z*z,z];
  });
  box(back,black,[-2.22,.598,0],[.041,.245,.447]);
  const plate = material(0xffffff,.39,.17,{map:plateTexture()});
  patch(back,plate,16,8,(u,v)=>[-2.243,.498+.203*v,.407*(u-.5)]);
  for (const z of [-.182,.182]) for (const y of [.515,.684]) disc(back,chrome,[-2.247,y,z],.008,.009,'x',8);

  // The glazed cabin shares exact edges with the shoulder and roof. Frames
  // are separate from the panes so a shattered window leaves a real opening.
  const A = -.047, B = -.855, C = -.93, rim = .589;
  function top(x,v) {
    const bow = 1-v*v;
    return [x+.032*bow*(2*(x-C)/(A-C)-1),1.196+.051*bow,rim*v];
  }
  function screen(x,q,u,v) {
    const k = 2*u-1, z = W*k;
    const p = lerp([x,camber(x,z),z],top(q,k),v);
    p[0] += Math.sign(x)*.036*sin(PI*v)*(1-k*k);
    p[1] += .019*sin(PI*v)*(1-k*k);
    return p;
  }
  for (const [pane,x,q] of [[frontGlass,cowl,A],[rearGlass,hatch,C]]) {
    const surface = (u,v)=>screen(x,q,u,v);
    pane.userData.glassSurface = surface;
    patch(pane,glass,38,19,surface,x>0);
    line(x>0?hood:deck,trim,.021,36,t=>surface(t,0));
    line(roof,trim,.024,36,t=>surface(t,1));
    for (const side of [0,1]) {
      line(roof,trim,.042,12,t=>surface(side,t));
      line(roof,paint,.033,12,t=>{
        const p = surface(side,t);
        p[2] += (2*side-1)*.022;
        p[1] += .014;
        return p;
      });
    }
  }
  patch(roof,trim,24,32,(u,v)=>top(mix(C,A,u),2*v-1),true);
  for (const u of [A,C]) {
    const sign = u===A ? -1 : 1;
    patch(roof,paint,5,36,(t,v)=>{
      const p = top(u+sign*t*(sign<0?.087:.154),2*v-1);
      p[1] += .014+.007*sin(PI*t);
      return p;
    },sign>0);
  }
  for (const s of [-1,1]) {
    const which = s<0?'Left':'Right';
    const sideWindow = group(which+' side window','glass',175);
    const quarterLight = group(which+' quarter window','glass',100);
    for (const [pane,a,b,c,d] of [[sideWindow,-.81,cowl,B,A],[quarterLight,hatch,-.81,C,B]]) {
      const surface = (u,v)=>{
        const x = mix(a,b,u);
        const p = lerp([x,height(x),s*W],top(mix(c,d,u),s),v);
        p[2] += s*.021*sin(PI*v)*sin(PI*u);
        return p;
      };
      pane.userData.glassSurface = surface;
      patch(pane,glass,28,14,surface,s<0);
      line(roof,trim,.022,32,t=>surface(t,0));
      line(roof,paint,.026,32,t=>surface(t,1));
    }
    const pillar = t=>lerp([-.81,height(-.81),s*W],top(B,s),t);
    line(roof,trim,.065,14,pillar);
    line(roof,paint,.057,14,t=>{
      const p = pillar(t);
      p[2] += .022*s;
      return p;
    });

    for (const x of [A,C]) {
      const p = top(x,s);
      p[1] += .008;
      p[2] += .014*s;
      add(roof,paint,new T.SphereGeometry(.039,12,8).translate(...p));
    }
    const mirror = group(which+' mirror','metal',75);
    pipe(mirror,trim,.029,[[.479,.804,.735*s],[.45,.812,.866*s],[.443,.862,.933*s]]);
    // The housing rolls over a black retaining ring around the silvered face.
    const mirrorSurface = (m,slices)=>{
      patch(mirror,m,20,slices.length-1,(u,v)=>{
        const [x,r] = slices[Math.round(v*(slices.length-1))];
        return [x,.862+r*.072*sin(2*PI*u),s*(.955+r*.13*cos(2*PI*u))];
      },s<0);
    };
    mirrorSurface(paint,[[.543,0],[.532,.39],[.502,.71],[.451,.962],[.411,1],[.373,.965],[.355,.93]]);
    mirrorSurface(trim,[[.355,.93],[.339,.929],[.331,.891],[.331,.81]]);
    mirrorSurface(chrome,[[.332,.816],[.326,.49],[.325,0]]);
  }
  // Wiper arms sit just above the glass, attached to the cowl.
  for (const side of [.076,.535]) {
    const blade = t=>{
      const p = screen(cowl,A,side+t*.371,.094+.052*t);
      p[1] += .013;
      return p;
    };
    line(hood,trim,.009,12,blade);
    pipe(hood,black,.008,[screen(cowl,A,side+.047,0),blade(.53)]);
  }

  // Recessed alloy wheels. Sweep a curved tyre cross section with three
  // circumferential tread grooves and an embossed sidewall around each rim.
  function wheel(x,s) {
    const root = group((s<0?'Left':'Right')+(x>0?' front tire':' rear tire'),'tire',125);
    const cy = .337;
    const hub = (z,a=0,r=0)=>[x+r*cos(a),cy+r*sin(a),s*z];
    function turn(m,curve) {
      patch(root,m,48,curve.length-1,(u,v)=>{
        const [z,r] = curve[Math.round(v*(curve.length-1))];
        return hub(z,u*PI*2,r);
      },s<0);
    }
    turn(rubber,[
      [.665,.208],[.65,.26],[.655,.298],[.68,.328],[.699,.336],
      [.732,.336],[.734,.327],[.742,.327],[.744,.336],
      [.779,.336],[.781,.327],[.789,.327],[.791,.336],
      [.829,.336],[.831,.327],[.839,.327],[.841,.336],
      [.877,.336],[.901,.328],[.911,.308],[.918,.281],[.914,.241],[.909,.216],
    ]);
    for (let i=0;i<48;i++) {
      const a = i*PI/24;
      patch(root,black,1,4,(u,v)=>hub(.689+.206*v,a+.013*u+.041*abs(v-.5),.337-.006*abs(2*v-1)**6),s<0);
    }
    for (const r of [.252,.288,.302]) ring(root,rubber,hub(.916),r,.0035,'z',28);
    turn(chrome,[[.909,.221],[.922,.219],[.922,.207],[.915,.199],[.891,.195],[.858,.183]]);
    disc(root,graphite,hub(.828),.204,.054);
    disc(root,alloy,hub(.86),.153,.008);
    disc(root,graphite,hub(.868),.128,.012);
    box(root,paint,hub(.881,PI,.139),[.05,.123,.028]);
    for (let j=0;j<5;j++) {
      const a = PI*.5 + j*PI*.4;
      // Faceted swept spokes with a bright chamfer along either side.
      patch(root,alloy,6,5,(u,v)=>{
        const r = mix(.042,.207,u);
        return hub(.906+.014*(1-u)-.018*(2*v-1)**4,
          a+.226*u+(v-.5)*(.95-.67*u),r);
      },s<0);
      disc(root,black,hub(.925,a,.045),.013,.007,'z',10);
      disc(root,chrome,hub(.932,a,.045),.008,.009,'z',6);
    }
    disc(root,alloy,hub(.914),.067,.021);
    disc(root,trim,hub(.926),.029,.012);
    disc(root,paint,hub(.934),.018,.008);
    ring(root,chrome,hub(.925),.065,.005);
    // Wheel wells and suspension behind the exposed opening.
    disc(inside,black,hub(.612),.364,.045);
    disc(inside,black,hub(.661),.224,.088);
  }
  for (const s of [-1,1]) {
    wheel(frontAxle,s);
    wheel(rearAxle,s);
  }

  // Continuous dark underbody and inner liners stay behind damaged panels.
  box(inside,black,[0,.248,0],[4.23,.168,1.27]);
  for (const x of [1.375,-1.365]) box(inside,black,[x,.488,0],[1.27,.275,1.19]);
  box(inside,black,[0,.236,0],[1.97,.123,1.68]);
  box(inside,trim,[-1.276,.735,0],[1.078,.09,1.35]);
  for (const s of [-1,1]) {
    box(inside,trim,[-.071,.545,.703*s],[1.5,.443,.061]);
    box(inside,upholstery,[-.073,.6,.666*s],[1.21,.142,.042]);
    box(inside,trim,[-.181,.526,.621*s],[.495,.064,.096]);
    // Bolstered leather sport seats and stitched centre inserts.
    const z = .353*s;
    pad(leather,[-.193,.4,z],[.543,.128,.445],.036,-.074);
    pad(leather,[-.494,.675,z],[.148,.563,.419],.044,.229);
    for (let j=0;j<6;j++) {
      const y = .504+.074*j;
      box(inside,upholstery,[-.41-.23*(y-.675),y,z],[.028,.068,.289],.229);
    }
    for (const side of [-1,1]) {
      const q = z+side*.184;
      pad(leather,[-.432,.676,q],[.176,.529,.085],.041,.229);
      pipe(inside,leather,.039,[[-.421,.474,q],[.027,.459,q]]);
      pipe(inside,upholstery,.005,[[-.289,.44,q],[-.413,.939,q]]);
      disc(inside,chrome,[-.565,.958,z+side*.088],.012,.103,'y',8);
    }
    pad(leather,[-.584,1.043,z],[.128,.147,.308],.042,.13);
    pad(upholstery,[-.521,1.041,z],[.017,.091,.216],.008,.13);
  }
  // Dash, instrument binnacle, three-spoke wheel and transmission tunnel.
  pad(trim,[.496,.63,0],[.317,.23,1.39],.049);
  box(inside,graphite,[.334,.641,0],[.052,.119,1.28],-.12);
  pad(black,[.349,.713,-.356],[.176,.162,.49],.047);
  for (const z of [-.479,-.35,-.222]) {
    disc(inside,graphite,[.254,.714,z],.06,.022,'x');
    disc(inside,black,[.239,.714,z],.05,.016,'x');
    ring(inside,alloy,[.23,.714,z],.051,.003,'x',18);
    pipe(inside,amber,.004,[[.226,.714,z],[.226,.744,z+.016]]);
  }
  const wheelCenter = [.132,.709,-.354];
  pipe(inside,trim,.043,[[.352,.558,-.354],wheelCenter]);
  ring(inside,black,wheelCenter,.171,.019,'x');
  for (const a of [-PI/2,.22,PI-.22]) {
    pipe(inside,graphite,.018,[wheelCenter,[.132,.709+.171*sin(a),-.354+.171*cos(a)]]);
  }
  disc(inside,trim,wheelCenter,.062,.064,'x');
  box(inside,trim,[.022,.423,0],[.82,.205,.19]);
  box(inside,graphite,[.054,.532,0],[.18,.024,.146]);
  pipe(inside,chrome,.014,[[.058,.539,0],[.028,.667,0]]);
  disc(inside,black,[.028,.672,0],.035,.058,'y',12);
  box(inside,trim,[.40,1.06,0],[.035,.075,.199]);
  pipe(inside,trim,.008,[[.40,1.074,0],[.10,1.188,0]]);

  for (const [root,batch] of batches) {
    for (const [m,geometries] of batch) {
      // Damage turns on vertex colours per struck panel. Do not let that
      // shader switch affect other panels sharing the original finish.
      const mesh = new T.Mesh(combine(geometries),m===glass ? m : m.clone());
      mesh.castShadow = mesh.receiveShadow = m!==glass;
      root.add(mesh);
    }
  }
  // Ground contact still reads when dynamic shadow maps are disabled.
  const shade = new Uint8Array(256*128*4);
  for (let j=0;j<128;j++) for (let i=0;i<256;i++) {
    const x = (i-127.5)*.022, z = abs(j-63.5)*.022;
    const dx = Math.min(abs(x-frontAxle),abs(x-rearAxle));
    const ambient = exp(-((x/2.1)**6+(z/.844)**6));
    const tires = bell(dx,.279)*bell(z-.79,.182);
    const k = (j*256+i)*4;
    shade[k] = 6; shade[k+1] = 4; shade[k+2] = 12;
    shade[k+3] = 255*Math.min(.91,.66*ambient+.64*tires);
  }
  const map = new T.DataTexture(shade,256,128);
  map.magFilter = map.minFilter = T.LinearFilter;
  map.needsUpdate = true;
  inside.add(new T.Mesh(new T.PlaneGeometry(5.632,2.816).rotateX(-PI/2).translate(0,.002,0),
    new T.MeshBasicMaterial({map,transparent:true,depthWrite:false})));
  return parts;
}
