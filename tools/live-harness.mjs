#!/usr/bin/env node
// Live-feed verification harness: feeds the teaching WAV into the streaming
// repair in unequal chunks whose boundaries deliberately cross the whistle
// path near the protected 1250 Hz line, then writes playable WAV files and a
// machine-readable report. Run: node tools/live-harness.mjs [outDir]
import {mkdirSync, writeFileSync, readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {readWav, writeWav} from '../src/wav.mjs';
import {analyze} from '../src/analysis.mjs';
import {makeMask} from '../src/mask.mjs';
import {createStreamingRepair} from '../src/stream.mjs';
import {evaluateStream, residualDb} from '../src/metrics.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = resolve(process.argv[2] ?? join(root, 'live-out'));
mkdirSync(outDir, {recursive: true});

const teaching = readWav(readFileSync(join(root, 'data', 'teaching-whistle.wav')).buffer);
const {rate, pcm} = teaching;
const region = {start: .416, end: 1.52, low: 850, high: 1500, gain: .08};
const fullMask = makeMask(analyze(teaching), region);

// At 8 kHz the whistle crosses 1250 Hz (the protected line active 0.55-1.05 s)
// around t = 0.416 + (1250-890)/(1445-890) * 1.104 ~= 1.13 s. Chunk boundaries
// are placed on both sides of that crossing, then continue irregular.
const crossingChunks = [
  Math.round(.90 * rate), Math.round(.07 * rate), Math.round(.16 * rate),
  Math.round(.05 * rate), 251, 77, 130, 3, 200, 64,
];

// Protected steady lines: 250 and 625 Hz run through the whole file and sit
// below the 850 Hz band edge, so they must survive every regime untouched.
const protectedLines = [
  {frequency: 250, start: .1, end: .4, label: 'steady 250 Hz line'},
  {frequency: 625, start: .1, end: .4, label: 'steady 625 Hz line'},
];

function feed({deadline, chunkSizes, lengthSamples, label, residualLimitDb, lineLimitDb, maskOverride}) {
  const source = lengthSamples == null ? pcm : pcm.slice(0, lengthSamples);
  // A truncated stream still carries the original repair band; the engine
  // reports any mask time beyond what it ever receives as lost scope.
  const mask = maskOverride ?? (lengthSamples == null ? fullMask : makeMask(analyze({rate, pcm: source}), {
    ...region, end: Math.min(region.end, source.length / rate - 1e-12),
  }));
  const stream = createStreamingRepair({rate, mask, deadline});
  const pieces = [];
  let pos = 0;
  let k = 0;
  let lastChunkSize = 0;
  while (pos < source.length) {
    const size = chunkSizes[k % chunkSizes.length];
    const end = Math.min(source.length, pos + size);
    pieces.push(stream.push(source.slice(pos, end)));
    lastChunkSize = end - pos;
    pos = end;
    k++;
  }
  const tail = stream.flush();
  pieces.push(tail.samples);
  const repaired = new Float64Array(pieces.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const piece of pieces) {
    repaired.set(piece, offset);
    offset += piece.length;
  }
  const file = `live-${label}.wav`;
  writeFileSync(join(outDir, file), Buffer.from(writeWav(rate, repaired)));
  const evaluation = evaluateStream({
    original: source, repaired, rate, maskRegion: region,
    protectedLines, residualLimitDb, lineLimitDb,
  });
  // The 1250 Hz line lives inside the repair band while it sounds (0.55-1.05 s):
  // measure how much of it survives, separately from the fully protected lines.
  const insideLine = evaluateStream({
    original: source, repaired, rate, maskRegion: region,
    protectedLines: [{frequency: 1250, start: .6, end: 1.0}],
    residualLimitDb, lineLimitDb: 30,
  });
  const totalBypassed = tail.report.bypassRanges.reduce((n, r) => n + r.to - r.from + 1, 0);
  return {
    label,
    file,
    deadlineSamples: deadline,
    deadlineSeconds: deadline / rate,
    chunkSizes: chunkSizes.slice(),
    inputSamples: source.length,
    outputSamples: repaired.length,
    lastChunkSamples: lastChunkSize,
    report: tail.report,
    totalBypassedSamples: totalBypassed,
    measurement: {
      residualDb: evaluation.residual.db,
      residualLimitDb,
      residualPass: evaluation.pass.residual,
      protectedLines: evaluation.lines,
      lineLimitDb,
      linesPass: evaluation.pass.lines,
      inBandLine1250DeltaDb: insideLine.lines[0].db,
      clicks: evaluation.jumps.count,
      maxJump: evaluation.jumps.maxJump,
      clickThreshold: evaluation.jumps.threshold,
      jumpsPass: evaluation.pass.jumps,
    },
  };
}

const scenarios = [
  feed({
    label: 'full-quality', deadline: 511, chunkSizes: crossingChunks,
    residualLimitDb: -20, lineLimitDb: 1e-5,
  }),
  feed({
    label: 'tight-256', deadline: 256, chunkSizes: crossingChunks,
    residualLimitDb: -18, lineLimitDb: .5,
  }),
  feed({
    label: 'extreme-96', deadline: 96, chunkSizes: crossingChunks,
    residualLimitDb: -6, lineLimitDb: .5,
  }),
  // Shortened final chunk: cut 400 samples before the mask end at 1.52 s. The
  // original band is retained so the unapplied tail is measured, not hidden.
  feed({
    label: 'truncated', deadline: 256, chunkSizes: crossingChunks,
    lengthSamples: Math.round(1.47 * rate), maskOverride: fullMask,
    residualLimitDb: -18, lineLimitDb: .5,
  }),
];

// Re-read every written file to verify it is a playable WAV and round-trips.
for (const scenario of scenarios) {
  const reread = readWav(readFileSync(join(outDir, scenario.file)).buffer);
  scenario.roundTrip = {
    rateOk: reread.rate === rate,
    samplesOk: reread.pcm.length === scenario.outputSamples,
    firstSamples: [...reread.pcm.slice(0, 4)],
  };
}

writeFileSync(join(outDir, 'report.json'), JSON.stringify({
  source: 'data/teaching-whistle.wav',
  rate,
  region,
  protectedLines: protectedLines.map(({label, ...rest}) => rest),
  scenarios,
}, null, 2));

for (const s of scenarios) {
  const m = s.measurement;
  console.log(`\n[${s.label}]  D=${s.deadlineSamples} samples (${s.deadlineSeconds * 1000} ms)  -> ${s.file}`);
  console.log(`  output ${s.outputSamples} samples, algorithmic wait ${s.report.algorithmicWaitSamples}` +
    ` (${(s.report.algorithmicWaitSeconds * 1000).toFixed(2)} ms), tail flush wait ${s.report.tailWaitSamples}` +
    ` (${(s.report.tailWaitSeconds * 1000).toFixed(2)} ms)`);
  console.log(`  partial-coverage ${s.report.partialSamples}, dry bypass ${s.totalBypassedSamples},` +
    ` zero-padded tail ${s.report.zeroPadSamples}, unapplied mask ${s.report.unappliedMaskSeconds.toFixed(3)} s`);
  console.log(`  whistle residual ${m.residualDb.toFixed(2)} dB (limit ${m.residualLimitDb}, pass ${m.residualPass})`);
  for (const line of m.protectedLines) {
    console.log(`  protected ${line.frequency} Hz line delta ${line.db.toExponential(2)} dB (pass ${Math.abs(line.db) <= m.lineLimitDb})`);
  }
  console.log(`  in-band 1250 Hz line delta ${m.inBandLine1250DeltaDb.toFixed(2)} dB, clicks ${m.clicks}, max jump ${m.maxJump.toFixed(4)}`);
  console.log(`  WAV round trip: rate ${s.roundTrip.rateOk}, samples ${s.roundTrip.samplesOk}`);
}
console.log(`\nReport and WAV files written to ${outDir}`);
