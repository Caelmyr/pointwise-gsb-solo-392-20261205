import {readWav,writeWav} from './wav.mjs';
import {analyze} from './analysis.mjs';
import {makeMask} from './mask.mjs';
import {difference,synthesize} from './synthesis.mjs';
import {createEditor} from './revision.mjs';

const read = id=>document.getElementById(id);
const fields = ['start','end','low','high','gain'];
const modes = ['original','repaired','difference'];
const editor = createEditor();
let loading = 0;
let source = null;
let viewport = null;
let audioUrl = null;
let currentAudio = null;

function parameters() {
  const values=Object.fromEntries(fields.map(id=>[id,read(id).valueAsNumber]));
  return {...values,gain:values.gain/100};
}
function message(text) { read('status').textContent=text; }
function clearAudio() {
  const element=read('audio');
  element.pause(); element.removeAttribute('src'); element.load();
  if(audioUrl) URL.revokeObjectURL(audioUrl);
  audioUrl=null; currentAudio=null;
}
function refresh() {
  const rendered=editor.get();
  read('render').disabled=!source;
  read('original').disabled=!source;
  for(const id of ['repaired','difference','download']) read(id).disabled=!rendered;
  for(const id of modes) read(id).setAttribute('aria-pressed',String(id===currentAudio));
}
function audition(mode) {
  const result = editor.get();
  const pcm = mode==='original' ? source?.pcm : result?.[mode];
  if(!pcm) return;
  clearAudio();
  const element=read('audio');
  audioUrl=URL.createObjectURL(new Blob([writeWav(source.rate,pcm)],{type:'audio/wav'}));
  element.src=audioUrl; currentAudio=mode;
  refresh();
}

function raster(grid) {
  const image=document.createElement('canvas');
  image.width=grid.frames.length;
  image.height=grid.size/2+1;
  const ctx=image.getContext('2d');
  const bitmap=ctx.createImageData(image.width,image.height);
  for(let index=0;index<image.width;index++) {
    const {real,imag}=grid.frames[index];
    for(let bin=0;bin<image.height;bin++) {
      const relative=Math.hypot(real[bin],imag[bin])/grid.size;
      const intensity=Math.max(0,Math.min(1,(20*Math.log10(relative+1e-9)+90)/70));
      const offset=((image.height-1-bin)*image.width+index)*4;
      bitmap.data[offset]=18+232*intensity;
      bitmap.data[offset+1]=12+162*intensity**1.6;
      bitmap.data[offset+2]=15+93*intensity**2.6;
      bitmap.data[offset+3]=255;
    }
  }
  ctx.putImageData(bitmap,0,0);
  return image;
}
function draw() {
  const canvas=read('canvas');
  const ratio=window.devicePixelRatio||1;
  const w=canvas.clientWidth; const h=canvas.clientHeight;
  canvas.width=Math.round(w*ratio); canvas.height=Math.round(h*ratio);
  if(!source || !viewport || !w || !h) return;
  const brush=canvas.getContext('2d');
  brush.scale(ratio,ratio);
  brush.imageSmoothingEnabled=false;
  brush.drawImage(viewport,0,0,w,h);
  const p=parameters();
  try { makeMask(source.grid,p); }
  catch { return; }
  const duration=source.pcm.length/source.rate;
  const x=p.start/duration*w;
  const top=h-p.high/(source.rate/2)*h;
  const width=(p.end-p.start)/duration*w;
  const height=(p.high-p.low)/(source.rate/2)*h;
  brush.fillStyle='rgba(255,209,138,.14)'; brush.fillRect(x,top,width,height);
  brush.strokeStyle='#ffe0a2'; brush.lineWidth=1.5; brush.strokeRect(x,top,width,height);
}
function marks(id,labels) {
  read(id).replaceChildren(...labels.map(text=>Object.assign(document.createElement('span'),{textContent:text})));
}

async function open(load,label,demo=false) {
  const id=++loading;
  editor.setSource(null);
  source=null; viewport=null; clearAudio();
  read('source').textContent='Opening source…';
  marks('frequency-ticks',[]); marks('time-ticks',[]);
  refresh(); draw();
  try {
    const decoded=readWav(await load());
    if(id!==loading) return;
    source={...decoded, id, grid:analyze(decoded)};
    viewport=raster(source.grid);
    editor.setSource(id);
    const duration=source.pcm.length/source.rate;
    const settings=demo ? [.416,1.52,850,1500,8] : [0,duration,0,source.rate/2,20];
    fields.forEach((field,i)=>read(field).value=settings[i]);
    read('source').textContent=`${label} · ${source.rate} Hz · ${source.pcm.length} samples`;
    marks('frequency-ticks',[1,.75,.5,.25,0].map(frac=>`${Math.round(frac*source.rate/2)} Hz`));
    marks('time-ticks',[0,.25,.5,.75,1].map(frac=>`${(frac*duration).toFixed(2)} s`));
    message('Source ready. Set the region and render.');
    audition('original');
    window.reedcutPublishSource?.({...decoded, grid:source.grid});
  } catch(error) {
    if(id!==loading) return;
    read('source').textContent='No audio loaded';
    message(error.message);
  }
  refresh(); draw();
}
read('demo').addEventListener('click',()=>open(async()=>{
  const response=await fetch('data/teaching-whistle.wav');
  if(!response.ok) throw new Error('The teaching WAV could not open.');
  return response.arrayBuffer();
},'Teaching whistle',true));
read('file').addEventListener('change',event=>{
  const file=event.target.files[0];
  if(file) open(()=>file.arrayBuffer(),file.name);
});
for(const id of fields) read(id).addEventListener('input',()=>{
  editor.begin();
  if(currentAudio && currentAudio!=='original') audition('original');
  message('Region changed. Render again to audition the repair.');
  refresh(); draw();
});
read('regions').addEventListener('submit',event=>{
  event.preventDefault();
  if(!source) return;
  const revision=editor.begin();
  try {
    const mask=makeMask(source.grid,parameters());
    const repaired=synthesize(source.grid,mask);
    const removed=difference(source.pcm,repaired);
    if(editor.publish(source.id,revision,{repaired,difference:removed})) {
      message(`Repair ready. ${source.pcm.length} samples at ${source.rate} Hz.`);
      audition('repaired');
    }
  } catch(error) { message(error.message); }
  refresh();
});
for(const id of modes) read(id).addEventListener('click',()=>audition(id));
read('download').addEventListener('click',()=>{
  const rendered=editor.get();
  if(!rendered) return;
  const url=URL.createObjectURL(new Blob([writeWav(source.rate,rendered.repaired)],{type:'audio/wav'}));
  const anchor=document.createElement('a'); anchor.href=url; anchor.download='reedcut-repair.wav'; anchor.click();
  setTimeout(()=>URL.revokeObjectURL(url),2000);
});
new ResizeObserver(draw).observe(read('canvas'));
refresh();
