import * as T from '../../vendor/three/three.module.js';

// Skin vertices are shared within each connected patch. The rim and open
// cracks use the same positions with flat normals from screen derivatives.
const vertexShader = `
  varying vec3 vPoint, vNormal;
  void main(){
    vPoint = (modelMatrix * vec4(position,1.)).xyz;
    vNormal = mat3(modelMatrix) * normal;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.);
  }
`;

// Analytic studio reflections for a thin, polished, tinted sheet. The color
// depends on the viewing ray and surface normal, including on moving shards.
// The material is transparent so the floor and debris remain visible through it.
const glassShader = `
  varying vec3 vPoint, vNormal;
  uniform bool edge;
  float lightStrip(float u, float width, float blur) {
    return 1.-smoothstep(width-blur,width+blur,abs(u));
  }
  void main() {
    vec3 V = normalize(cameraPosition-vPoint);
    vec3 N = edge ? normalize(cross(dFdx(vPoint),dFdy(vPoint))) : normalize(vNormal);
    vec3 R = reflect(-V,N);
    float grazing = pow(1.-clamp(abs(dot(N,V)),0.,1.),3.);
    float u = -R.x + .45*R.y;
    float s = smoothstep(-.38,-.085,R.y);
    float soft = lightStrip(u-.56,.045,.08);
    float panel = lightStrip(u-.537,.023,.006);
    float strip = lightStrip(u-.503,.003,.002);
    float ceiling = smoothstep(.1,.57,R.y);
    float light = soft*.26 + panel*.22*s + strip*.15*s + ceiling*.7
                + .19*lightStrip(u-.32,.015,.042);
    vec3 tint = mix(vec3(.036,.39,.47), vec3(.49,.82,.95), s);
    float opacity = .26 + .22*s + .23*light + .52*grazing;
    vec3 rgb = mix(tint, vec3(.92,1.,1.),clamp(light + grazing,0.,1.));
    if(edge) {
      float f = .28 + .34*sin(10.*R.x+4.*R.z) + .3*R.y;
      rgb = mix(vec3(.018,.24,.26), vec3(.71,1.,1.), clamp(f+grazing+.45*ceiling,0.,1.));
      opacity = .95;
    }
    gl_FragColor = vec4(rgb,clamp(opacity,0.,1.));
  }
`;

function glass(edge) {
  return new T.ShaderMaterial({
    vertexShader, fragmentShader: glassShader, uniforms: { edge: { value: edge } },
    transparent: true, depthWrite: true, side: T.FrontSide,
  });
}

export const stateColors = ['#60b9eb', '#ff9a48', '#697099', '#90d9b0'];
const states = stateColors.map(c => new T.Color(c));
const ramp = ['#203b88','#2cc5dc','#ffe878','#ff562b'].map(c => new T.Color(c));
const bulk = new T.Color(0xc6d9e4);
const color = new T.Color();
function paint(attribute, values, mode, previous) {
  if (previous && previous.length === values.length && !differs(previous,values)) return;
  const out = attribute.array;
  if (mode === 'fragments') {
    let last;
    for (let i = 0; i < values.length; i++) {
      const v = values[i];
      if (previous && previous[i] === v) continue;
      // A run of neighbouring vertices often belongs to a single shard.
      if (v !== last) {
        if (v < 0) color.copy(bulk);
        else color.setHSL(v, .72, .56, T.SRGBColorSpace);
        last = v;
      }
      color.toArray(out, 3*i);
    }
  } else if (mode === 'solver') {
    for (let i = 0; i < values.length; i++) states[values[i]].toArray(out, 3*i);
  } else {
    for (let i = 0; i < values.length; i++) {
      const f = 3 * Math.min(1, Math.max(0, values[i]));
      const j = Math.min(2, Math.floor(f));
      color.lerpColors(ramp[j], ramp[j+1], f-j).toArray(out, 3*i);
    }
  }
  upload(attribute, 3*values.length);
}

