// Test material: a real mono clip with two short tones at adjacent frequencies.
// The tones land on exact FFT bins for the reference window so the target bin
// and its protected neighbor can be checked against actual recorded frequencies.

export const FIXTURE_RATE = 8000;

export function sineBurst(rate, length, frequency, start, end, amplitude = 0.25, fadeMs = 8) {
  const pcm = new Float64Array(length);
  const a = Math.max(0, Math.round(start * rate));
  const b = Math.min(length, Math.round(end * rate));
  const fade = Math.max(1, Math.round(fadeMs / 1000 * rate));
  for (let i = a; i < b; i++) {
    const into = i - a;
    const envelope = Math.min(1, into / fade, (b - 1 - i) / fade);
    pcm[i] = amplitude * envelope * Math.sin(2 * Math.PI * frequency * i / rate);
  }
  return pcm;
}

export function addInto(base, ...layers) {
  const pcm = new Float64Array(base);
  for (const layer of layers) for (let i = 0; i < pcm.length; i++) pcm[i] += layer[i] ?? 0;
  return pcm;
}

// Interview-style carrier: a steady low voice band with mild amplitude shaping,
// kept well away from the two short cue tones.
export function interviewCarrier(rate, length) {
  const pcm = new Float64Array(length);
  for (let i = 0; i < length; i++) {
    const t = i / rate;
    const envelope = 0.5 + 0.5 * Math.sin(Math.PI * Math.min(1, t / (length / rate)));
    pcm[i] = 0.12 * envelope *
      (Math.sin(2 * Math.PI * 180 * t) + 0.45 * Math.sin(2 * Math.PI * 360 * t) + 0.2 * Math.sin(2 * Math.PI * 540 * t));
  }
  return pcm;
}

// Default fixture: 2 s mono interview carrier plus two short tones three bins
// apart at the 512-point reference window (46.875 Hz), leaving one bin of
// frequency margin between the 3-bin cue mask and the protected neighbor tone.
export function buildFixture({
  rate = FIXTURE_RATE,
  seconds = 2,
  referenceSize = 512,
  targetBin = 128,
  start = 0.305,
  end = 0.445,
  gapBins = 3,
} = {}) {
  const length = Math.round(rate * seconds);
  const spacing = rate / referenceSize;
  const targetFrequency = targetBin * spacing;
  const guardFrequency = (targetBin + gapBins) * spacing;
  const carrier = interviewCarrier(rate, length);
  const target = sineBurst(rate, length, targetFrequency, start, end);
  const guard = sineBurst(rate, length, guardFrequency, start, end);
  return {
    rate,
    pcm: addInto(carrier, target, guard),
    cue: {start, end, targetFrequency, guardFrequency, spacing, referenceSize, targetBin, gapBins},
  };
}
