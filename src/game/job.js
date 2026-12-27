// A possession can have one fate. Taking it preserves its offer, while
// wrecking it exchanges all of its resale value for immediate pressure.
export const INVENTORY=[
  {id:'stereo',name:'Stereo boombox',price:180,kind:'electronics'},
  {id:'camera',name:'35 mm camera',price:240,kind:'electronics'},
  {id:'tv',name:'Color television',price:125,kind:'electronics'},
  {id:'trophy',name:'Gold bowling trophy',price:95,kind:'metal'},
  {id:'amp',name:'Tube amplifier',price:160,kind:'electronics'},
  {id:'guitar',name:'Sunburst guitar',price:325,kind:'wood'},
  {id:'vase',name:'Porcelain vase',price:80,kind:'ceramic'},
];
export const QUOTA=600;
export const LETTERS=[
  'Easy on the paint! I just had it waxed.',
  'Okay! Two hundred. Check your pager.',
  'Another two hundred. Can we leave the wheels out of this?',
  'That’s my last two hundred. Take the rest in stuff.',
];
export const cash=n=>'$'+n.toLocaleString('en-US');

export class Job {
  constructor() {
    this.stock=INVENTORY.map(item=>({...item,state:'display'}));
    this.pressure=0;
    this.smashed=0;
    this.swings=0;
    this.seconds=0;
  }
  get items() { return this.stock.filter(o=>o.state==='bag'); }
  get sold() { return this.stock.filter(o=>o.state==='sold'); }
  get sales() { return this.sold.reduce((sum,i)=>sum+i.price,0); }
  get offer() { return this.items.reduce((sum,i)=>sum+i.price,0); }
  get payment() { return Math.floor(this.pressure*3/100)*200; }
  get possible() { return this.stock.reduce((sum,i)=>sum+(i.state==='lost'?0:i.price),0); }
  get state() {
    if(this.possible<QUOTA) return 'lost';
    if(this.sales>=QUOTA && this.payment>=QUOTA) return 'won';
    return 'active';
  }
  take(item) {
    if(this.state!=='active' || !this.stock.includes(item) || item.state!=='display') return false;
    item.state='bag';
    return true;
  }
  pawn(items=this.items) {
    if(this.state!=='active') return 0;
    let paid=0;
    for(const item of items) if(this.stock.includes(item) && item.state==='bag') {
      paid+=item.price;
      item.state='sold';
    }
    return paid;
  }
  strike(target) {
    if(this.state!=='active') return 0;
    let amount;
    if(target.item) {
      if(!this.stock.includes(target.item) || target.item.state!=='display') return 0;
      target.item.state='lost';
      amount=22;
    } else {
      const rewards=target.kind==='metal' ? [1,.65,.38] : [1];
      if(target.hits>=rewards.length) return 0;
      amount=Math.round(Math.max(9,Math.min(21,target.value/10))*rewards[target.hits]);
    }
    target.hits++;
    if(target.hits===1) this.smashed++;
    const old=this.pressure;
    this.pressure=Math.min(100,old+amount);
    return this.pressure-old;
  }
}
