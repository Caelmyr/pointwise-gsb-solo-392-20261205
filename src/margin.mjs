// Two-layer time/frequency masking with seam-margin planning and export audits.
//
// Every layer is defined twice so it can be checked against both axes:
//   - recording time: requested seconds plus the frame-center samples actually
//     touched, and the resulting sample span that may legally change;
//   - actual frequency: requested hertz plus the bins and true bin-edge hertz.
import {analyze} from './analysis.mjs';
import {transform} from './fft.mjs';

export const db = (ratio) => 10 * Math.log10(Math.max(ratio, 1e-12));
export const energy = (values) => {
  let total = 0;
  for (const v of values) total += v * v;
  return total;
};
const frameCenter = (index, hop) => index * hop;

// Closest frame index whose center is at or after a time in seconds.
export function firstFrameAt(grid, seconds) {
  return Math.max(0, Math.ceil((seconds * grid.rate - grid.size / 2) / grid.hop));
}
// Frames whose window overlaps the requested end: the frame starts before the
// end and its center is at or before the end (interior or one edge frame).
export function lastFrameCovering(grid, seconds) {
  return Math.min(grid.frames.length - 1,
    Math.floor((seconds * grid.rate + grid.size / 2 - 1e-9) / grid.hop));
}
export function binsFor(grid, low, high) {
  return {
    first: Math.max(1, Math.ceil(low * grid.size / grid.rate)),
    last: Math.min(grid.size / 2 - 1, Math.floor(high * grid.size / grid.rate)),
  };
}

function validateSpec(spec) {
  if (![spec.start, spec.end, spec.low, spec.high, spec.gain].every(Number.isFinite) ||
    spec.end <= spec.start || spec.high <= spec.low || spec.gain < 0 || spec.gain > 1) {
    throw new Error(`Layer "${spec.label}" has an invalid time range, frequency range, or gain.`);
  }
}

// A layer plan pinned to the frame centers and bins that will really be scaled.
export function planLayer(grid, spec) {
  validateSpec(spec);
  const {first, last} = binsFor(grid, spec.low, spec.high);
  const frameFirst = firstFrameAt(grid, spec.start);
  const frameLast = Math.max(frameFirst, lastFrameCovering(grid, spec.end));
  // Naive center rule: frames whose center falls inside the requested times.
  const naiveFirst = Math.max(0, Math.ceil(spec.start * grid.rate / grid.hop));
  const naiveLast = Math.min(grid.frames.length - 1,
    Math.floor((spec.end * grid.rate - 1e-9) / grid.hop));
  return {
    label: spec.label,
    startSecond: spec.start,
    endSecond: spec.end,
    lowHertz: spec.low,
    highHertz: spec.high,
    gain: spec.gain,
    binFirst: first,
    binLast: last,
    binLowHertz: first * grid.rate / grid.size,
    binHighHertz: (last + 1) * grid.rate / grid.size,
    frameFirst,
    frameLast,
    naiveFirst: Math.min(naiveFirst, naiveLast),
    naiveLast,
    centerFirstSample: frameCenter(frameFirst, grid.hop),
    centerLastSample: frameCenter(frameLast, grid.hop),
    // Hard time guard boundary: edge-frame window portions reachable by an
    // overlapping interior frame stay source-restored; only the outer half of
    // each edge window may change. Samples outside this span never change.
    spanFirstSample: frameCenter(frameFirst, grid.hop) - grid.hop / 2,
    spanLastSample: frameCenter(frameLast, grid.hop) + grid.hop / 2 - 1,
  };
}

// Per-frame gain multiplier of a layer under the two edge strategies.
function frameGain(layer, frameIndex, hop, mode) {
  if (mode === 'naive') {
    return frameIndex >= layer.naiveFirst && frameIndex <= layer.naiveLast ? layer.gain : 1;
  }
  return frameIndex >= layer.frameFirst && frameIndex <= layer.frameLast ? layer.gain : 1;
}

export function renderStrategy(grid, layers, mode) {
  const pcm = new Float64Array(grid.length);
  const weights = new Float64Array(grid.length);
  for (let index = 0; index < grid.frames.length; index++) {
    const gains = new Float64Array(grid.size).fill(1);
    for (const layer of layers) {
      const gain = frameGain(layer, index, grid.hop, mode);
      if (gain === 1) continue;
      for (let bin = layer.binFirst; bin <= layer.binLast; bin++) {
        gains[bin] *= gain;
        const mirror = (grid.size - bin) % grid.size;
        if (mirror !== bin) gains[mirror] *= gain;
      }
    }
    const frame = grid.frames[index];
    const real = Float64Array.from(frame.real, (value, bin) => value * gains[bin]);
    const imag = Float64Array.from(frame.imag, (value, bin) => value * gains[bin]);
    transform(real, imag, true);
    for (let i = 0; i < grid.size; i++) {
      const j = frame.start + i;
      if (j < 0 || j >= grid.length) continue;
      const coefficient = grid.window[i];
      pcm[j] += real[i] * coefficient;
      weights[j] += coefficient ** 2;
    }
  }
  for (let j = 0; j < grid.length; j++) pcm[j] /= weights[j];
  return pcm;
}

// Enforce the hard time guard: every sample outside the approved spans is put
// back to its exact source value, so outside-region samples cannot change at all.
export function applyHardGuard(sourcePcm, rendered, spans) {
  const pcm = new Float64Array(rendered);
  const inside = new Uint8Array(pcm.length);
  for (const span of spans) {
    const a = Math.max(0, span.first);
    const b = Math.min(pcm.length - 1, span.last);
    for (let j = a; j <= b; j++) inside[j] = 1;
  }
  for (let j = 0; j < pcm.length; j++) if (!inside[j]) pcm[j] = sourcePcm[j];
  return pcm;
}

