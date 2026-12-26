import { MATERIALS, OBRIEN_FIG3 } from '../sim/materials.js';

export const materials = {
  rubber:'Rubber', silicone:'Silicone', gel:'Gel', putty:'Putty', clay:'Clay', wax:'Wax',
  steel:'Steel', aluminum:'Aluminium', copper:'Copper', brass:'Brass', tin:'Tin', lead:'Lead',
  acrylic:'Acrylic', polycarbonate:'PC plastic', abs:'ABS', nylon:'Nylon', hdpe:'HDPE', tpu:'TPU',
  glass:'Glass', ceramic:'Ceramic', castIron:'Cast iron',
};

export const families = {
  Popular:['glass','steel','acrylic','ceramic','aluminum','gel'],
  Soft:['rubber','silicone','gel','putty','clay','wax'],
  Metals:['steel','aluminum','copper','brass','tin','lead'],
  Plastics:['acrylic','polycarbonate','abs','nylon','hdpe','tpu'],
  Brittle:['glass','ceramic','castIron'],
};

// Shade the thumbnails once, independently of the WebGL canvas. The spheres
// sample strips of studio light and a dark horizon with tinted edge light.
function swatch({kind,color,roughness}) {
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=108;
  const ctx=canvas.getContext('2d'), image=ctx.createImageData(108,108);
  const exp=Math.exp, sq=t=>t*t;
  const tint=[color>>16,(color>>8)&255,color&255];
  const metal=kind==='metal', glass=kind==='glass', plastic=kind==='acrylic';
  const gel=kind==='gel', rubber=kind==='rubber', putty=kind==='putty';
  // The same reflection broadens and dims from polished gel to satin wax.
  const rough=roughness ?? (plastic ? .22 : gel ? .16 : .5);
  const gloss=Math.max(0,1-rough);
  const blur=.07+.4*rough;
  for (let j=0; j<108; j++) for(let i=0; i<108; i++) {
    const x=(i-53.5)/53,y=(53.5-j)/53,r=Math.hypot(x,y);
    if (r>=1) continue;
    const z=Math.sqrt(1-r*r), idx=4*(j*108+i);
    const diffuse=Math.min(1,Math.max(0,-.46*x+.73*y+.54*z));
    const rx=2*x*z,ry=2*y*z;
    const highlight=exp(-sq((rx+.5)/.56)-sq((ry-.63)/(glass ? .16 : blur)));
    const edge=(1-z)**2;
    const rim=exp(-sq((r-.93)/.04))*Math.max(0,x-y);
    let light=.26+.74*diffuse+.12*edge, spec=highlight*(plastic?265*gloss*gloss:48)+rim*58;
    if (metal) {
      const band=ry+.28*rx;
      light=.49+.35*diffuse+.45*Math.tanh((band-.11)/(.035+.75*rough*rough));
      light+=.35*gloss*exp(-sq((band+.8)/blur));
      light+=.022*Math.sin(313*y+Math.cos(x*13));
      spec=gloss*(highlight*145+165*exp(-sq((rx-.7)/blur)-sq((ry-.26)/.5)))+rim*60+edge*86;
    } else if (glass) {
      const glow=exp(-sq((r-.61)/.31))*(.5-.34*y+.18*x);
      light=.16+.36*diffuse+.42*glow+.42*edge;
      spec=highlight*200+rim*93+edge*70+125*exp(-sq((rx-.63)/.13)-sq((ry-.52)/.42));
    } else if (gel) {
      const glow=exp(-sq((r-.72)/.31))*Math.max(0,x-y);
      light=.42+.48*diffuse+.4*glow+.24*edge;
      spec=gloss*gloss*(highlight*245+150*exp(-sq((rx-.68)/blur)-sq((ry-.4)/.42)))+edge*90+rim*44;
    } else if (rubber || putty) {
      light=(putty ? .39 : .32)+.64*diffuse+.12*edge;
      spec=highlight*(putty?22:96*gloss)+edge*(putty?24:48)+rim*25;
    }
    for(let c=0; c<3; c++){
      const base=glass?[68,182,209][c]:tint[c];
      image.data[idx+c]=base*light+spec;
    }
    image.data[idx+3]=255*Math.min(1,(1-r)*53);
  }
  ctx.putImageData(image,0,0);
  canvas.setAttribute('aria-hidden','true');
  return canvas;
}

export function populateMaterials(container,walls,choose){
  for(const [key,name] of Object.entries(materials)){
    const mat=MATERIALS[key], b=document.createElement('button');
    b.type='button';
    b.dataset.key=key;
    b.title=mat.label+' — '+mat.blurb;
    b.append(swatch(mat.look),name);
    b.onclick=()=>choose(key);
    container.append(b);
  }
  OBRIEN_FIG3.forEach((mat,i)=>{
    const b=document.createElement('button');
    b.dataset.key=i;
    b.innerHTML=`Wall ${i+1}<small>γ₁ ${mat.gamma1} · γ₂ ${mat.gamma2}</small>`;
    b.onclick=()=>choose(i);
    walls.append(b);
  });
}
