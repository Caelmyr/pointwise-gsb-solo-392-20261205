// Budgeted patrol detector. A component is measured from actual spectrum
// frames; heatmap rendering never creates a finding on its own.

export const DETECTOR = {
  floorK: 8,        // active bins must clear median + k * MAD of frame noise
  minFrames: 2,     // reject single-frame speckle
  minCells: 4,      // a real alarm covers several time/frequency cells
  minSnr: 3,        // peak magnitude must clear the robust floor by this factor
  sweepBins: 4,     // peak trajectory spanning at least this many bins is a sweep
  transientFrames: 3,
};

export function magnitude(frame, bin) {
  return Math.hypot(frame.real[bin], frame.imag[bin]) / frame.real.length;
}

function quantile(sorted, q) {
  const at = (sorted.length - 1) * q;
  const low = Math.floor(at), high = Math.ceil(at);
  return low === high ? sorted[low] : sorted[low] + (sorted[high] - sorted[low]) * (at - low);
}

// Per-frame robust noise floor measured across frequency bins. A tone or
// sweep occupies only a few bins, so the upper-tail quantile of each frame's
// bin magnitudes tracks the noise even when every frame contains signal;
// per-frame thresholds also follow any slow noise-level changes.
export function noiseFloors(frames, bins) {
  const floors = new Float64Array(bins);
  if (!frames.length) return floors;
  const levels = new Float64Array(bins - 1);
  const frameThresholds = new Float64Array(frames.length);
  for (let t = 0; t < frames.length; t++) {
    for (let bin = 1; bin < bins; bin++) levels[bin - 1] = magnitude(frames[t], bin);
    const sorted = Float64Array.from(levels).sort();
    const median = quantile(sorted, 0.5);
    const deviations = Float64Array.from(sorted, value => Math.abs(value - median)).sort();
    const mad = quantile(deviations, 0.5);
    // Median + k*MAD of the frame's own bin magnitudes is a robust high tail.
    frameThresholds[t] = median + DETECTOR.floorK * mad;
  }
  const threshold = quantile(Float64Array.from(frameThresholds).sort(), 0.75);
  for (let bin = 1; bin < bins; bin++) floors[bin] = threshold;
  floors[0] = Infinity; // DC is never an alarm band
  return floors;
}

export function toDb(value) {
  return 20 * Math.log10(value + 1e-12);
}

// Parabolic interpolation around the peak bin gives a sub-bin frequency
// estimate that only makes sense on a real, measured frame.
export function interpolatedPeak(frame, peakBin) {
  const {real, imag} = frame;
  const bins = real.length;
  const left = peakBin > 0 ? Math.hypot(real[peakBin - 1], imag[peakBin - 1]) / bins : 0;
  const center = Math.hypot(real[peakBin], imag[peakBin]) / bins;
  const right = peakBin < bins / 2 - 1 ? Math.hypot(real[peakBin + 1], imag[peakBin + 1]) / bins : 0;
  const shift = (left - right) / (2 * (left - 2 * center + right) || 1);
  return {bin: peakBin + shift, magnitude: center};
}

// Group active time/frequency cells into 8-connected components.
function components(frames, floors, bins) {
  const timeCount = frames.length;
  const active = Array.from({length: timeCount}, () => new Uint8Array(bins));
  for (let t = 0; t < timeCount; t++) {
    for (let bin = 1; bin < bins; bin++) {
      if (magnitude(frames[t], bin) > floors[bin]) active[t][bin] = 1;
    }
  }
  const labels = Array.from({length: timeCount}, () => new Int32Array(bins).fill(-1));
  const members = [];
  const queue = [];
  for (let t = 0; t < timeCount; t++) {
    for (let bin = 1; bin < bins; bin++) {
      if (!active[t][bin] || labels[t][bin] !== -1) continue;
      const id = members.length;
      members.push([]);
      labels[t][bin] = id;
      queue.push([t, bin]);
      while (queue.length) {
        const [ct, cb] = queue.pop();
        members[id].push([ct, cb]);
        for (let dt = -1; dt <= 1; dt++) {
          const nt = ct + dt;
          if (nt < 0 || nt >= timeCount) continue;
          for (let db = -1; db <= 1; db++) {
            if (!dt && !db) continue;
            const nb = cb + db;
            if (nb < 1 || nb >= bins || !active[nt][nb] || labels[nt][nb] !== -1) continue;
            labels[nt][nb] = id;
            queue.push([nt, nb]);
          }
        }
      }
    }
  }
  return members;
}

