import { glassMesh } from './glazing.js';
import { frameMesh } from './frameMesh.js';

// Compare the same shot at every setting. Draw the unrolled outer surface
// from the actual prism triangles, before the solver duplicates any nodes.
export function previewMesh(canvas,opening,detail) {
  const {mesh,tri2d:{pts,tris}}=glassMesh(opening.target,opening.point,detail);
  const {width,height}=canvas,ctx=canvas.getContext('2d');
  let left=Infinity,right=-Infinity,top=0;
  for(let i=0;i<pts.length;i+=2) {
    left=Math.min(left,pts[i]);
    right=Math.max(right,pts[i]);
    top=Math.max(top,pts[i+1]);
  }
  const scale=Math.min((width-8)/(right-left),(height-8)/top);
  ctx.clearRect(0,0,width,height);
  ctx.beginPath();
  for(let i=0;i<tris.length;i++) {
    const j=2*tris[i];
    const x=width/2+scale*(pts[j]-(left+right)/2);
    const y=height/2-scale*(pts[j+1]-top/2);
    if(i%3===0) ctx.moveTo(x,y);
    else ctx.lineTo(x,y);
    if(i%3===2) ctx.closePath();
  }
  ctx.fillStyle='#203b88';
  ctx.fill();
  ctx.strokeStyle='#96e8ff';
  ctx.lineWidth=1.6;
  ctx.stroke();
  return {glass:mesh.nTets,frame:frameMesh(detail).mesh.tets.length/4};
}
