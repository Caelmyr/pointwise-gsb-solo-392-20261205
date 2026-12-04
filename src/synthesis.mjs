import {transform} from './fft.mjs';
import {masked} from './mask.mjs';

function coverage(grid) {
  const pcm = new Float64Array(grid.length);
  const weights = new Float64Array(grid.length);
  return {pcm,weights,add(i,j,value,coefficient) {
    if(j<0 || j>=grid.length) return;
    pcm[j]+=value*coefficient;
    weights[j]+=coefficient**2;
  }};
}

function normalize(grid,weights,pcm) {
  for (let j=0;j<pcm.length;j++) {
    if (weights[j]===0) throw new Error('A source sample is outside the render window.');
    pcm[j]/=weights[j];
  }
  return pcm;
}

// Generic real overlap-add renderer. frameSpectrum(frame) returns a spectrum
// whose real channel holds the signal to inverse transform.
export function overlapAdd(grid, frameSpectrum) {
  const {pcm,weights,add} = coverage(grid);
  for (const frame of grid.frames) {
    const spectrum = frameSpectrum(frame);
    const real = spectrum.real.slice();
    const imag = spectrum.imag.slice();
    transform(real,imag,true);
    for (let i=0;i<grid.size;i++) add(i,frame.start+i,real[i],grid.window[i]);
  }
  return normalize(grid,weights,pcm);
}

// Complex overlap-add: keeps both inverse channels, so a one-sided spectrum
// renders an analytic signal whose real and imaginary parts share the window
// normalization used for real renders.
export function overlapAddComplex(grid, frameSpectrum) {
  const real = coverage(grid);
  const imag = coverage(grid);
  for (const frame of grid.frames) {
    const spectrum = frameSpectrum(frame);
    const r = spectrum.real.slice();
    const im = spectrum.imag.slice();
    transform(r,im,true);
    for (let i=0;i<grid.size;i++) {
      real.add(i,frame.start+i,r[i],grid.window[i]);
      imag.add(i,frame.start+i,im[i],grid.window[i]);
    }
  }
  return {real:normalize(grid,real.weights,real.pcm),imag:normalize(grid,imag.weights,imag.pcm)};
}

export function synthesize(grid,mask) {
  return overlapAdd(grid,frame=>masked(frame,mask));
}

export function difference(original, render) {
  if (original.length!==render.length) throw new Error('These tracks have different lengths.');
  return original.map((sample,i)=>sample-render[i]);
}
