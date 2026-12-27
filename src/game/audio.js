// Short, procedurally excited impact sounds. Audio is created only after
// the user interacts with the game, and all voices have finite lifetimes.
export class Foley {
  constructor() { this.enabled=true; }
  start() {
    try {
      if(!this.enabled || !window.AudioContext) return;
      if(!this.ctx) {
        const ctx=this.ctx=new AudioContext();
        const data=this.noise=ctx.createBuffer(1,ctx.sampleRate,ctx.sampleRate);
        const samples=data.getChannelData(0);
        for(let i=0;i<samples.length;i++) samples[i]=2*Math.random()-1;
        this.out=ctx.createGain();
        this.out.gain.value=.38;
        this.out.connect(ctx.destination);
      }
      if(this.ctx.state==='suspended') this.ctx.resume().catch(()=>{});
    } catch { this.enabled=false; }
  }
  toggle() {
    this.enabled=!this.enabled;
    this.start();
    if(this.out) this.out.gain.value=this.enabled ? .38 : 0;
    this.sound('ui');
  }
  voice(f,end,duration,gain,delay=0,noise=false) {
    const ctx=this.ctx,t=ctx.currentTime+delay,vol=ctx.createGain();
    const source=noise?ctx.createBufferSource():ctx.createOscillator();
    let tone=source;
    if(noise) {
      source.buffer=this.noise;
      tone=ctx.createBiquadFilter();
      tone.type='bandpass';
      tone.Q.value=.72;
      source.connect(tone);
    }
    tone.frequency.setValueAtTime(f,t);
    tone.frequency.exponentialRampToValueAtTime(end,t+duration);
    vol.gain.setValueAtTime(.0001,t);
    vol.gain.exponentialRampToValueAtTime(gain,t+Math.min(.009,duration*.15));
    vol.gain.exponentialRampToValueAtTime(.0001,t+duration);
    tone.connect(vol); vol.connect(this.out);
    source.start(t);source.stop(t+duration+.01);
  }
  sound(type,level=1) {
    if(!this.ctx || !this.enabled) return;
    const play=(f,end,duration,gain,...args)=>this.voice(f,end,duration,gain*level,...args);
    if(type==='swing') { play(320,2100,.31,.56,0,true); return; }
    if(type==='tap') { play(1850,1250,.105,.19);play(2650,400,.07,.38,0,true);return; }
    if(type==='ui' || type==='take') { play(610,type==='ui'?410:1200,.11,.24);play(2100,500,.06,.23,0,true);return; }
    if(type==='paid') {
      play(1100,1090,.45,.23);
      play(2180,2140,.51,.085);
      for(let i=0;i<3;i++) play(5600,900,.13,.33,.055*i,true);
      return;
    }
    play(138,40,.23,.62);
    play(800,110,.19,.74,0,true);
    if(type==='glass' || type==='ceramic' || type==='lamp') {
      play(7500,2400,.33,1.5,.006,true);
      for(let i=0;i<19;i++) {
        const f=(type==='ceramic'?700:1350)+Math.random()*4000;
        play(f,f*.96,.07+Math.random()*.19,.11,Math.random()**2*.52);
      }
    } else if(type==='metal' || type==='electronics') {
      for(const f of [180,342,760,1245,2908]) play(f,f*.95,.22+Math.random()*.25,.19);
      play(4300,780,.38,.59,.015,true);
    } else if(type==='tire') play(4000,1200,.95,.54,.04,true);
    else play(2500,320,.38,.75,0,true);
  }
}