// Split a steady (non-sweep) component into separate peaks when its
// time-averaged spectrum contains local maxima separated by a real valley.
// The search band is widened beyond the active cells so a second tone that
// the global floor leaves just outside the component is still resolved.
function splitPeaks(frames, tMin, tMax, lo, hi, floors) {
  const frameCount = tMax - tMin + 1;
  const profile = new Float64Array(hi - lo + 1);
  for (let t = tMin; t <= tMax; t++) {
    for (let bin = lo; bin <= hi; bin++) profile[bin - lo] += magnitude(frames[t], bin);
  }
  for (let i = 0; i < profile.length; i++) profile[i] /= frameCount;
  const maxima = [];
  for (let i = 1; i < profile.length - 1; i++) {
    if (profile[i] > profile[i - 1] && profile[i] >= profile[i + 1]) maxima.push(i);
  }
  const strong = maxima.filter(offset => profile[offset] > DETECTOR.minSnr * floors[lo + offset]);
  if (strong.length < 2) return null;
  const resolved = [];
  for (let p = 0; p < strong.length; p++) {
    const offset = strong[p];
    let valleyDepth = 0;
    let leftEdge = p === 0 ? 0 : strong[p - 1];
    let rightEdge = p === strong.length - 1 ? profile.length - 1 : strong[p + 1];
    if (p > 0) {
      let valleyAt = offset, valley = Infinity;
      for (let i = strong[p - 1] + 1; i < offset; i++) {
        if (profile[i] < valley) { valley = profile[i]; valleyAt = i; }
      }
      valleyDepth = Math.max(valleyDepth, valley);
      leftEdge = valleyAt;
    }
    if (p < strong.length - 1) {
      let valleyAt = offset, valley = Infinity;
      for (let i = offset + 1; i < strong[p + 1]; i++) {
        if (profile[i] < valley) { valley = profile[i]; valleyAt = i; }
      }
      valleyDepth = Math.max(valleyDepth, valley);
      rightEdge = valleyAt;
    }
    // Each peak must stand at least 25% above the deepest separating valley.
    if (profile[offset] >= 1.25 * valleyDepth) {
      resolved.push({peakBin: lo + offset, binMin: lo + leftEdge, binMax: lo + rightEdge});
    }
  }
  return resolved.length >= 2 ? resolved : null;
}

// Merge components that overlap in time and touch in frequency, so close
// tones split into separate components by a sub-floor valley are regrouped.
function mergeGroups(groups) {
  const merged = groups.map(cells => {
    let tMin = Infinity, tMax = -Infinity, binMin = Infinity, binMax = -Infinity;
    for (const [t, bin] of cells) {
      tMin = Math.min(tMin, t); tMax = Math.max(tMax, t);
      binMin = Math.min(binMin, bin); binMax = Math.max(binMax, bin);
    }
    return {tMin, tMax, binMin, binMax, cells: cells.length};
  });
  const union = [];
  for (const group of merged) {
    const partner = union.find(other =>
      group.tMin <= other.tMax && other.tMin <= group.tMax &&
      group.binMin <= other.binMax + 2 && other.binMin <= group.binMax + 2);
    if (partner) {
      partner.tMin = Math.min(partner.tMin, group.tMin);
      partner.tMax = Math.max(partner.tMax, group.tMax);
      partner.binMin = Math.min(partner.binMin, group.binMin);
      partner.binMax = Math.max(partner.binMax, group.binMax);
      partner.cells += group.cells;
    } else {
      union.push({...group});
    }
  }
  return union;
}

