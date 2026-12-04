const EPSILON = 1e-9;

export function lineFrequency(time, anchors) {
  if (!anchors?.length || time < anchors[0].time || time > anchors.at(-1).time) return null;
  for (let index = 0; index < anchors.length - 1; index++) {
    const left = anchors[index], right = anchors[index + 1];
    if (time <= right.time) {
      return left.frequency + (time - left.time) / (right.time - left.time) * (right.frequency - left.frequency);
    }
  }
  return anchors.at(-1).frequency;
}

export function normalizeAnchors(anchors, rate, duration) {
  if (!Array.isArray(anchors) || anchors.length < 2) throw new Error('Place a start anchor and an end anchor, then render.');
  const list = anchors.map((anchor, index) => {
    const time = anchor?.time, frequency = anchor?.frequency;
    if (!Number.isFinite(time) || !Number.isFinite(frequency)) throw new Error(`Anchor ${index + 1} needs a time and a frequency.`);
    if (time < 0 || time > duration) throw new Error(`Anchor ${index + 1} is outside the recording.`);
    if (frequency < 0 || frequency > rate / 2) throw new Error(`Anchor ${index + 1} is outside the recorded band.`);
    return {time, frequency};
  }).sort((left, right) => left.time - right.time);
  for (let index = 1; index < list.length; index++) {
    if (list[index].time <= list[index - 1].time) throw new Error('Two anchors share a time; move one of them sideways.');
  }
  return list;
}

export function normalizeKeep(keep, grid) {
  if (!keep) return null;
  const {start, end, low, high} = keep;
  const duration = grid.length / grid.rate;
  if (![start, end, low, high].every(Number.isFinite) || start < 0 || end <= start || end > duration ||
      low < 0 || high <= low || high > grid.rate / 2) {
    throw new Error('The protected region needs a valid time and frequency range inside the recording.');
  }
  const first = Math.max(0, Math.ceil(low * grid.size / grid.rate - EPSILON));
  const last = Math.min(grid.size / 2, Math.floor(high * grid.size / grid.rate + EPSILON));
  if (first > last) throw new Error('The protected region contains no analysis bins.');
  return {start, end, low, high, first, last};
}

export function makeLinePlan(grid, {anchors, halfWidth, gain, keep}) {
  const list = normalizeAnchors(anchors, grid.rate, grid.length / grid.rate);
  if (!Number.isFinite(halfWidth) || halfWidth <= 0 || halfWidth > grid.rate / 2) throw new Error('Choose a positive half-width in hertz.');
  if (!Number.isFinite(gain) || gain < 0 || gain > 1) throw new Error('Choose a remaining level from 0 to 100 percent.');
  const protectedRegion = normalizeKeep(keep, grid);
  const binHz = grid.rate / grid.size;
  const topBin = grid.size / 2;
  const rows = [];
  const frameBins = new Map();
  for (const frame of grid.frames) {
    const time = frame.center / grid.rate;
    const lineHz = lineFrequency(time, list);
    if (lineHz == null || time < list[0].time || time >= list.at(-1).time) continue;
    const bandFirst = Math.max(0, Math.min(topBin, Math.ceil((lineHz - halfWidth) / binHz - EPSILON)));
    const bandLast = Math.max(0, Math.min(topBin, Math.floor((lineHz + halfWidth) / binHz + EPSILON)));
    const insideKeep = Boolean(protectedRegion && time >= protectedRegion.start && time < protectedRegion.end);
    const keepFirst = insideKeep ? Math.max(bandFirst, protectedRegion.first) : 1;
    const keepLast = insideKeep ? Math.min(bandLast, protectedRegion.last) : 0;
    const suppressed = [];
    const yielded = [];
    for (let bin = bandFirst; bin <= bandLast; bin++) {
      if (bin >= keepFirst && bin <= keepLast) yielded.push(bin);
      else suppressed.push(bin);
    }
    frameBins.set(frame.center, suppressed);
    rows.push({
      center: frame.center, time, lineHz, bandFirst, bandLast, suppressed, yielded,
      suppressedHz: suppressed.map(bin => bin * binHz),
      yieldedHz: yielded.map(bin => bin * binHz),
    });
  }
  if (!rows.length) throw new Error('No analysis window falls between the first and last anchor.');
  const collisions = rows.filter(row => row.yielded.length);
  return {
    kind: 'line', gain, halfWidth, anchors: list, keep: protectedRegion, binHz,
    frameBins, rows, collisions,
    suppressedBinCount: rows.reduce((total, row) => total + row.suppressed.length, 0),
    yieldedBinCount: collisions.reduce((total, row) => total + row.yielded.length, 0),
  };
}

export function makeRectanglePlan(grid, mask) {
  const binHz = grid.rate / grid.size;
  const rows = grid.frames
    .filter(frame => frame.center >= mask.a && frame.center < mask.b)
    .map(frame => {
      const suppressed = [];
      for (let bin = mask.first; bin <= mask.last; bin++) suppressed.push(bin);
      return {
        center: frame.center, time: frame.center / grid.rate, bandFirst: mask.first, bandLast: mask.last,
        suppressed, suppressedHz: suppressed.map(bin => bin * binHz), yielded: [], yieldedHz: [],
      };
    });
  return {
    kind: 'rectangle', gain: mask.gain, binHz, mask, rows, collisions: [],
    suppressedBinCount: rows.reduce((total, row) => total + row.suppressed.length, 0),
    yieldedBinCount: 0,
  };
}
