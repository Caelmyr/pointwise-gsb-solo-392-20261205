import {analyze} from './analysis.mjs';

/**
 * Verification measurements shared by the live workbench and the node harness.
 * All energies are windowed frame energies of the same 512/128 grid, so the
 * original and the repaired render are compared on identical frames.
 */
export function frameEnergy(grid, {start, end, low, high}) {
  const a = Math.round(start * grid.rate);
  const b = Math.round(end * grid.rate);
  const first = Math.max(1, Math.ceil(low * grid.size / grid.rate));
  const last = Math.min(grid.size / 2 - 1, Math.floor(high * grid.size / grid.rate));
  let energy = 0;
  let used = 0;
  for (const frame of grid.frames) {
    if (frame.center < a || frame.center >= b) continue;
    for (let bin = first; bin <= last; bin++) {
      energy += frame.real[bin] ** 2 + frame.imag[bin] ** 2;
    }
    used++;
  }
  return {energy, frames: used, perFrame: used ? energy / used : 0};
}

export function residualDb(original, repaired, rate, region) {
  const a = frameEnergy(analyze({rate, pcm: original}), region);
  const b = frameEnergy(analyze({rate, pcm: repaired}), region);
  if (!a.energy) return {db: -Infinity, originalEnergy: 0, repairedEnergy: 0, frames: a.frames};
  return {
    db: 10 * Math.log10(b.energy / a.energy),
    originalEnergy: a.energy,
    repairedEnergy: b.energy,
    frames: a.frames,
  };
}

// Hann-windowed single-bin Goertzel level, returned as relative dB between two
// signals measured on the identical interval and frequency.
function goertzelLevel(pcm, rate, frequency, start, end) {
  const a = Math.round(start * rate);
  const b = Math.min(Math.round(end * rate), pcm.length);
  const omega = 2 * Math.PI * frequency / rate;
  const coeff = 2 * Math.cos(omega);
  let power = 0;
  let count = 0;
  for (let block = a; block < b; block += 512) {
    let s1 = 0, s2 = 0;
    const limit = Math.min(block + 512, b);
    for (let n = block; n < limit; n++) {
      const w = 0.5 * (1 - Math.cos(2 * Math.PI * (n - block) / (limit - block)));
      const s0 = pcm[n] * w + coeff * s1 - s2;
      s2 = s1;
      s1 = s0;
    }
    power += s1 ** 2 + s2 ** 2 - coeff * s1 * s2;
    count++;
  }
  return {power: Math.max(0, power), count};
}

export function lineLevelDeltaDb(original, repaired, rate, {frequency, start, end}) {
  const o = goertzelLevel(original, rate, frequency, start, end);
  const r = goertzelLevel(repaired, rate, frequency, start, end);
  if (!o.power) return {db: 0, frequency, start, end, measurable: false};
  return {
    db: 10 * Math.log10(Math.max(r.power, 1e-300) / o.power),
    frequency, start, end, measurable: true,
  };
}

/**
 * Count discontinuities (clicks): sample-to-sample jumps that exceed four
 * times the robust median jump of the original. Chunk boundaries are included
 * so a badly synchronized stream cannot hide jumps between blocks.
 */
export function jumpReport(original, repaired) {
  const jumps = new Float64Array(Math.max(0, repaired.length - 1));
  const reference = new Float64Array(Math.max(0, original.length - 1));
  for (let i = 1; i < repaired.length; i++) jumps[i - 1] = Math.abs(repaired[i] - repaired[i - 1]);
  for (let i = 1; i < original.length; i++) reference[i - 1] = Math.abs(original[i] - original[i - 1]);
  const sorted = Float64Array.from(reference).sort();
  const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
  const threshold = Math.max(4 * median, 1e-4);
  const clicks = [];
  for (let i = 0; i < jumps.length; i++) {
    if (jumps[i] > threshold) clicks.push({index: i + 1, jump: jumps[i], threshold});
  }
  return {
    clicks,
    count: clicks.length,
    threshold,
    maxJump: jumps.length ? Math.max(...jumps) : 0,
  };
}

export function evaluateStream({original, repaired, rate, maskRegion, protectedLines, residualLimitDb, lineLimitDb}) {
  const residual = residualDb(original, repaired, rate, maskRegion);
  const lines = protectedLines.map(line => lineLevelDeltaDb(original, repaired, rate, line));
  const jumps = jumpReport(original, repaired);
  return {
    residual,
    lines,
    jumps,
    pass: {
      residual: residual.db <= residualLimitDb,
      lines: lines.every(line => !line.measurable || Math.abs(line.db) <= lineLimitDb),
      jumps: jumps.count === 0,
    },
    limits: {residualLimitDb, lineLimitDb},
  };
}