function buildFinding({frames, id, rate, size, tMin, tMax, binMin, binMax, segmentStart, endSample, span, frameSpan, peakBin}) {
  let peak = {t: tMin, bin: peakBin ?? binMin, value: -1};
  for (let t = tMin; t <= tMax; t++) {
    for (let bin = binMin; bin <= binMax; bin++) {
      const value = magnitude(frames[t], bin);
      if (value > peak.value) peak = {t, bin, value};
    }
  }
  let kind = 'tone';
  if (span >= DETECTOR.sweepBins) kind = 'sweep';
  else if (frameSpan < DETECTOR.transientFrames) kind = 'transient';
  const peakFrame = frames[peak.t];
  const refined = interpolatedPeak(peakFrame, peak.bin);
  const firstCenter = frames[tMin].center, lastCenter = frames[tMax].center;
  const startSample = Math.max(segmentStart, firstCenter - size / 2);
  const stopSample = Math.min(endSample, lastCenter + size / 2);
  return {
    id: `${id}-pending`,
    kind,
    level: id,
    verified: id !== 'coarse',
    startSample,
    endSample: stopSample,
    start: startSample / rate,
    end: stopSample / rate,
    lowHz: binMin * rate / size,
    highHz: (binMax + 1) * rate / size,
    peakHz: refined.bin * rate / size,
    peakDb: toDb(refined.magnitude),
    frameSpan,
    trajectorySpanBins: span,
    peakFrame: {
      center: peakFrame.center,
      start: peakFrame.start,
      level: peakFrame.level ?? id,
      size,
      rate,
      real: Float64Array.from(peakFrame.real),
      imag: Float64Array.from(peakFrame.imag),
    },
  };
}

// Measure every component found in one frame grid. The grid may be a full
// coarse pass or a finer verification segment.
export function detect(frames, {rate, size, id, segmentStart = 0, segmentEnd = null}) {
  if (!frames.length) return [];
  const bins = size / 2 + 1;
  const floors = noiseFloors(frames, bins);
  const groups = components(frames, floors, bins);
  const endSample = segmentEnd ?? frames[frames.length - 1].center + size / 2;
  const findings = [];
  for (const group of mergeGroups(groups)) {
    const {tMin, tMax} = group;
    let {binMin, binMax} = group;
    if (group.cells < DETECTOR.minCells) continue;
    const frameSpan = tMax - tMin + 1;
    if (frameSpan < DETECTOR.minFrames) continue;
    let peak = {t: tMin, bin: binMin, value: -1};
    for (let t = tMin; t <= tMax; t++) {
      for (let bin = binMin; bin <= binMax; bin++) {
        const value = magnitude(frames[t], bin);
        if (value > peak.value) peak = {t, bin, value};
      }
    }
    // Component-level SNR: isolated noise speckles barely clear their own
    // floor, while coherent alarms exceed it several times over.
    if (peak.value < DETECTOR.minSnr * floors[peak.bin]) continue;
    // Peak-bin trajectory over time decides steady tone versus sweep.
    const trajectory = [];
    for (let t = tMin; t <= tMax; t++) {
      let bestBin = binMin, bestValue = -1;
      for (let bin = binMin; bin <= binMax; bin++) {
        const value = magnitude(frames[t], bin);
        if (value > bestValue) { bestValue = value; bestBin = bin; }
      }
      trajectory.push(bestBin);
    }
    const span = Math.max(...trajectory) - Math.min(...trajectory);
    const base = {frames, id, rate, size, tMin, tMax, segmentStart, endSample, span, frameSpan};
    if (span < DETECTOR.sweepBins) {
      const lo = Math.max(1, binMin - 2);
      const hi = Math.min(bins - 1, binMax + 2);
      const split = splitPeaks(frames, tMin, tMax, lo, hi, floors);
      if (split) {
        for (const part of split) {
          const finding = buildFinding({...base, binMin: part.binMin, binMax: part.binMax, peakBin: part.peakBin});
          finding.id = `${id}-${findings.length}`;
          findings.push(finding);
        }
        continue;
      }
    }
    const finding = buildFinding({...base, binMin, binMax});
    finding.id = `${id}-${findings.length}`;
    findings.push(finding);
  }
  return findings;
}

// Distance used to attach a finer verification component to a coarse one.
export function overlapScore(a, b) {
  const timeOverlap = Math.max(0, Math.min(a.endSample, b.endSample) - Math.max(a.startSample, b.startSample));
  const freqOverlap = Math.max(0, Math.min(a.highHz, b.highHz) - Math.max(a.lowHz, b.lowHz));
  return timeOverlap * (freqOverlap + 1);
}
