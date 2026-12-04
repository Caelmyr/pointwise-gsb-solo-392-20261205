import {readWav,writeWav} from './wav.mjs';
import {analyze} from './analysis.mjs';
import {makeMask} from './mask.mjs';
import {difference,synthesize} from './synthesis.mjs';
import {removeBand,shiftBand} from './band.mjs';
import {createEditor} from './revision.mjs';

const read = id=>document.getElementById(id);
const fields = ['start','end','low','high','gain','fade','shift','limit'];
const editor = createEditor();
let loading = 0;
let source = null;
let viewport = null;
let audioUrl = null;
let currentAudio = null;

// Audition buttons are rebuilt per render so stale drafts never remain clickable.
const auditionDefs = [
  {id:'original', label:'Original'},
  {id:'repaired', label:'Rectangular attenuation'},
  {id:'removal', label:'Band removal'},
  {id:'shifted', label:'Accepted band shift'},
];

function baseParams() {
  return {
    start:read('start').valueAsNumber,
    end:read('end').valueAsNumber,
    low:read('low').valueAsNumber,
    high:read('high').valueAsNumber,
    fade:read('fade').valueAsNumber,
  };
}
function attenuationParams() {
  return {...baseParams(), gain:read('gain').valueAsNumber/100};
}
function message(text) { read('status').textContent=text; }
function clearAudio() {
  const element=read('audio');
  element.pause(); element.removeAttribute('src'); element.load();
  if(audioUrl) URL.revokeObjectURL(audioUrl);
  audioUrl=null; currentAudio=null;
}
function availableModes() {
  const rendered=editor.get();
  return auditionDefs.filter(def=>def.id==='original' ? source : rendered?.[def.id]);
}
function refresh() {
  const rendered=editor.get();
  read('render').disabled=!source;
  read('remove').disabled=!source;
  read('shiftbtn').disabled=!source;
  const group=read('auditions');
  group.replaceChildren(...availableModes().map(def=>{
    const button=document.createElement('button');
    button.type='button'; button.dataset.mode=def.id; button.textContent=def.label;
    button.setAttribute('aria-pressed',String(currentAudio===def.id));
    button.addEventListener('click',()=>audition(def.id));
    return button;
  }));
  read('download').disabled=!(rendered && currentAudio && currentAudio!=='original' && rendered[currentAudio]);
  read('record').disabled=!rendered?.record;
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
  const p=attenuationParams();
  try { makeMask(source.grid,p); }
  catch { return; }
  const duration=source.pcm.length/source.rate;
  const x=p.start/duration*w;
  const top=h-p.high/(source.rate/2)*h;
  const width=(p.end-p.start)/duration*w;
  const height=(p.high-p.low)/(source.rate/2)*h;
  brush.fillStyle='rgba(255,209,138,.14)'; brush.fillRect(x,top,width,height);
  brush.strokeStyle='#ffe0a2'; brush.lineWidth=1.5; brush.strokeRect(x,top,width,height);

  // Outline the target band of the currently valid shift record, if any.
  const record=editor.get()?.record;
  if(record?.accepted && Number.isFinite(record.targetBand.lowHz)) {
    const tx=x;
    const tTop=h-record.targetBand.highHz/(source.rate/2)*h;
    const tHeight=(record.targetBand.highHz-record.targetBand.lowHz)/(source.rate/2)*h;
    brush.strokeStyle='#8fe3c6'; brush.lineWidth=1.5;
    brush.strokeRect(tx,tTop,width,tHeight);
  }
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
    const settings=demo
      ? {start:.4,end:1.6,low:975,high:1025,fade:.05,gain:0,shift:203.75,limit:.05}
      : {start:0,end:duration,low:0,high:source.rate/2,fade:.05,gain:20,shift:100,limit:.05};
    for (const [field,value] of Object.entries(settings)) read(field).value=value;
    read('source').textContent=`${label} · ${source.rate} Hz · ${source.pcm.length} samples`;
    marks('frequency-ticks',[1,.75,.5,.25,0].map(frac=>`${Math.round(frac*source.rate/2)} Hz`));
    marks('time-ticks',[0,.25,.5,.75,1].map(frac=>`${(frac*duration).toFixed(2)} s`));
    message('Source ready. Set the region and render a draft.');
    audition('original');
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
  message('Selection changed. Render again — earlier drafts are no longer current.');
  refresh(); draw();
});

