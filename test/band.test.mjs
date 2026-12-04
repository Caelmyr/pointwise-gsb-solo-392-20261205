import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readWav} from '../src/wav.mjs';
import {analyze} from '../src/analysis.mjs';
import {
  bandBins,envelope,extractBand,extractAnalytic,removeBand,shiftBand,targetOccupancy,
} from '../src/band.mjs';
import {overlapAdd,overlapAddComplex} from '../src/synthesis.mjs';
import {readFileSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

const here=dirname(fileURLToPath(import.meta.url));
const tone=(rate,frequency,seconds,phase=0)=>{
  const pcm=new Float64Array(rate*seconds);
  for(let n=0;n<pcm.length;n++) pcm[n]=Math.sin(2*Math.PI*frequency*n/rate+phase);
  return {rate,pcm};
};
const gridOf=input=>({...analyze(input),pcm:input.pcm});
const near=(a,b,limit=1e-10)=>assert.ok(Math.abs(a-b)<limit,`${a} versus ${b}`);
const rmsOf=(pcm,from,to)=>Math.sqrt(pcm.slice(from,to).reduce((s,v)=>s+v*v,0)/(to-from));
const goertzel=(pcm,rate,frequency)=>{
  const theta=2*Math.PI*frequency/rate;
  const k=2*Math.cos(theta);
  let s1=0,s2=0;
  for(const x of pcm){const s0=x+k*s1-s2;s2=s1;s1=s0;}
  return Math.hypot(s1-s2*Math.cos(theta),s2*Math.sin(theta))*2/pcm.length;
};

test('envelope is zero outside the interval and ramps linearly at both ends',()=>{
  const grid=gridOf(tone(8000,1000,.1));
  const w=envelope(grid,.02,.08,.01);
  assert.equal(w[0],0); assert.equal(w[159],0);
  near(w[160],0); near(w[180],.25); near(w[200],.5); near(w[240],1);
  near(w[560],1); near(w[600],.5); near(w[639],1/80); assert.equal(w[640],0);
  assert.ok(w.every(v=>v>=0 && v<=1));
});
test('envelope rejects fades that do not fit inside the selection',()=>{
  const grid=gridOf(tone(8000,1000,.1));
  assert.throws(()=>envelope(grid,.02,.08,.04),/fades/);
  assert.throws(()=>envelope(grid,.02,.02,.01),/fades/);
});
test('band bins map requested hertz onto inclusive analysis bins',()=>{
  const grid=analyze(tone(8000,1000,.2));
  assert.deepEqual(bandBins(grid,975,1025),{first:63,last:65});
  assert.throws(()=>bandBins(grid,1001,1002),/narrower/);
  assert.throws(()=>bandBins(grid,-1,100),/valid source/);
});
test('extracting every bin reconstructs the original analysis signal',()=>{
  const input=tone(8000,1234.5,.25,.7);
  const grid=analyze(input);
  const all=extractBand(grid,0,4000);
  for(let n=0;n<input.pcm.length;n++) near(all[n],input.pcm[n],1e-12);
});
test('removal leaves PCM exactly unchanged outside the selected time',()=>{
  const input=tone(8000,1000,.2);
  const grid=gridOf(input);
  const {render}=removeBand(grid,{start:.05,end:.15,low:900,high:1100,fade:.02});
  for(let n=0;n<input.pcm.length;n++) {
    if(n<400 || n>=1200) near(render[n],input.pcm[n]);
  }
});
test('removal suppresses the selected tone through the flat middle of the weight',()=>{
  const grid=gridOf(tone(8000,1000,.5));
  const {render}=removeBand(grid,{start:.1,end:.4,low:900,high:1100,fade:.05});
  assert.ok(rmsOf(render,1600,2400)<1e-5);
});
test('analytic extraction yields a real part equal to the real band signal',()=>{
  const grid=gridOf(tone(8000,1000,.25,.3));
  const real=extractBand(grid,900,1100);
  const analytic=extractAnalytic(grid,900,1100);
  for(let n=100;n<1900;n++) near(analytic.real[n],real[n],1e-12);
});
test('a fractional-hertz shift lands at the requested continuous frequency',()=>{
  const rate=8000, shift=203.75;
  const grid=gridOf(tone(rate,1000,.5,.4));
  const {render,record}=shiftBand(grid,{start:.1,end:.4,low:900,high:1100,fade:.05,shift,limit:.05});
  assert.equal(record.accepted,true);
  near(record.shiftAppliedHz,shift);
  const middle=render.slice(1600,2400);
  near(goertzel(middle,rate,1000+shift),1,1e-3);
  // Small residual is Hann-window leakage into adjacent bins, not the cue tone.
  assert.ok(goertzel(middle,rate,1000)<.02);
});
test('shifted phase stays continuous with the original sample timeline',()=>{
  const rate=8000, shift=237.25, phase=.6;
  const grid=gridOf(tone(rate,1000,.5,phase));
  const {render}=shiftBand(grid,{start:.05,end:.45,low:900,high:1100,fade:0,shift,limit:.05});
  // In the flat region the result must equal the phase-continuous target sine,
  // never a per-window zero-phase restart.
  for(let n=800;n<3200;n+=37) {
    near(render[n],Math.sin(2*Math.PI*(1000+shift)*n/rate+phase),2e-4);
  }
});
test('a zero frequency difference is rejected instead of rendered',()=>{
  const grid=gridOf(tone(8000,1000,.3,.2));
  assert.throws(
    ()=>shiftBand(grid,{start:.05,end:.25,low:900,high:1100,fade:.02,shift:0,limit:.05}),
    /nonzero frequency difference/
  );
});
test('subtracted and inserted drafts share the identical weight',()=>{
  const grid=gridOf(tone(8000,1000,.4));
  const result=shiftBand(grid,{start:.1,end:.3,low:900,high:1100,fade:.04,shift:200,limit:.05});
  const direct=envelope(grid,.1,.3,.04);
  assert.equal(result.accepted,true);
  for(let n=0;n<direct.length;n++) {
    near(result.weight[n],direct[n]);
    assert.equal(Math.abs(result.removed[n])>0, direct[n]>0);
    assert.equal(Math.abs(result.inserted[n])>0, direct[n]>0);
  }
});
test('occupancy is measured on the original source, not the shifted result',()=>{
  const rate=8000;
  const pcm=new Float64Array(rate*.5);
  for(let n=0;n<pcm.length;n++) pcm[n]=.3*Math.sin(2*Math.PI*1312.5*n/rate);
  const grid=gridOf({rate,pcm});
  const rms=targetOccupancy(grid,1287.5,1337.5,.1,.4);
  near(rms,.3/Math.SQRT2,.02);
});
test('shift is rejected when the target band already exceeds the occupancy limit',()=>{
  const rate=8000;
  const pcm=new Float64Array(rate*.5);
  for(let n=0;n<pcm.length;n++) pcm[n]=.2*Math.sin(2*Math.PI*1312.5*n/rate);
  const grid=gridOf({rate,pcm});
  const result=shiftBand(grid,{start:.1,end:.4,low:975,high:1025,fade:.05,shift:312.5,limit:.05});
  assert.equal(result.accepted,false);
  assert.match(result.record.reasons.join(';'),/RMS|occupancy/i);
  assert.equal(result.record.shiftAppliedHz,0);
  assert.equal(result.render,undefined);
});
test('shift is rejected for DC, Nyquist and overlapping target bands',()=>{
  const grid=gridOf(tone(8000,1000,.3));
  const base={start:.05,end:.25,low:975,high:1025,fade:.02,limit:.05};
  assert.match(shiftBand(grid,{...base,shift:-1000}).record.reasons.join(';'),/DC/);
  assert.match(shiftBand(grid,{...base,shift:3000}).record.reasons.join(';'),/Nyquist/);
  assert.match(shiftBand(grid,{...base,shift:25}).record.reasons.join(';'),/overlaps/);
});
test('teaching WAV holds the three specified steady sines',()=>{
  const buffer=readFileSync(resolve(here,'../data/teaching-whistle.wav')).buffer.slice(0);
  const {rate,pcm}=readWav(buffer);
  assert.equal(rate,8000);
  assert.equal(pcm.length,16000);
  near(goertzel(pcm,rate,625),.075,.01);
  near(goertzel(pcm,rate,1000),.30,.01);
  near(goertzel(pcm,rate,1312.5),.20,.01);
  assert.ok(goertzel(pcm,rate,400)<.002);
});
test('teaching workflow: +203.75 Hz moves the cue while the other tones survive',()=>{
  const buffer=readFileSync(resolve(here,'../data/teaching-whistle.wav')).buffer.slice(0);
  const source=readWav(buffer);
  const grid=gridOf(source);
  const params={start:.4,end:1.6,low:975,high:1025,fade:.05,shift:203.75,limit:.05};
  const result=shiftBand(grid,params);
  assert.equal(result.accepted,true);
  const middle=result.render.slice(6000,10000);
  near(goertzel(middle,8000,1203.75),.30,.02);
  assert.ok(goertzel(middle,8000,1000)<.01);
  near(goertzel(middle,8000,625),.075,.02);
  near(goertzel(middle,8000,1312.5),.20,.02);
});
test('teaching workflow: +312.5 Hz is refused on the occupied target band',()=>{
  const buffer=readFileSync(resolve(here,'../data/teaching-whistle.wav')).buffer.slice(0);
  const source=readWav(buffer);
  const grid=gridOf(source);
  const result=shiftBand(grid,{start:.4,end:1.6,low:975,high:1025,fade:.05,shift:312.5,limit:.05});
  assert.equal(result.accepted,false);
  assert.ok(result.record.occupancy.rms>.05);
  assert.match(result.record.reasons.join(';'),/above the 0.05 limit/);
  // The removal draft still builds for comparison.
  const removal=removeBand(grid,{start:.4,end:1.6,low:975,high:1025,fade:.05});
  const middle=removal.render.slice(6000,10000);
  assert.ok(goertzel(middle,8000,1000)<.01);
  near(goertzel(middle,8000,1312.5),.20,.02);
});
test('overlap-add complex renderer keeps real and imaginary normalizations aligned',()=>{
  const grid=gridOf(tone(8000,1000,.2,.9));
  const {real,imag}=overlapAddComplex(grid,frame=>({real:frame.real,imag:frame.imag}));
  for(let n=200;n<1200;n+=50) {
    near(real[n],Math.sin(2*Math.PI*1000*n/8000+.9),1e-10);
    near(imag[n],0,1e-10);
  }
});