function dynamic(array, size) {
  return new T.BufferAttribute(array, size).setUsage(T.DynamicDrawUsage);
}

// Upload only the live prefix of a reserved buffer. If several worker replies
// arrive before a draw, the latest one describes the entire visible range.
function upload(attribute, length) {
  attribute.clearUpdateRanges();
  if (length < attribute.array.length) attribute.addUpdateRange(0, length);
  attribute.needsUpdate = true;
}

function next(i) {
  return i % 3 === 2 ? i-2 : i+1;
}

// Fracture duplicates nodes without changing the order or winding of the
// skin triangles. Pair opposite half-edges once, then compare the current
// endpoints to see whether either side has split away from its neighbour.
function pairEdges(index, n) {
  const twin = new Int32Array(index.length).fill(-1);
  // A short list of outgoing edges per vertex avoids a large hash table at
  // startup. In a consistently wound surface each twin reverses direction.
  const head = new Int32Array(n).fill(-1);
  const link = new Int32Array(index.length);
  for (let i = 0; i < index.length; i++) {
    const a = index[i], b = index[next(i)];
    for (let j = head[b]; j >= 0; j = link[j]) {
      if (twin[j] >= 0 || index[next(j)] !== a) continue;
      twin[i] = j;
      twin[j] = i;
      break;
    }
    if (twin[i] < 0) {
      link[i] = head[a];
      head[a] = i;
    }
  }
  return twin;
}

function perimeter(index, twin, lines) {
  let length = 0;
  for (let i = 0; i < index.length; i++) {
    const j = twin[i];
    if (j >= 0 && j < i) continue; // The earlier half checks both sides.
    const a = index[i], b = index[next(i)];
    if (j >= 0) {
      const c = index[j], d = index[next(j)];
      if (a === d && b === c) continue;
      lines[length++] = c;
      lines[length++] = d;
    }
    lines[length++] = a;
    lines[length++] = b;
  }
  return length;
}

// Area-weighted smooth normals, restricted to live nodes. Each side of a
// crack accumulates independently because the solver gives it its own nodes.
function skinNormals(index, p, attribute) {
  const out = attribute.array;
  out.fill(0, 0, p.length);
  for (let i = 0; i < index.length; i+=3) {
    const a = 3*index[i], b = 3*index[i+1], c = 3*index[i+2];
    const ux = p[c]-p[b], uy = p[c+1]-p[b+1], uz = p[c+2]-p[b+2];
    const vx = p[a]-p[b], vy = p[a+1]-p[b+1], vz = p[a+2]-p[b+2];
    const x = uy*vz-uz*vy, y = uz*vx-ux*vz, z = ux*vy-uy*vx;
    out[a] += x; out[a+1] += y; out[a+2] += z;
    out[b] += x; out[b+1] += y; out[b+2] += z;
    out[c] += x; out[c+1] += y; out[c+2] += z;
  }
  for (let i = 0; i < p.length; i+=3) {
    const x = out[i], y = out[i+1], z = out[i+2];
    const scale = 1 / (Math.sqrt(x*x+y*y+z*z) || 1);
    out[i] = x*scale; out[i+1] = y*scale; out[i+2] = z*scale;
  }
  upload(attribute, p.length);
}

function differs(previous, values) {
  for (let i = 0; i < values.length; i++) if (previous[i] !== values[i]) return true;
  return false;
}

const defaultRoughness = { acrylic:.22, gel:.16, rubber:.62, putty:.73 };

