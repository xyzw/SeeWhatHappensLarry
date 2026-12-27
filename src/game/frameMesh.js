import { DEFAULT_DETAIL } from './detail.js';

// A hollow body in the same metre coordinates as car.js. Stations
// include wheel wells, the feet of all six pillars and the two cowl edges.
const stations=[-2.19,-2,-1.81,-1.64,-1.38,-1.11,-.97,-.88,-.72,-.325,
  .10,.455,.68,.96,1.105,1.365,1.625,1.77,2,2.20];
const pillars=[2,7,11];
// The rear pillars converge above the wheel well. Skip those intermediate
// body stations on the roof so they don't produce slivers at the top.
const roofStations=[2,3,7,8,9,10,11,12];
const roofX=[-1.005,-.867,-.782,-.68,-.525,-.355,-.18,-.031];
const mix=(a,b,t)=>a+(b-a)*t;
const hump=(x,c)=>Math.exp(-((x-c)**2)/(.52**2));
const smooth=(a,b,x)=>{
  const t=Math.min(1,Math.max(0,(x-a)/(b-a)));
  return t*t*(3-2*t);
};

function point(i,j,side) {
  const x=stations[i], outer=Math.abs(side)===1;
  const lift=hump(x,1.365)+.77*hump(x,-1.38);
  const width=.895+.057*lift-.046*smooth(1.8,2.24,Math.abs(x));
  const z=side*(outer ? width-.04*Math.max(0,1-j/3) : mix(.96,1.08,Math.min(j,4)/4));
  const h=.785-.024*x-.117*smooth(1.12,2.34,x)-.038*smooth(1.81,2.27,-x);
  const shoulder=h+(outer ? .051*lift : .021*(1-(z/.72)**2));
  if(j>4) {
    // Pillars rake inward and meet the same nodes as the arched roof.
    const t=Math.min(1,(j-4)/2);
    const y=j===7 ? 1.196+.051*(1-side*side) : 1.137;
    return [mix(x,roofX[roofStations.indexOf(i)],t),mix(shoulder,y,t),mix(z,side*(outer ? .589 : .687),t)];
  }
  const arch=Math.min(Math.abs(x-1.365),Math.abs(x+1.38));
  const rail=outer && arch<.38 ? .34+Math.sqrt(.38**2-arch**2) : shoulder-.105;
  const y=[.18,.29,.405,rail,shoulder][j];
  const end=x-.14*smooth(1.69,2.2,x)*(z/.91)**6+.065*smooth(1.89,2.19,-x)*(z/.91)**6;
  const bar=Math.abs(x)>2.1 && (j===1||j===2) ? Math.sign(x)*.065*(1-side**10) : 0;
  return [end+bar,y,z];
}

export function frameMesh(detail=DEFAULT_DETAIL) {
  // Keep both outer strips and the inboard suspension lines fixed. Vary
  // the transverse spans between them, then halve long bays on finer grids.
  const inner=[2,3,4,6,8][detail], strips=inner+2;
  const maxBay=detail===4 ? .24 : detail===3 ? .35 : Infinity;
  const positions=[], tets=[], ids=new Map();
  function node(i,j,k) {
    // Half stations share the eight height rows with the original stations.
    const key=(i*16+j)*(strips+1)+k;
    if(!ids.has(key)) {
      ids.set(key,positions.length/3);
      const side=k===0 ? -1 : k===strips ? 1 : (4*(k-1)/inner-2)/3;
      if(Number.isInteger(i)) positions.push(...point(i,j,side));
      else {
        const a=point(i-.5,j,side), b=point(i+.5,j,side);
        for(let c=0;c<3;c++) positions.push((a[c]+b[c])*.5);
      }
    }
    return ids.get(key);
  }
  // Six tetrahedra around the same body diagonal. Consistent axis order
  // makes the two triangles on any shared face identical in both cells.
  const ring=[1,3,2,6,4,5,1];
  function brick(i,j,k,next=i+1) {
    // Split the entire cross section together so neighbouring faces
    // match. The roof skips stations where the rear pillars converge.
    if(next===i+1 && stations[next]-stations[i]>maxBay) {
      brick(i,j,k,i+.5);
      brick(i+.5,j,k,next);
      return;
    }
    const v=[];
    for(let q=0;q<8;q++) v.push(node((q&1) ? next : i,j+((q>>1)&1),k+(q>>2)));
    for(let q=0;q<6;q++) tets.push(v[0],v[ring[q]],v[ring[q+1]],v[7]);
  }
  for(let k=0;k<strips;k++) {
    const outer=k===0||k===strips-1;
    for(let i=0;i<stations.length-1;i++) {
      const arch=outer && ((i>=2 && i<6)||(i>=13 && i<17));
      const end=i===0||i===stations.length-2;
      if(!arch) {
        brick(i,0,k); // floor
        if(outer||end) {
          brick(i,1,k);
          brick(i,2,k);
        }
      }
      if(outer||i<2||i>=12) brick(i,3,k); // shoulders, deck and hood
    }
    if(outer) for(const i of pillars) {
      brick(i,4,k);
      brick(i,5,k);
    }
    for(let i=1;i<roofStations.length;i++) brick(roofStations[i-1],6,k,roofStations[i]);
  }
  const mesh={X:Float64Array.from(positions),tets:Int32Array.from(tets)};
  // The parked car is supported at the four inboard suspension mounts.
  const clamp=(x,y,z)=>y<.2 && Math.abs(Math.abs(x)-1.37)<.04 && Math.abs(Math.abs(z)-.64)<.01;
  return {mesh,clamp};
}
