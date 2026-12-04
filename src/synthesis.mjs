import {transform} from './fft.mjs';
import {masked, scalePair} from './mask.mjs';

export function render(grid, spectrumOf) {
  const pcm = new Float64Array(grid.length);
  const weights = new Float64Array(grid.length);
  for (const frame of grid.frames) {
    const spectrum = spectrumOf(frame);
    transform(spectrum.real, spectrum.imag, true);
    for (let i = 0; i < grid.size; i++) {
      const j = frame.start + i;
      if (j < 0 || j >= grid.length) continue;
      const coefficient = grid.window[i];
      pcm[j] += spectrum.real[i] * coefficient;
      weights[j] += coefficient ** 2;
    }
  }
  for (let j = 0; j < pcm.length; j++) {
    if (weights[j] === 0) throw new Error('A source sample is outside the render window.');
    pcm[j] /= weights[j];
  }
  return pcm;
}

export function synthesize(grid, mask) {
  return render(grid, frame => masked(frame, mask));
}

export function lineSpectrum(frame, plan) {
  const result = {real: frame.real.slice(), imag: frame.imag.slice()};
  for (const bin of plan.frameBins.get(frame.center) ?? []) scalePair(result, bin, plan.gain);
  return result;
}

export function synthesizeLine(grid, plan) {
  return render(grid, frame => lineSpectrum(frame, plan));
}

export function difference(original, render) {
  if (original.length !== render.length) throw new Error('These tracks have different lengths.');
  return original.map((sample, index) => sample - render[index]);
}
