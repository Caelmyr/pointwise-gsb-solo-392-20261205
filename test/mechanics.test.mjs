import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readWav,writeWav} from '../src/wav.mjs';
import {transform} from '../src/fft.mjs';
import {analyze,frequencyOf,hann} from '../src/analysis.mjs';
import {makeMask,masked,scalePair} from '../src/mask.mjs';
import {difference,synthesize} from '../src/synthesis.mjs';
import {createEditor} from '../src/revision.mjs';

const vector = values => Float64Array.from(values);
const near = (a,b,limit=1e-10) => assert.ok(Math.abs(a-b)<limit,`${a} versus ${b}`);
const samples = values => ({rate:8000,pcm:vector(values)});
const realTone = (bin,n=32) => Float64Array.from({length:n},(_,i)=>Math.cos(2*Math.PI*bin*i/n));
const spectrum = real => transform(real,new Float64Array(real.length));
const region = (gain=1) => ({start:0,end:.001,low:0,high:4000,gain});
const tinyGrid = () => analyze(samples([.23,-.17,.14,.3,-.12,.06,.19,-.11]),8,2);
const oddChunk = original => {
  const extended = new Uint8Array(original.byteLength+10);
  extended.set(new Uint8Array(original,0,12));
  extended.set([74,85,78,75,1,0,0,0,42,0],12);
  extended.set(new Uint8Array(original,12),22);
  new DataView(extended.buffer).setUint32(4,extended.length-8,true);
  return extended.buffer;
};

test('wav round trips signed 16-bit samples',()=>{
  const input=[-1,-16384/32768,0,8192/32768,32767/32768];
  assert.deepEqual([...readWav(writeWav(8000,input)).pcm],input);
});
test('wav walks an odd-sized metadata chunk and its pad',()=>{
  assert.equal(readWav(oddChunk(writeWav(20000,[.5]))).pcm[0],.5);
});
test('wav rejects a truncated chunk even with updated RIFF size',()=>{
  const truncated=writeWav(8000,[0,.5]).slice(0,-1);
  new DataView(truncated).setUint32(4,truncated.byteLength-8,true);
  assert.throws(()=>readWav(truncated),/chunk is larger/);
});
test('wav rejects a non-mono header',()=>{
  const edited=writeWav(8000,[0,.5]);
  new DataView(edited).setUint16(22,2,true);
  assert.throws(()=>readWav(edited),/mono/);
});
test('wav saturates finite values and rejects non-finite input',()=>{
  assert.deepEqual([...readWav(writeWav(48000,[-1.2,1.2])).pcm],[-1,32767/32768]);
  assert.throws(()=>writeWav(8000,[NaN]),/invalid sample/);
});

test('fft transforms an impulse to flat real bins',()=>{
  const {real,imag}=spectrum(vector([1,0,0,0]));
  assert.deepEqual([...real],[1,1,1,1]);
  assert.deepEqual([...imag],[0,0,0,0]);
});
test('fft places a real cosine at the positive and mirror bins',()=>{
  const {real,imag}=spectrum(realTone(3));
  for(let k=0;k<real.length;k++) {
    near(real[k],k===3 || k===29 ? 16 : 0);
    near(imag[k],0);
  }
});
test('fft matches the imaginary signs for a delayed impulse',()=>{
  const {real,imag}=spectrum(vector([0,1,0,0]));
  near(real[1],0); near(imag[1],-1); near(imag[3],1);
});
test('fft inverse reconstructs arbitrary complex samples',()=>{
  const a=[1,.01,-.7,.4], b=[.2,.3,.4,.5];
  const {real,imag}=transform(vector(a),vector(b));
  transform(real,imag,true);
  a.forEach((v,i)=>{near(real[i],v); near(imag[i],b[i]);});
});
test('fft rejects unequal and non-power-of-two buffers',()=>{
  assert.throws(()=>transform(vector([0,0]),vector([0])),/power-of-two/);
  assert.throws(()=>transform(vector([0,0,0]),vector([0,0,0])),/power-of-two/);
});

test('analysis centers the first and final frames relative to real samples',()=>{
  const {frames}=analyze(samples([1,0,0,0,0,0]),8,2);
  assert.deepEqual(frames.map(({center,start})=>[center,start]),[[0,-4],[2,-2],[4,0],[6,2]]);
});
test('analysis zero-pads both ends without reflecting a transient',()=>{
  const grid=analyze(samples([1,0,0,0,0,1]),8,2);
  const frames=[grid.frames[0],grid.frames.at(-1)];
  for(const [i,frame] of frames.entries()) {
    const real=frame.real.slice(), imag=frame.imag.slice();
    transform(real,imag,true);
    for(let k=0;k<8;k++) near(real[k],k===(i?3:4)?grid.window[k]:0);
  }
});
test('analysis creates a symmetric raised cosine with zero endpoints',()=>{
  const w=hann(16);
  near(w[0],0); near(w[15],0);
  w.forEach((v,i)=>near(v,w[15-i]));
  assert.ok(w[8]>.98);
});
test('analysis converts bins using the actual source rate and window',()=>{
  const grid=analyze({rate:16000,pcm:realTone(3)},16,4);
  assert.equal(frequencyOf(grid,3),3000);
  assert.equal(frequencyOf(grid,8),8000);
});
test('analysis rejects invalid windows and hops',()=>{
  assert.throws(()=>analyze(samples([1]),6,2),/Invalid analysis/);
  assert.throws(()=>analyze(samples([1]),8,5),/Invalid analysis/);
});