function finish(look, edge) {
  if (look.kind === 'glass') return glass(edge);
  const metal = look.kind === 'metal', gel = look.kind === 'gel';
  const roughness = look.roughness ?? defaultRoughness[look.kind] ?? .5;
  const rimRoughness = gel ? Math.min(.65,roughness+.18) : Math.max(.64,roughness);
  const material = new T.MeshStandardMaterial({
    color: edge ? look.crack : look.color,
    metalness: metal ? .84 : 0,
    roughness: edge ? rimRoughness : roughness,
    flatShading: edge,
    side: T.DoubleSide,
  });
  if (edge) return material;
  // A strip light reflected in brushed metal makes shallow dents legible.
  // Rougher alloys spread that reflection over a wider area.
  if (metal) material.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
      vec3 refl = inverseTransformDirection(reflect(-normalize(vViewPosition),normal),viewMatrix);
      float band = refl.y + .28*refl.x;
      float polish = 1.-smoothstep(.3,.78,roughness);
      float width = mix(.19,.055,polish);
      float offset = (band+.31)/width;
      float grain = fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711,.00584))));
      outgoingLight *= .63 + .48*smoothstep(-.35-width,-.35+width,band)
                     + exp(-offset*offset)*(.18+.72*polish) + .06*grain;
      #include <opaque_fragment>
    `);
  };
  // Dielectrics share one opaque shader. Approximate light scattered
  // through thin edges with a tinted rim, keeping normal depth and shadows
  // even when many fragments overlap. Components set fill, tinted edge,
  // white edge and the intensity of a reflected strip light.
  else material.onBeforeCompile = shader => {
    const light = new T.Vector4(0,0,0,.035);
    if (gel) light.set(.1,.48,.12,.44);
    if (look.kind === 'rubber') light.set(0,.05,.055,.035);
    if (look.kind === 'putty') light.set(.065,.1,.018,.015);
    if (look.kind === 'acrylic') light.w = .16;
    shader.uniforms.softLight = { value:light };
    shader.fragmentShader = 'uniform vec4 softLight;\n' + shader.fragmentShader.replace('#include <opaque_fragment>', `
      vec3 eye = normalize(vViewPosition);
      float rim = 1.-clamp(dot(eye,normal),0.,1.);
      vec3 refl = inverseTransformDirection(reflect(-eye,normal),viewMatrix);
      float band = refl.y + .28*refl.x;
      float panel = smoothstep(-.6-.2*roughness,-.27+.2*roughness,band);
      // Reduce the bright fixture's fill to keep pale pigments in gamut.
      #ifdef USE_ENVMAP
        outgoingLight /= 1. + max(0.,envMapIntensity-.4)*(1.65-.65*panel);
      #endif
      float strip = abs(refl.x-.38*refl.y+.54);
      float lamp = 1.-smoothstep(.018,.04+.36*roughness,strip);
      outgoingLight += diffuseColor.rgb * (softLight.x + softLight.y*rim)
                     + vec3(softLight.z*rim*rim + softLight.w*lamp*(1.-roughness)*smoothstep(-.62,-.02,refl.y));
      #include <opaque_fragment>
    `);
  };
  return material;
}

export class Plate {
  constructor(scene, material) {
    this.isGlass = material.look.kind === 'glass';
    this.finishes = [finish(material.look, false), finish(material.look, true)];
    this.diagnostic = new T.MeshBasicMaterial({ vertexColors:true, side:T.DoubleSide });
    this.skin = new T.Mesh(new T.BufferGeometry(), this.finishes[0]);
    this.rim = new T.Mesh(new T.BufferGeometry(), this.finishes[1]);
    this.mesh = new T.Mesh(this.skin.geometry, new T.MeshBasicMaterial({
      wireframe: true, transparent: true, opacity: .28, depthWrite: false, color: 0xdff3ff, side:T.DoubleSide,
    }));
    this.edge = new T.LineSegments(new T.BufferGeometry(), new T.LineBasicMaterial({
      color: this.isGlass ? 0xcaffff : 0xfff8ed, transparent: true, opacity: this.isGlass ? .86 : .27,
    }));
    this.skin.castShadow = this.rim.castShadow = true;
    this.mesh.visible = false;
    this.rim.renderOrder = 1;
    this.skin.renderOrder = 2;
    this.edge.renderOrder = 3;
    this.mesh.renderOrder = 4;
    for (const mesh of [this.skin,this.rim,this.mesh,this.edge]) {
      mesh.frustumCulled = false;
      scene.add(mesh);
    }
  }

  _topology({skin, flat, version}, n) {
    const surface = this.skin.geometry, rim = this.rim.geometry, edges = this.edge.geometry;
    const nodes = surface.attributes.position?.count ?? 0;
    const rimIndices = rim.index?.count ?? 0;
    if (surface.index?.count !== skin.length || nodes < n || rimIndices < flat.length) {
      // Each prism in a one-layer plate has six possible independent vertices,
      // six skin indices and at most eighteen rim indices. Reserve once up to
      // complete separation. Grow as needed for meshes with interior layers.
      const capacity = Math.max(skin.length, n, nodes < n ? 2*nodes : nodes);
      const rimSize = Math.max(3*skin.length, flat.length, rimIndices < flat.length ? 2*rimIndices : rimIndices);
      for (const g of [surface,rim,edges]) g.dispose();
      const position = dynamic(new Float32Array(3*capacity),3);
      const normal = dynamic(new Float32Array(3*capacity),3);
      for (const g of [surface,rim]) {
        g.setAttribute('position',position);
        g.setAttribute('normal',normal);
        g.deleteAttribute('color');
      }
      edges.setAttribute('position',position);
      // Reserve the WebGL primitive-restart value. The choice is based on
      // the maximum vertex ID after splitting, not the number of indices.
      const Index = capacity < 65535 ? Uint16Array : Uint32Array;
      surface.setIndex(dynamic(new Index(skin.length),1));
      rim.setIndex(dynamic(new Index(rimSize),1));
      edges.setIndex(dynamic(new Index(2*skin.length),1));
      this.twin = null;
      this.previousScalar = null;
    }
    // A fresh focused mesh can reuse the preview's buffers even when its
    // triangles have different neighbours. Splits keep the original pairs.
    if (!this.twin || version === 0) this.twin = pairEdges(skin,n);
    surface.index.array.set(skin);
    surface.index.needsUpdate = true;
    rim.index.array.set(flat);
    rim.setDrawRange(0, flat.length);
    upload(rim.index,flat.length);
    const length = perimeter(skin,this.twin,edges.index.array);
    edges.setDrawRange(0,length);
    upload(edges.index,length);
  }

  update({ pos, topo, scalar, mode, nNodes, stats, time }) {
    if (topo) this._topology(topo,nNodes);
    const {attributes, index} = this.skin.geometry;
    // Before floor contact the drop solver applies only vertical translation.
    // Move all four passes together without re-uploading the mesh or normals.
    const falling = !topo && stats?.drop && time < stats.drop.flightTime;
    const dy = falling ? pos[1]-attributes.position.array[1] : 0;
    this.skin.position.y = this.rim.position.y = this.mesh.position.y = this.edge.position.y = dy;
    // The ball can spend many frames in flight while the plate is at rest.
    if (topo || (!falling && differs(attributes.position.array,pos))) {
      attributes.position.array.set(pos);
      upload(attributes.position,pos.length);
      this.normalsDirty = true;
    }
    if (!scalar && this.normalsDirty) {
      skinNormals(index.array,pos,attributes.normal);
      this.normalsDirty = false;
    }
    if (scalar && (mode !== 'fragments' || topo || this.mode !== mode)) {
      // Three uploads every attached attribute, even in material mode. Only
      // reserve a color buffer if a diagnostic is actually displayed.
      if (!attributes.color) {
        const colors = dynamic(new Float32Array(attributes.position.array.length),3);
        this.skin.geometry.setAttribute('color',colors);
        this.rim.geometry.setAttribute('color',colors);
      }
      paint(attributes.color,scalar,mode,this.mode === mode ? this.previousScalar : null);
    }
    this.previousScalar = scalar;
    this.mode = mode;
    this.skin.material = scalar ? this.diagnostic : this.finishes[0];
    this.rim.material = scalar ? this.diagnostic : this.finishes[1];
    this.edge.material.opacity = scalar ? .2 : this.isGlass ? .86 : .27;
  }
}
