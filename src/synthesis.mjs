import {transform} from './fft.mjs';
import {masked} from './mask.mjs';

export function synthesize(grid,mask) {
  const pcm = new Float64Array(grid.length);
  const weights = new Float64Array(grid.length);
  for(const frame of grid.frames) {
    const spectrum = masked(frame,mask);
    transform(spectrum.real,spectrum.imag,true);
    for(let i=0;i<grid.size;i++) {
      const j=frame.start+i;
      if(j<0 || j>=grid.length) continue;
      const coefficient=grid.window[i];
      pcm[j]+=spectrum.real[i]*coefficient;
      weights[j]+=coefficient**2;
    }
  }
  for(let j=0;j<pcm.length;j++) {
    if(weights[j]===0) throw new Error('A source sample is outside the render window.');
    pcm[j]/=weights[j];
  }
  return pcm;
}

export function difference(original, render) {
  if (original.length!==render.length) throw new Error('These tracks have different lengths.');
  return original.map((sample,i)=>sample-render[i]);
}
