// All distances in metres. The plinths are axis-aligned, while the yaw of
// each specimen defines its own frame for the fracture solver.
export const ROOM = {
  width:8, depth:10, height:4,
  spawn:{x:0,y:1.55,z:2.9,yaw:0,pitch:-.116},
  stands:[
    {x:0,     z: .65, y:1.04, shape:'vase',      key:'ceramic', yaw:0},
    {x:-1.52, z:-.15, y:1.02, shape:'plate',     key:'glass',   yaw: .35},
    {x: 1.52, z:-.15, y:1.02, shape:'sculpture', key:'copper',  yaw:-.3},
    {x:-1.26, z:-2.9, y:1.08, shape:'pot',       key:'acrylic', yaw:.34},
    {x: 0,    z:4.23, y:1.14, shape:'bowl',      key:'glass',   yaw:Math.PI},
    {x: 1.26, z:-2.9, y:1.02, shape:'vase',      key:'gel',     yaw:-.34},
    {x: 2.85, z:2.55, y: .95, shape:'plate',     key:'putty',   yaw:-1.92},
    {x:-2.85, z:2.55, y:1.03, shape:'sculpture', key:'ceramic', yaw:1.92},
  ].map(stand=>({...stand,half:.36})),
};