// Frame-based band energy: sum |X[k]|^2 over a fixed list of frame centers by
// re-windowing the rendered PCM exactly like the original analysis, so source
// and render are measured through identical windows.
function frameBandEnergy(grid, pcm, bins, frameIndexes) {
  let total = 0;
  for (const index of frameIndexes) {
    const center = index * grid.hop;
    // Direct DFT on the small protected band; source and render use identical
    // windowing and frame centers so the energies are directly comparable.
    for (let bin = bins.first; bin <= bins.last; bin++) {
      let re = 0, im = 0;
      for (let i = 0; i < grid.size; i++) {
        const j = center - grid.size / 2 + i;
        const value = (j >= 0 && j < pcm.length ? pcm[j] : 0) * grid.window[i];
        const angle = -2 * Math.PI * bin * i / grid.size;
        re += value * Math.cos(angle);
        im += value * Math.sin(angle);
      }
      total += re * re + im * im;
    }
  }
  return total;
}

function strategyMetrics(grid, source, layers, rendered) {
  const spans = layers.map((layer) => ({first: layer.spanFirstSample, last: layer.spanLastSample}));
  let outsideError = 0;
  for (let j = 0; j < source.length; j++) {
    if (spans.some((span) => j >= span.first && j <= span.last)) continue;
    outsideError += (rendered[j] - source[j]) ** 2;
  }
  const cue = layers.find((layer) => layer.label === 'cue');
  const targetBins = {first: cue.binFirst, last: cue.binLast};
  const neighborBins = {first: cue.binLast + 1, last: cue.binLast + 1};
  // Fixed frame lists, identical for both strategies: interior frames are those
  // whose centers fall in the requested cue times; seam frames are the extra
  // full-coverage edge frames the naive rule never processes.
  const interior = [];
  for (let i = cue.naiveFirst; i <= cue.naiveLast; i++) interior.push(i);
  const seam = [];
  for (let i = cue.frameFirst; i <= cue.frameLast; i++) {
    if (i < cue.naiveFirst || i > cue.naiveLast) seam.push(i);
  }
  const sourceTarget = frameBandEnergy(grid, source, targetBins, interior);
  const renderTarget = frameBandEnergy(grid, rendered, targetBins, interior);
  const sourceNeighbor = frameBandEnergy(grid, source, neighborBins, interior);
  const renderNeighbor = frameBandEnergy(grid, rendered, neighborBins, interior);
  const seamSource = frameBandEnergy(grid, source, targetBins, seam);
  const seamRender = frameBandEnergy(grid, rendered, targetBins, seam);
  return {
    outsideErrorDb: db(outsideError / (energy(source) || 1e-12)),
    cueRemainingDb: db(renderTarget / (sourceTarget || 1e-12)),
    neighborLossDb: -db(renderNeighbor / (sourceNeighbor || 1e-12)),
    seamLeakDb: db(seamRender / (seamSource || 1e-12)),
  };
}

// Run the full two-pass audit over the ordinary long window and shorter ones.
export function auditPlan(source, layerSpecs, {
  windowSizes = [512, 256, 128],
  allowedNeighborLossDb = 1,
  allowedCueRemainingDb = -20,
  allowedOutsideErrorDb = -120,
  sourceHash = null,
  sourceLabel = 'interview',
  silenceFloorDb = null,
} = {}) {
  const rows = [];
  let chosen = null;
  for (const size of windowSizes) {
    const hop = size / 4;
    const grid = analyze(source, size, hop);
    const layers = layerSpecs.map((spec) => planLayer(grid, spec));
    const spans = layers.map((layer) => ({first: layer.spanFirstSample, last: layer.spanLastSample}));
    for (const mode of ['naive', 'guarded']) {
      let rendered = renderStrategy(grid, layers, mode);
      if (mode === 'guarded') rendered = applyHardGuard(source.pcm, rendered, spans);
      const metrics = strategyMetrics(grid, source.pcm, layers, rendered);
      const compliant = mode === 'guarded' &&
        metrics.neighborLossDb <= allowedNeighborLossDb &&
        metrics.cueRemainingDb <= allowedCueRemainingDb &&
        metrics.outsideErrorDb <= allowedOutsideErrorDb;
      const timeMarginMs = (layers.reduce((widest, layer) =>
        Math.max(widest, layer.spanLastSample - layer.spanFirstSample + 1), 0) / source.rate) * 1000;
      rows.push({
        windowSize: size,
        hop,
        mode,
        timeMarginMs,
        frequencySpacingHz: source.rate / size,
        metrics,
        compliant,
      });
      if (compliant && (!chosen || timeMarginMs < chosen.timeMarginMs)) {
        chosen = {windowSize: size, hop, mode, timeMarginMs, layers, grid, rendered, metrics};
      }
    }
  }
  return {
    sourceHash,
    sourceLabel,
    silenceFloorDb,
    allowedNeighborLossDb,
    allowedCueRemainingDb,
    allowedOutsideErrorDb,
    rows,
    chosen,
    sealed: Boolean(chosen),
  };
}

// Recompute a source-specific silence floor; never reuse one from another file.
export function silenceFloor(source) {
  const grid = analyze(source);
  let total = 0;
  for (const frame of grid.frames) {
    for (let bin = 1; bin < grid.size / 2; bin++) total += frame.real[bin] ** 2 + frame.imag[bin] ** 2;
  }
  return db(total / (grid.frames.length * grid.size / 2));
}
