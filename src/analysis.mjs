import {transform} from './fft.mjs';

export const WINDOW = 512;
export const HOP = 128;

export function hann(size) {
  return Float64Array.from({length:size},(_,i)=>(1-Math.cos(2*Math.PI*i/(size-1)))/2);
}

export function analyze({rate,pcm},size=WINDOW,hop=HOP) {
  if (!pcm.length || size<4 || (size&(size-1)) || !Number.isInteger(hop) || hop<=0 || hop>size/2) throw new Error('Invalid analysis window.');
  const window = hann(size);
  const frames = [];
  for (let center=0;center<=Math.ceil((pcm.length-1)/hop)*hop;center+=hop) {
    const start = center - size/2;
    const real = Float64Array.from(window,(w,i)=>(pcm[start+i] ?? 0)*w);
    const imag = new Float64Array(size);
    transform(real,imag);
    frames.push({center,start,real,imag});
  }
  return {rate,length:pcm.length,size,hop,window,frames};
}

// Analyse only the samples in [startSample, endSample), keeping frame centers
// on the same hop grid as a full pass so segment grids can be merged.
// Every returned frame is one windowed FFT; callers count these against the
// analysis budget. Frames still zero-pad at segment and recording edges.
export function analyzeSegment({rate,pcm},{size,hop,id},startSample,endSample) {
  if (size<4 || (size&(size-1)) || !Number.isInteger(hop) || hop<=0 || hop>size/2) throw new Error('Invalid analysis window.');
  startSample = Math.max(0, Math.floor(startSample));
  endSample = Math.min(pcm.length, Math.ceil(endSample));
  const window = hann(size);
  const frames = [];
  const firstCenter = Math.max(0, Math.ceil(startSample/hop)*hop);
  for (let center=firstCenter; center<endSample; center+=hop) {
    const start = center - size/2;
    const real = Float64Array.from(window,(w,i)=>(pcm[start+i] ?? 0)*w);
    const imag = new Float64Array(size);
    transform(real,imag);
    frames.push({center,start,level:id,real,imag});
  }
  return {rate,length:pcm.length,size,hop,id,window,frames};
}

export function frequencyOf(grid, bin) { return bin * grid.rate / grid.size; }