test('mask attenuates both sides of a complex conjugate pair',()=>{
  const frame={real:vector([8,2,4,2]),imag:vector([0,6,0,-6])};
  scalePair(frame,1,.25);
  assert.deepEqual([...frame.real],[8,.5,4,.5]);
  assert.deepEqual([...frame.imag],[0,1.5,0,-1.5]);
});
test('mask applies the gain once to DC and Nyquist',()=>{
  const frame={real:vector([8,2,4,2]),imag:new Float64Array(4)};
  scalePair(frame,0,.5); scalePair(frame,2,.5);
  assert.deepEqual([...frame.real],[4,2,2,2]);
});
test('mask clips the positive bin range to true requested edges',()=>{
  const mask=makeMask(tinyGrid(),{...region(.25),low:1001,high:3999});
  assert.deepEqual([mask.first,mask.last],[2,3]);
});
test('mask stops before the end frame and leaves the source unchanged',()=>{
  const {frames}=tinyGrid();
  const original=frames[1].real.slice();
  const mask=makeMask(tinyGrid(),{...region(0),start:.00025,end:.0005});
  assert.deepEqual(masked(frames[2],mask).real,frames[2].real);
  assert.ok(masked(frames[1],mask).real.every(v=>v===0));
  assert.deepEqual(frames[1].real,original);
});
test('mask rejects a reversed or out-of-band region',()=>{
  assert.throws(()=>makeMask(tinyGrid(),{...region(),start:.0007,end:.0003}),/valid time/);
  assert.throws(()=>makeMask(tinyGrid(),{...region(),high:4001}),/valid time/);
});

test('synthesis normalizes overlaps at both source edges',()=>{
  const grid=tinyGrid(), expected=[.23,-.17,.14,.3,-.12,.06,.19,-.11];
  const output=synthesize(grid,makeMask(grid,region()));
  expected.forEach((v,i)=>near(output[i],v));
});
test('synthesis retains original frame count and first-sample impulse',()=>{
  const grid=analyze(samples([.45,0,0,0,0]),8,2);
  const output=synthesize(grid,makeMask(grid,{...region(),end:.000625}));
  assert.equal(output.length,5);
  near(output[0],.45);
});
test('synthesis suppresses every selected sample with full coverage',()=>{
  const grid=analyze(samples([1,...Array(63).fill(.5)]),8,2);
  const output=synthesize(grid,makeMask(grid,{...region(0),end:.008}));
  output.slice(0,-8).forEach(v=>near(v,0));
});
test('synthesis leaves the exact waveform far outside a local mask',()=>{
  const input=samples(realTone(4,64));
  const grid=analyze(input,16,4);
  const output=synthesize(grid,makeMask(grid,{...region(0),start:.002,end:.004}));
  for (const i of [0,1,2,46,60,63]) near(output[i],input.pcm[i]);
});
test('synthesis reconstructs the original from output and difference',()=>{
  const original=vector([.7,.6,.2]), repair=vector([.1,.1,-.1]);
  const residual=difference(original,repair);
  original.forEach((v,i)=>near(repair[i]+residual[i],v));
  assert.throws(()=>difference(original,repair.slice(1)),/different lengths/);
});

test('revision starts without a publishable source',()=>{
  const editor=createEditor();
  assert.equal(editor.publish(null,editor.begin(),{}),false);
  assert.equal(editor.get(),null);
});
test('revision allows the current source and render',()=>{
  const editor=createEditor(), version=editor.setSource(1), result={pcm:[0]};
  assert.equal(editor.publish(1,version,result),true);
  assert.equal(editor.get(),result);
});
test('revision invalidates old playback on a parameter edit',()=>{
  const editor=createEditor(), version=editor.setSource(1);
  editor.publish(1,version,{pcm:[0]});
  editor.begin();
  assert.equal(editor.get(),null);
  assert.equal(editor.publish(1,version,{}),false);
});
test('revision rejects a result from a replaced source even with the latest version',()=>{
  const editor=createEditor();
  editor.setSource(1);
  const version=editor.setSource(2);
  assert.equal(editor.publish(1,version,{}),false);
  assert.equal(editor.get(),null);
});
test('revision allows a later render after discarding an earlier result',()=>{
  const editor=createEditor();
  const old=editor.setSource(1), current=editor.begin();
  assert.equal(editor.publish(1,old,{old:true}),false);
  assert.equal(editor.publish(1,current,{old:false}),true);
  assert.deepEqual(editor.get(),{old:false});
});
