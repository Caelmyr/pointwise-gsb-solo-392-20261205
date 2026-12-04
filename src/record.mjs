export function createRecord({source, rectangle, line, measurements, settings}) {
  const round = value => (value == null ? null : Math.round(value * 1e6) / 1e6);
  const windowEntry = row => ({
    time: round(row.time), center: row.center, centerHz: round(row.lineHz ?? row.centerHz ?? null),
    firstBin: row.bandFirst ?? null, lastBin: row.bandLast ?? null,
    suppressedBins: row.suppressed.map(round),
    suppressedHz: (row.suppressedHz ?? []).map(round),
    yieldedBins: (row.yielded ?? []).map(round),
    yieldedHz: (row.yieldedHz ?? []).map(round),
  });
  const planEntry = plan => ({
    kind: plan.kind, gain: plan.gain, halfWidth: plan.halfWidth ?? null,
    anchors: plan.anchors ?? null,
    keep: plan.keep ? {start: plan.keep.start, end: plan.keep.end, low: plan.keep.low,
      high: plan.keep.high, firstBin: plan.keep.first, lastBin: plan.keep.last} : null,
    suppressedBinCount: plan.suppressedBinCount,
    yieldedBinCount: plan.yieldedBinCount,
    collisionWindows: (plan.collisions ?? []).map(row => ({
      time: round(row.time), centerHz: round(row.lineHz),
      suppressedBins: row.suppressed.map(round), suppressedHz: row.suppressedHz.map(round),
      yieldedBins: row.yielded.map(round), yieldedHz: row.yieldedHz.map(round),
    })),
    windows: plan.rows.map(windowEntry),
  });
  const measurementEntry = check => ({
    key: check.key, label: check.label, kind: check.kind, start: check.start, end: check.end,
    windows: check.windows, method: check.method,
    original: {mean: round(check.original.mean)},
    versions: Object.fromEntries(Object.entries(check.versions).map(([name, value]) => [name, value && {
      mean: round(value.mean), ratio: round(value.ratio), threshold: value.threshold,
      direction: value.direction, pass: value.pass,
      frames: (check.frames ?? []).map(frame => ({time: round(frame.time), frequency: round(frame.frequency),
        original: round(frame.original), [name]: round(frame[name])})),
    }])),
  });
  return {
    format: 'reedcut-record', formatVersion: 1, generated: new Date().toISOString(),
    source: {name: source.name, rate: source.rate, samples: source.length,
      duration: round(source.length / source.rate),
      analysis: {window: source.size, hop: source.hop, binHz: round(source.rate / source.size)}},
    settings: {...settings, line: line ? {anchors: line.anchors, halfWidth: line.halfWidth,
      gain: line.gain, keep: line.keep} : null},
    plans: {rectangle: rectangle && planEntry(rectangle), line: line && planEntry(line)},
    measurements: measurements.map(measurementEntry),
  };
}
