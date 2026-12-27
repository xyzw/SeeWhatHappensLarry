// Spacing relative to the original fracture meshes. The metal patch has
// its own contact spacing in metres and grades back to the standard rim.
export const DETAILS=[
  {name:'Low',   spacing:1.4, glass:1.4, panel:.046},
  {name:'Medium',spacing:1.2, glass:1.2, panel:.038},
  {name:'High',  spacing:1,   glass:1,   panel:.033},
  {name:'Ultra', spacing:.86, glass:.77, panel:.027},
  {name:'Max',   spacing:.77, glass:.61, panel:.022},
];
export const DEFAULT_DETAIL=2;
