// ReedCut clipping restoration core.
//
// The source is the recorded mono PCM as exact signed 16-bit integer codes.
// A frame is only treated as a possible clipped point when it belongs to a
// run of at least two consecutive samples that are *exactly* the same one of
// the two device flat codes (positive high code / negative low code) inside
// the marked check window. Samples in the protection range, isolated
// threshold codes, every other window sample and everything outside the
// window are copied through unchanged.
//
// Two independent drafts are produced from the same source:
//   reference : an unclipped reference segment + period + phase grid,
//               mapping each defect frame to the reference sample of the
//               same original-frame phase;
//   fit       : least-squares sine/cosine coefficients for user-supplied
//               stable Hz components, fitted on the still-normal samples
//               of the check window, evaluated at the original sample times.
//
// A draft with uncovered phases, too few/rank-deficient fit samples, a
// direction conflict or an out-of-int16 result is reported as blocked with
// structured reasons. Nothing is re-clamped to hide the conflict.

import { readWavCodes } from './wav.mjs';

export const REEDCUT_PROJECT_FORMAT = 'reedcut-project';
export const REEDCUT_PROJECT_VERSION = 1;

export const TEACHING_SPEC = Object.freeze({
  rate: 8000,
  samples: 8000,
  components: [
    { frequency: 500, amplitude: 12500, phase: 0.15, wave: 'sin' },
    { frequency: 875, amplitude: 4500, phase: 0.3, wave: 'cos' },
  ],
  window: { start: 3200, end: 4800 },
  positive: 9000,
  negative: -8500,
  protection: { start: 3700, end: 3720 },
  reference: { start: 3008, length: 64, period: 64, phase: 0 },
  fitFrequencies: [500, 875],
  expected: Object.freeze({
    candidateCount: 650,
    protectedCandidateCount: 7,
    defectCount: 643,
    protectedFlatCount: 8,
    changedSegmentCount: 173,
    reference48Length: 48,
    reference48MissingFrameCount: 168,
    reference48MissingPhases: [52, 53, 54, 58, 59, 60, 61],
  }),
});

export function teachingParams(spec = TEACHING_SPEC) {
  return {
    window: { ...spec.window },
    positive: spec.positive,
    negative: spec.negative,
    protection: { ...spec.protection },
    reference: { ...spec.reference },
    fit: { frequencies: [...spec.fitFrequencies] },
  };
}

// Deterministic teaching recording: the true quantized signal and the
// asymmetrically clipped codes that the ReedCut device would have recorded.
// Clamping covers the whole check window, including the protected range:
// protection is a workbench guarantee over the recorded codes, not a
// generation exception.
export function generateTeachingClip(spec = TEACHING_SPEC) {
  const trueCodes = new Int16Array(spec.samples);
  const codes = new Int16Array(spec.samples);
  for (let n = 0; n < spec.samples; n++) {
    const t = n / spec.rate;
    let x = 0;
    for (const c of spec.components) {
      const angle = 2 * Math.PI * c.frequency * t + c.phase;
      x += c.amplitude * (c.wave === 'cos' ? Math.cos(angle) : Math.sin(angle));
    }
    const q = Math.round(x);
    trueCodes[n] = q;
    codes[n] = q;
  }
  for (let n = spec.window.start; n < spec.window.end; n++) {
    codes[n] = Math.max(spec.negative, Math.min(spec.positive, codes[n]));
  }
  return { rate: spec.rate, trueCodes, codes };
}

// ---------------------------------------------------------------------------
// Small deterministic helpers
// ---------------------------------------------------------------------------

export function mod(n, m) {
  return ((n % m) + m) % m;
}

function asInt(value, label) {
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
    const v = Number(value);
    if (Number.isInteger(v)) return v;
  }
  throw new Error(`${label} must be a whole sample frame or integer code.`);
}

export function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function fnv1aHex(input) {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function sourceFingerprint(source) {
  const codes = source.codes;
  const bytes = new Uint8Array(codes.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < codes.length; i++) view.setInt16(i * 2, codes[i], true);
  return fnv1aHex(`reedcut-source:${source.rate}:${codes.length}:`) + fnv1aHex(bytes);
}

export function paramsFingerprint(params) {
  return fnv1aHex('reedcut-params:' + stableStringify(params));
}

export function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x2000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + chunk, bytes.length)));
  }
  return btoaShim(binary);
}

