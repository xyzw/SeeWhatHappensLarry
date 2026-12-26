export const $ = id => document.getElementById(id);

export function pick(id, fn) {
  const select=$(id);
  const set = value => {
    select.value=value;
    select.previousElementSibling.previousElementSibling.textContent=select.selectedOptions[0].text;
  };
  select.onchange=()=>{
    set(select.value);
    fn(select.value);
    select.blur();
  };
  return set;
}

export function slider(parent,key,label,unit,min,max,step,initial,changed) {
  const wrap=document.createElement('div');
  wrap.className='slider';
  wrap.innerHTML=`<label for="${key}Value">${label}<span class="value">
    <input aria-label="${label} in ${unit}" type="number" id="${key}Value" min="${min}" max="${max}" step="${step}">
    <span>${unit}</span></span></label>
    <input aria-label="${label}" type="range" id="${key}" min="${min}" max="${max}" step="${step}">`;
  $(parent).append(wrap);
  const range=$(key), box=$(key+'Value');
  const sync=value=>{
    range.value=value;
    box.value=Number(range.value).toFixed(step<1?1:0);
    range.style.setProperty('--pct',100*(range.value-min)/(max-min)+'%');
  };
  range.oninput=()=>{
    sync(range.value);
    changed(+range.value);
  };
  box.onchange=()=>{
    sync(box.value || range.value);
    changed(+range.value);
  };
  box.onkeydown=e=>{if(e.key==='Enter') box.blur();};
  sync(initial);
  return sync;
}

export function numberField(id, fn) {
  const box=$(id);
  let previous=box.value;
  box.onfocus=()=>{previous=box.value;};
  box.onchange=()=>{
    const value=Number(box.value || previous);
    const step=+box.step;
    box.value=Number((Math.max(+box.min,Math.min(+box.max,Math.round(value/step)*step))).toFixed(6));
    fn(+box.value);
  };
  box.onkeydown=e=>{if(e.key==='Enter') box.blur();};
}
