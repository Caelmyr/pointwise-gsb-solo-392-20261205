import {transform} from './fft.mjs';
import {masked,scalePair} from './mask.mjs';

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

// Render from an explicit per-cell gain table. Gains are indexed by
// frame*binCount+bin over positive-frequency bins; an unset cell keeps the
// source exactly. Several revisions can therefore be combined in one render on
// the original grid without ever chaining renders through each other's output.
export function synthesizeGains(grid, gains) {
  const binCount = grid.size / 2 + 1;
  const pcm = new Float64Array(grid.length);
  const weights = new Float64Array(grid.length);
  grid.frames.forEach((frame, frameIndex) => {
    const real = frame.real.slice();
    const imag = frame.imag.slice();
    for (let bin = 0; bin < binCount; bin++) {
      const gain = gains[cellIndex(frameIndex, bin, binCount)];
      if (gain !== undefined && gain !== 1) scalePair({real, imag}, bin, gain);
    }
    transform(real, imag, true);
    for (let i = 0; i < grid.size; i++) {
      const j = frame.start + i;
      if (j < 0 || j >= grid.length) continue;
      const coefficient = grid.window[i];
      pcm[j] += real[i] * coefficient;
      weights[j] += coefficient ** 2;
    }
  });
  for (let j = 0; j < pcm.length; j++) {
    if (weights[j] === 0) throw new Error('A source sample is outside the render window.');
    pcm[j] /= weights[j];
  }
  return pcm;
}

export function cellIndex(frameIndex, bin, binCount) {
  return frameIndex * binCount + bin;
}

export function difference(original, render) {
  if (original.length!==render.length) throw new Error('These tracks have different lengths.');
  return original.map((sample,i)=>sample-render[i]);
}
