// Multi-resolution patrol levels. The budget unit is one windowed FFT,
// regardless of window size, so the ledger counts real analysis work.
export const LEVELS = [
  {id:'coarse', size:256,  hop:128, label:'coarse 256/128'},
  {id:'medium', size:512,  hop:128, label:'medium 512/128'},
  {id:'fine',   size:1024, hop:256, label:'fine 1024/256'},
];

export const levelById = id => {
  const level = LEVELS.find(entry => entry.id === id);
  if (!level) throw new Error(`Unknown analysis level ${id}.`);
  return level;
};

// Frame centers lie on hop multiples inside [startSample, endSample).
// Segment boundaries are aligned to the hop so adjacent segments tile
// the timeline without duplicate or missing frames.
export function alignStart(sample, hop) {
  return Math.max(0, Math.ceil(sample / hop) * hop);
}

export function frameCount(startSample, endSample, hop) {
  if (endSample <= startSample) return 0;
  const first = alignStart(startSample, hop);
  if (first >= endSample) return 0;
  return Math.floor((endSample - 1 - first) / hop) + 1;
}

// Effective resolution of a level at the given sample rate.
export function resolutionOf(level, rate) {
  return {
    timeMs: level.size / rate * 1000,
    hopMs: level.hop / rate * 1000,
    freqHz: rate / level.size,
  };
}