read('regions').addEventListener('submit',event=>event.preventDefault());

read('render').addEventListener('click',()=>{
  if(!source) return;
  const revision=editor.begin();
  try {
    const mask=makeMask(source.grid,attenuationParams());
    const repaired=synthesize(source.grid,mask);
    const removed=difference(source.pcm,repaired);
    if(editor.publish(source.id,revision,{repaired,difference:removed})) {
      message(`Rectangular attenuation ready. ${source.pcm.length} samples at ${source.rate} Hz.`);
      audition('repaired');
    }
  } catch(error) { message(error.message); }
  refresh(); draw();
});

read('remove').addEventListener('click',()=>{
  if(!source) return;
  const revision=editor.begin();
  try {
    const result=removeBand(source.grid,baseParams());
    if(editor.publish(source.id,revision,{removal:result.render,removed:result.removed})) {
      message('Band removal ready. The extracted source band is subtracted with the shared fade weight.');
      audition('removal');
    }
  } catch(error) { message(error.message); }
  refresh(); draw();
});

read('shifts').addEventListener('submit',event=>{
  event.preventDefault();
  if(!source) return;
  const revision=editor.begin();
  try {
    // The removal draft is always produced alongside a shift attempt so that
    // an accepted shift and a rejected one can both be compared against it.
    const removal=removeBand(source.grid,baseParams());
    const result=shiftBand(source.grid,{
      ...baseParams(),
      shift:read('shift').valueAsNumber,
      limit:read('limit').valueAsNumber,
    });
    if(result.accepted) {
      editor.publish(source.id,revision,{
        removal:removal.render, removed:removal.removed,
        shifted:result.render, inserted:result.inserted, record:result.record,
      });
      message(`Band shift accepted: moved ${result.record.shiftAppliedHz} Hz. Target band occupancy ${result.record.occupancy.rms} RMS.`);
      audition('shifted');
    } else {
      editor.publish(source.id,revision,{removal:removal.render, removed:removal.removed, record:result.record});
      message(`Band shift rejected: ${result.record.reasons.join('; ')}. Original and removal drafts remain for comparison.`);
      audition('removal');
    }
  } catch(error) { message(error.message); }
  refresh(); draw();
});

read('download').addEventListener('click',()=>{
  const rendered=editor.get();
  if(!rendered || !currentAudio || currentAudio==='original') return;
  const pcm=rendered[currentAudio];
  if(!pcm) return;
  const url=URL.createObjectURL(new Blob([writeWav(source.rate,pcm)],{type:'audio/wav'}));
  const anchor=document.createElement('a');
  anchor.href=url; anchor.download=`reedcut-${currentAudio}.wav`; anchor.click();
  setTimeout(()=>URL.revokeObjectURL(url),2000);
});

read('record').addEventListener('click',()=>{
  const record=editor.get()?.record;
  if(!record) return;
  const text=JSON.stringify({
    workbench:'ReedCut',
    sampleRateHz:source.rate,
    sampleCount:source.pcm.length,
    ...record,
  },null,2);
  const url=URL.createObjectURL(new Blob([text],{type:'application/json'}));
  const anchor=document.createElement('a');
  anchor.href=url; anchor.download='reedcut-shift-record.json'; anchor.click();
  setTimeout(()=>URL.revokeObjectURL(url),2000);
});

new ResizeObserver(draw).observe(read('canvas'));
refresh();