function btoaShim(binary) {
  if (typeof globalThis.btoa === 'function') return globalThis.btoa(binary);
  return Buffer.from(binary, 'binary').toString('base64');
}

export function base64ToBytes(base64) {
  const binary = typeof globalThis.atob === 'function'
    ? globalThis.atob(base64)
    : Buffer.from(base64, 'base64').toString('binary');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function cloneParams(params) {
  return {
    window: { start: asInt(params.window?.start, 'Window start'), end: asInt(params.window?.end, 'Window end') },
    positive: asInt(params.positive, 'Positive flat code'),
    negative: asInt(params.negative, 'Negative flat code'),
    protection: { start: asInt(params.protection?.start, 'Protection start'), end: asInt(params.protection?.end, 'Protection end') },
    reference: {
      start: asInt(params.reference?.start, 'Reference start'),
      length: asInt(params.reference?.length, 'Reference length'),
      period: asInt(params.reference?.period, 'Period samples'),
      phase: asInt(params.reference?.phase, 'Phase offset'),
    },
    fit: {
      frequencies: Array.isArray(params.fit?.frequencies)
        ? params.fit.frequencies.map(f => (typeof f === 'string' ? Number(f) : f))
        : [],
    },
  };
}

// Validate the parameter shape against the source length. Returns structured
// errors instead of throwing so a draft can report every problem at once.
export function validateParams(params, length, { requireReference = false, requireFit = false, rate = 8000 } = {}) {
  const errors = [];
  let p;
  try { p = cloneParams(params); }
  catch (error) { return { params: null, errors: [{ code: 'PARAM_TYPE', message: error.message }] }; }

  const inRange = (v, label) => {
    if (v < 0 || v > length) errors.push({ code: 'WINDOW_RANGE', message: `${label} ${v} is outside the ${length}-sample source.` });
  };
  if (!(p.window.start < p.window.end)) errors.push({ code: 'WINDOW_RANGE', message: 'Check window start must be before its end.' });
  else { inRange(p.window.start, 'Window start'); inRange(p.window.end, 'Window end'); }
  if (p.positive < -32768 || p.positive > 32767) errors.push({ code: 'THRESHOLD_CODE', message: 'Positive flat code must be a signed 16-bit integer.' });
  if (p.negative < -32768 || p.negative > 32767) errors.push({ code: 'THRESHOLD_CODE', message: 'Negative flat code must be a signed 16-bit integer.' });
  if (p.positive <= p.negative) errors.push({ code: 'THRESHOLD_CODE', message: 'The positive (high) flat code must be greater than the negative (low) flat code.' });
  if (!(p.protection.start < p.protection.end)) errors.push({ code: 'PROTECTION_RANGE', message: 'Protection start must be before its end.' });
  else { inRange(p.protection.start, 'Protection start'); inRange(p.protection.end, 'Protection end'); }
  if (p.reference.period < 1) errors.push({ code: 'REFERENCE_PERIOD', message: 'Period sample count must be a positive integer.' });
  if (p.reference.length < 1) errors.push({ code: 'REFERENCE_LENGTH', message: 'Reference length must be a positive integer.' });
  if (requireReference) {
    const r = p.reference;
    if (r.start < 0 || r.start >= length) errors.push({ code: 'REFERENCE_RANGE', message: `Reference start ${r.start} is outside the source.` });
    if (r.start + r.length > length) errors.push({ code: 'REFERENCE_RANGE', message: `Reference [${r.start},${r.start + r.length}) extends past the ${length}-sample source.` });
  }
  if (requireFit) {
    const freqs = p.fit.frequencies;
    if (!freqs.length) errors.push({ code: 'FIT_FREQUENCIES', message: 'Enter at least one stable component frequency in hertz.' });
    for (const f of freqs) {
      if (!Number.isFinite(f) || f <= 0) errors.push({ code: 'FIT_FREQUENCIES', message: `Component frequency ${f} must be a positive number of hertz.` });
      else if (f >= rate / 2) errors.push({ code: 'FIT_FREQUENCIES', message: `Component ${f} Hz is at or above Nyquist for this ${rate} Hz source.` });
    }
  }
  return { params: p, errors };
}

// ---------------------------------------------------------------------------
// Detection: maximal exact-code runs inside the check window
// ---------------------------------------------------------------------------

export function detectRuns(codes, params) {
  const p = params;
  const runs = [];
  const candidateList = [];
  const candidateSet = new Set();
  const { start: w0, end: w1 } = p.window;
  for (const [code, direction] of [[p.positive, 1], [p.negative, -1]]) {
    let i = w0;
    while (i < w1) {
      if (codes[i] !== code) { i++; continue; }
      let j = i + 1;
      while (j < w1 && codes[j] === code) j++;
      const run = { code, direction, start: i, end: j, length: j - i, clipped: j - i >= 2 };
      runs.push(run);
      if (run.clipped) {
        for (let k = i; k < j; k++) {
          candidateSet.add(k);
          candidateList.push({ index: k, code, direction, runStart: i, runEnd: j });
        }
      }
      i = j;
    }
  }
  runs.sort((a, b) => a.start - b.start || a.code - b.code);
  candidateList.sort((a, b) => a.index - b.index);
  return { runs, candidateList, candidateSet };
}

export function contiguousSegments(indices) {
  const sorted = [...indices].sort((a, b) => a - b);
  const segments = [];
  for (const index of sorted) {
    const last = segments[segments.length - 1];
    if (last && last.end === index) last.end = index + 1;
    else segments.push({ start: index, end: index + 1, length: 1 });
    if (last && last.end === index + 1) last.length = last.end - last.start;
  }
  return segments;
}

// Full repair plan: candidates split by the protection guarantee, plus every
// threshold-code sample inside protection (including isolated ones) so the
// report can prove the protected flat tops were left alone.
export function planRepair(codes, params) {
  const detection = detectRuns(codes, params);
  const { start: p0, end: p1 } = params.protection;
  const defects = [];
  const protectedCandidates = [];
  for (const candidate of detection.candidateList) {
    if (candidate.index >= p0 && candidate.index < p1) protectedCandidates.push(candidate);
    else defects.push(candidate);
  }
  const protectedFlatSamples = [];
  for (let i = p0; i < p1; i++) {
    if (codes[i] === params.positive || codes[i] === params.negative) {
      protectedFlatSamples.push({ index: i, code: codes[i] });
    }
  }
  return {
    ...detection,
    defects,
    defectSet: new Set(defects.map(d => d.index)),
    protectedCandidates,
    protectedFlatSamples,
  };
}

function extrema(codes, indices) {
  let max = { value: -Infinity, frame: -1 };
  let min = { value: Infinity, frame: -1 };
  for (const i of indices) {
    if (codes[i] > max.value) max = { value: codes[i], frame: i };
    if (codes[i] < min.value) min = { value: codes[i], frame: i };
  }
  return { max: max.frame < 0 ? null : max, min: min.frame < 0 ? null : min };
}

function baseReport(source, output, plan, params) {
  const changedIndices = [];
  for (let i = 0; i < source.codes.length; i++) {
    if (output[i] !== source.codes[i]) changedIndices.push(i);
  }
  const restoredIndices = plan.defects.map(d => d.index);
  const restored = extrema(output, restoredIndices);
  const whole = extrema(output, Array.from({ length: output.length }, (_, i) => i));
  const positiveFrames = plan.defects.filter(d => d.direction === 1).map(d => d.index);
  const negativeFrames = plan.defects.filter(d => d.direction === -1).map(d => d.index);
  return {
    changedCount: changedIndices.length,
    changedFrames: changedIndices,
    changedSegments: contiguousSegments(changedIndices),
    plannedSegments: contiguousSegments(plan.defects.map(d => d.index)),
    candidateCount: plan.candidateList.length,
    defectCount: plan.defects.length,
    protectedCandidateCount: plan.protectedCandidates.length,
    protectedFlatCount: plan.protectedFlatSamples.length,
    protectedFlatSamples: plan.protectedFlatSamples,
    protection: { ...params.protection, length: params.protection.end - params.protection.start },
    positiveDefectCount: positiveFrames.length,
    negativeDefectCount: negativeFrames.length,
    restoredPeak: restored.max,
    restoredValley: restored.min,
    outputPeak: whole.max,
    outputValley: whole.min,
  };
}

function draftEnvelope(kind, source, params, report, errors, warnings, codes) {
  return {
    kind,
    ok: errors.length === 0 && !!codes,
    createdAt: Date.now(),
    binding: { sourceFingerprint: sourceFingerprint(source), paramsFingerprint: paramsFingerprint(params) },
    params,
    report: { ...report, errors, warnings },
    codes: codes ?? null,
  };
}

// ---------------------------------------------------------------------------
// Draft one: same-phase periodic reference
// ---------------------------------------------------------------------------

export function buildReferenceDraft(source, inputParams) {
  const length = source.codes.length;
  const { params, errors } = validateParams(inputParams, length, { requireReference: true, rate: source.rate });
  const warnings = [];
  if (!params) {
    return draftEnvelope('reference', source, inputParams, {}, errors, warnings, null);
  }
  const plan = planRepair(source.codes, params);

  const r = params.reference;
  // Phase grid: frame n has phase (n - phase) mod period. Reference sample
  // r0 at frame reference.start + r0 carries that same phase key.
  const phaseToSample = new Map();
  const phaseConflicts = [];
  for (let k = 0; k < r.length; k++) {
    const frame = r.start + k;
    const phase = mod(frame - r.phase, r.period);
    const value = source.codes[frame];
    if (phaseToSample.has(phase) && phaseToSample.get(phase).value !== value) {
      phaseConflicts.push({ phase, frames: [phaseToSample.get(phase).frame, frame] });
    } else {
      phaseToSample.set(phase, { index: k, frame, value });
    }
  }
  if (phaseConflicts.length) {
    warnings.push({ code: 'REFERENCE_PHASE_REPEAT_MISMATCH', message: 'Reference samples sharing a phase disagree; the first occurrence is used.', details: phaseConflicts.slice(0, 20) });
  }

  const missing = new Map(); // phase -> frames
  const resolution = new Map(); // defect index -> reference frame
  const directionConflicts = [];
  for (const defect of plan.defects) {
    const phase = mod(defect.index - r.phase, r.period);
    const ref = phaseToSample.get(phase);
    if (!ref) {
      if (!missing.has(phase)) missing.set(phase, []);
      missing.get(phase).push(defect.index);
      continue;
    }
    resolution.set(defect.index, ref.frame);
    const restored = ref.value;
    if (defect.direction === 1 && restored < params.positive) {
      directionConflicts.push({ frame: defect.index, code: source.codes[defect.index], restored, threshold: params.positive, direction: 'positive' });
    }
    if (defect.direction === -1 && restored > params.negative) {
      directionConflicts.push({ frame: defect.index, code: source.codes[defect.index], restored, threshold: params.negative, direction: 'negative' });
    }
  }

  if (missing.size) {
    const missingPhases = [...missing.keys()].sort((a, b) => a - b);
    const missingFrames = [...missing.values()].flat().sort((a, b) => a - b);
    errors.push({
      code: 'REFERENCE_PHASE_UNCOVERED',
      message: `The reference does not cover ${missing.size} phase(s) needed by ${missingFrames.length} defect frame(s).`,
      details: { missingPhases, missingFrameCount: missingFrames.length, missingFrames, byPhase: Object.fromEntries([...missing].map(([phase, frames]) => [phase, frames])) },
    });
  }
  if (directionConflicts.length) {
    errors.push({ code: 'RESTORATION_DIRECTION_CONFLICT', message: `${directionConflicts.length} restored point(s) conflict with the clipping direction; no new clipping was applied.`, details: directionConflicts.slice(0, 200) });
  }

  let output = null;
  if (!missing.size && !directionConflicts.length) {
    output = new Int16Array(source.codes);
    for (const [index, refFrame] of resolution) output[index] = source.codes[refFrame];
  }
  const report = baseReport(source, output ?? source.codes, plan, params);
  report.resolution = { period: r.period, phaseOffset: r.phase, coveredPhases: phaseToSample.size, referenceLength: r.length };
  return draftEnvelope('reference', source, params, report, errors, warnings, output);
}

// ---------------------------------------------------------------------------
// Draft two: least-squares sine/cosine component fit on normal window samples
// ---------------------------------------------------------------------------

function solveLinear(matrix, rhs) {
  const k = rhs.length;
  const m = matrix.map((row, i) => [...row, rhs[i]]);
  const pivotScale = Math.max(1, ...matrix.map((row, i) => Math.abs(row[i])));
  let rank = 0;
  for (let col = 0; col < k; col++) {
    let pivot = col;
    for (let row = col + 1; row < k; row++) {
      if (Math.abs(m[row][col]) > Math.abs(m[pivot][col])) pivot = row;
    }
    if (Math.abs(m[pivot][col]) <= 1e-11 * pivotScale) continue;
    [m[col], m[pivot]] = [m[pivot], m[col]];
    const divisor = m[col][col];
    for (let j = col; j <= k; j++) m[col][j] /= divisor;
    for (let row = 0; row < k; row++) {
      if (row === col) continue;
      const factor = m[row][col];
      if (factor === 0) continue;
      for (let j = col; j <= k; j++) m[row][j] -= factor * m[col][j];
    }
    rank++;
  }
  if (rank < k) return { ok: false, rank };
  return { ok: true, rank, coefficients: m.map(row => row[k]) };
}

export function buildFitDraft(source, inputParams) {
  const length = source.codes.length;
  const { params, errors } = validateParams(inputParams, length, { requireFit: true, rate: source.rate });
  const warnings = [];
  if (!params) {
    return draftEnvelope('fit', source, inputParams, {}, errors, warnings, null);
  }
  const plan = planRepair(source.codes, params);
  const frequencies = [...new Set(params.fit.frequencies.map(f => Number(f).valueOf()))].filter(f => Number.isFinite(f) && f > 0 && f < source.rate / 2);
  const k = frequencies.length * 2;

  // Still-normal samples of the check window: everything except the run>=2
  // flat candidates. Isolated threshold codes, protection samples and other
  // ordinary samples remain eligible (they are also the samples the output
  // preserves verbatim).
  const trainIndices = [];
  const isolatedThreshold = [];
  for (let n = params.window.start; n < params.window.end; n++) {
    if (plan.candidateSet.has(n)) continue;
    trainIndices.push(n);
    if (source.codes[n] === params.positive || source.codes[n] === params.negative) {
      isolatedThreshold.push({ index: n, code: source.codes[n] });
    }
  }
  if (isolatedThreshold.length) {
    warnings.push({ code: 'FIT_ISOLATED_THRESHOLD_SAMPLES', message: `${isolatedThreshold.length} isolated threshold-code sample(s) in the window were retained and used as fit samples.`, details: isolatedThreshold.slice(0, 100) });
  }
  if (trainIndices.length < k) {
    errors.push({ code: 'FIT_TOO_FEW_SAMPLES', message: `Only ${trainIndices.length} normal window samples are available for ${k} sine/cosine coefficients; at least ${k} are required.`, details: { trainCount: trainIndices.length, coefficients: k } });
  }

  const columns = frequencies.map(f => [
    n => Math.cos(2 * Math.PI * f * n / source.rate),
    n => Math.sin(2 * Math.PI * f * n / source.rate),
  ]).flat();

  let coefficients = null;
  let rank = 0;
  let residualRms = null;
  let maxAbsResidual = null;
  if (trainIndices.length >= k) {
    const gram = Array.from({ length: k }, () => new Float64Array(k));
    const rhs = new Float64Array(k);
    for (const n of trainIndices) {
      const x = columns.map(column => column(n));
      const y = source.codes[n];
      for (let i = 0; i < k; i++) {
        rhs[i] += x[i] * y;
        for (let j = 0; j < k; j++) gram[i][j] += x[i] * x[j];
      }
    }
    const solved = solveLinear(gram.map(row => [...row]), [...rhs]);
    rank = solved.rank;
    if (!solved.ok) {
      errors.push({ code: 'FIT_RANK_DEFICIENT', message: `The component design matrix is rank ${rank} of ${k}; frequencies are indistinguishable or samples are insufficient.` });
    } else {
      coefficients = solved.coefficients;
      let sumSq = 0;
      maxAbsResidual = 0;
      for (const n of trainIndices) {
        let model = 0;
        const x = columns.map(column => column(n));
        for (let i = 0; i < k; i++) model += coefficients[i] * x[i];
        const residual = model - source.codes[n];
        sumSq += residual * residual;
        maxAbsResidual = Math.max(maxAbsResidual, Math.abs(residual));
      }
      residualRms = Math.sqrt(sumSq / trainIndices.length);
    }
  }

  const directionConflicts = [];
  const outOfRange = [];
  const restoredValues = new Map();
  if (coefficients) {
    for (const defect of plan.defects) {
      const t = defect.index / source.rate; // original sample time
      let model = 0;
      for (let c = 0; c < frequencies.length; c++) {
        const f = frequencies[c];
        model += coefficients[2 * c] * Math.cos(2 * Math.PI * f * t)
               + coefficients[2 * c + 1] * Math.sin(2 * Math.PI * f * t);
      }
      const value = Math.round(model);
      if (!Number.isInteger(value) || value < -32768 || value > 32767) {
        outOfRange.push({ frame: defect.index, predicted: model, rounded: value });
        continue;
      }
      restoredValues.set(defect.index, value);
      if (defect.direction === 1 && value < params.positive) {
        directionConflicts.push({ frame: defect.index, code: source.codes[defect.index], restored: value, threshold: params.positive, direction: 'positive' });
      }
      if (defect.direction === -1 && value > params.negative) {
        directionConflicts.push({ frame: defect.index, code: source.codes[defect.index], restored: value, threshold: params.negative, direction: 'negative' });
      }
    }
  }
  if (outOfRange.length) {
    errors.push({ code: 'RESTORATION_OUT_OF_INT16', message: `${outOfRange.length} fitted restoration value(s) do not fit a real signed 16-bit code; nothing was saturated.`, details: outOfRange.slice(0, 200) });
  }
  if (directionConflicts.length) {
    errors.push({ code: 'RESTORATION_DIRECTION_CONFLICT', message: `${directionConflicts.length} restored point(s) conflict with the clipping direction; no new clipping was applied.`, details: directionConflicts.slice(0, 200) });
  }

  let output = null;
  if (!errors.length) {
    output = new Int16Array(source.codes);
    for (const [index, value] of restoredValues) output[index] = value;
  }
  const report = baseReport(source, output ?? source.codes, plan, params);
  report.fit = {
    frequencies,
    trainCount: trainIndices.length,
    coefficientCount: k,
    rank,
    residualRms,
    maxAbsResidual,
    coefficients: frequencies.map((f, c) => {
      const cosine = coefficients ? coefficients[2 * c] : null;
      const sine = coefficients ? coefficients[2 * c + 1] : null;
      return {
        frequency: f,
        cosine,
        sine,
        amplitude: cosine == null ? null : Math.hypot(cosine, sine),
        phaseDegrees: cosine == null ? null : Math.atan2(sine, cosine) * 180 / Math.PI,
      };
    }),
  };
  return draftEnvelope('fit', source, params, report, errors, warnings, output);
}

export function buildDraft(kind, source, params) {
  return kind === 'reference' ? buildReferenceDraft(source, params) : buildFitDraft(source, params);
}

// ---------------------------------------------------------------------------
// Session: one source, two current drafts, binding-based download gating and
// editable parameter projects that reopen against the same source.
// ---------------------------------------------------------------------------

export function createReedCutSession() {
  const state = {
    source: null,
    params: teachingParams(),
    drafts: { reference: null, fit: null },
    pendingProject: null,
  };

  function sourceBinding(source = state.source) {
    return source ? {
      name: source.name ?? 'source.wav',
      rate: source.rate,
      length: source.codes.length,
      fingerprint: sourceFingerprint(source),
    } : null;
  }

  return {
    state,
    loadSource(source) {
      if (!source || !(source.codes instanceof Int16Array) || !validRateLocal(source.rate)) {
        throw new Error('ReedCut needs mono 16-bit PCM codes at 8–48 kHz.');
      }
      state.source = { name: source.name ?? 'source.wav', rate: source.rate, codes: source.codes, wavBytes: source.wavBytes ?? null };
      state.drafts = { reference: null, fit: null };
      return sourceBinding();
    },
    setParams(next) {
      state.params = {
        window: { ...next.window },
        positive: next.positive,
        negative: next.negative,
        protection: { ...next.protection },
        reference: { ...next.reference },
        fit: { frequencies: [...(next.fit?.frequencies ?? [])] },
      };
      return paramsFingerprint(state.params);
    },
    getParams() { return state.params; },
    getSource() { return state.source; },
    currentBinding() {
      return { source: sourceBinding(), paramsFingerprint: paramsFingerprint(state.params) };
    },
    isCurrent(draft) {
      if (!draft || !state.source) return false;
      return draft.binding.sourceFingerprint === sourceFingerprint(state.source)
        && draft.binding.paramsFingerprint === paramsFingerprint(state.params);
    },
    generate(kind) {
      if (!state.source) throw new Error('Open the ReedCut source WAV first.');
      if (kind !== 'reference' && kind !== 'fit') throw new Error(`Unknown draft kind ${kind}.`);
      const draft = buildDraft(kind, state.source, state.params);
      state.drafts[kind] = draft;
      return draft;
    },
    getDraft(kind) { return state.drafts[kind] ?? null; },
    // The only supported way to obtain a downloadable draft. Stale or blocked
    // drafts are refused; callers show the structured reasons instead.
    downloadCodes(kind) {
      const draft = state.drafts[kind];
      if (!draft) throw new Error(`Generate the ${kind} draft before downloading.`);
      if (!this.isCurrent(draft)) {
        const error = new Error('The source, protection or restoration parameters changed after this draft was generated. Regenerate the draft before downloading.');
        error.code = 'STALE_DRAFT';
        throw error;
      }
      if (!draft.ok || !draft.codes) {
        const error = new Error(`The ${kind} draft is blocked and cannot be downloaded: ${draft.report.errors.map(e => e.code).join(', ') || 'validation failed'}.`);
        error.code = 'BLOCKED_DRAFT';
        error.reasons = draft.report.errors;
        throw error;
      }
      return draft.codes;
    },
    exportProject() {
      const binding = sourceBinding();
      return {
        format: REEDCUT_PROJECT_FORMAT,
        version: REEDCUT_PROJECT_VERSION,
        savedAt: new Date().toISOString(),
        source: {
          ...binding,
          wavBase64: state.source?.wavBytes ? bytesToBase64(state.source.wavBytes) : null,
        },
        params: state.params,
      };
    },
    // Restore a saved parameter project. Embedded WAV bytes restore the same
    // source outright; otherwise the project waits for the matching source.
    importProject(project) {
      if (!project || project.format !== REEDCUT_PROJECT_FORMAT || project.version !== REEDCUT_PROJECT_VERSION) {
        throw new Error('This is not a ReedCut parameter project.');
      }
      if (project.source?.wavBase64) {
        const bytes = base64ToBytes(project.source.wavBase64);
        const decoded = readWavCodes(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
        this.loadSource({ name: project.source.name ?? 'project-source.wav', rate: decoded.rate, codes: decoded.codes, wavBytes: bytes });
        this.setParams(project.params);
        state.pendingProject = null;
        return { applied: true, sourceRestored: true };
      }
      if (state.source && project.source?.fingerprint === sourceFingerprint(state.source)) {
        this.setParams(project.params);
        state.pendingProject = null;
        return { applied: true, sourceRestored: false };
      }
      state.pendingProject = project;
      return { applied: false, needsSource: true, expected: project.source ?? null };
    },
    consumePendingProject() {
      const project = state.pendingProject;
      if (!project) return null;
      if (state.source && project.source?.fingerprint === sourceFingerprint(state.source)) {
        this.setParams(project.params);
        state.pendingProject = null;
        return { applied: true };
      }
      return { applied: false, expected: project.source ?? null };
    },
  };
}

function validRateLocal(rate) {
  return Number.isInteger(rate) && rate >= 8000 && rate <= 48000;
}
