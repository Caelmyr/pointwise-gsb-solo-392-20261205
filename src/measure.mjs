import {lineFrequency} from './line.mjs';

export function projectiveAmplitude(pcm, frame, rate, frequency, window) {
  const phaseStep = 2 * Math.PI * frequency / rate;
  let real = 0, imag = 0;
  for (let i = 0; i < window.length; i++) {
    const index = frame.start + i;
    if (index < 0 || index >= pcm.length) continue;
    const value = pcm[index] * window[i];
    real += value * Math.cos(phaseStep * i);
    imag += value * Math.sin(phaseStep * i);
  }
  return Math.hypot(real, imag);
}

function projectionRows(grid, start, end, frequencyOfTime) {
  const rows = [];
  for (const frame of grid.frames) {
    const time = frame.center / grid.rate;
    if (time < start || time >= end) continue;
    const frequency = frequencyOfTime(time);
    if (frequency == null || !Number.isFinite(frequency)) continue;
    rows.push({frame, time, frequency});
  }
  return rows;
}

export function measurementChecks(settings = {}) {
  const headStart = settings.headStart ?? .64;
  const headEnd = settings.headEnd ?? .92;
  const tone = settings.tone ?? 1250;
  return [
    {key: 'whistle-head', kind: 'line', label: `Whistle head ${headStart}–${headEnd} s`,
      start: headStart, end: headEnd, limit: .22},
    {key: 'tone', kind: 'tone', label: `${tone} Hz ${headStart}–${headEnd} s`,
      start: headStart, end: headEnd, frequency: tone, limit: .90},
    {key: 'whistle-tail', kind: 'line', label: `Whistle tail ${settings.tailStart ?? 1.24}–${settings.tailEnd ?? 1.42} s`,
      start: settings.tailStart ?? 1.24, end: settings.tailEnd ?? 1.42, limit: .22},
  ];
}

export function validateChecks(checks, duration) {
  for (const check of checks) {
    if (![check.start, check.end].every(Number.isFinite) || check.start < 0 || check.end <= check.start || check.end > duration) {
      throw new Error('Each measurement window needs a start and an end inside the recording.');
    }
    if (check.kind === 'tone' && (!Number.isFinite(check.frequency) || check.frequency <= 0)) {
      throw new Error('The reference tone needs a positive frequency.');
    }
  }
  return checks;
}

export function checkFrequency(check, time, anchors) {
  return check.kind === 'line' ? lineFrequency(time, anchors) : check.frequency;
}

export function measureOne(grid, original, versions, check, anchors) {
  const rows = projectionRows(grid, check.start, check.end, time => checkFrequency(check, time, anchors));
  const names = Object.keys(versions);
  if (!rows.length) {
    return {
      key: check.key, label: check.label, kind: check.kind, start: check.start, end: check.end,
      windows: 0, method: check.kind === 'line'
        ? 'Moving projection at the interpolated anchor frequency, one per analysis window.'
        : 'Projection at the fixed reference frequency, one per analysis window.',
      original: {mean: null}, versions: Object.fromEntries(names.map(name => [name, null]),), frames: [],
      available: false,
    };
  }
  const samples = {original: []};
  for (const name of names) samples[name] = [];
  const frames = rows.map(({frame, time, frequency}) => {
    const before = projectiveAmplitude(original, frame, grid.rate, frequency, grid.window);
    samples.original.push(before);
    const row = {time, frequency, original: before};
    for (const name of names) {
      const pcm = versions[name];
      row[name] = pcm ? projectiveAmplitude(pcm, frame, grid.rate, frequency, grid.window) : null;
      if (pcm) samples[name].push(row[name]);
    }
    return row;
  });
  const mean = values => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
  const baseline = mean(samples.original);
  const reports = {};
  for (const name of names) {
    if (!versions[name]) { reports[name] = null; continue; }
    const observed = mean(samples[name]);
    const ratio = baseline > 0 ? observed / baseline : (observed > 0 ? Infinity : 1);
    reports[name] = {mean: observed, ratio,
      threshold: check.limit, direction: check.kind === 'line' ? 'atMost' : 'atLeast',
      pass: check.kind === 'line' ? ratio <= check.limit : ratio >= check.limit};
  }
  return {
    key: check.key, label: check.label, kind: check.kind, start: check.start, end: check.end,
    windows: rows.length, method: check.kind === 'line'
      ? 'Moving projection at the interpolated anchor frequency, one per analysis window.'
      : 'Projection at the fixed reference frequency, one per analysis window.',
    original: {mean: baseline}, versions: reports, frames,
  };
}

export function measureComparison(grid, original, versions, checks, anchors) {
  return checks.map(check => measureOne(grid, original, versions, check, anchors));
}
