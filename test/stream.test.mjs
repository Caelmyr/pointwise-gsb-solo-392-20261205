import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readWav} from '../src/wav.mjs';
import {analyze} from '../src/analysis.mjs';
import {makeMask} from '../src/mask.mjs';
import {synthesize} from '../src/synthesis.mjs';
import {createStreamingRepair} from '../src/stream.mjs';
import {evaluateStream, residualDb} from '../src/metrics.mjs';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname, join} from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const teaching = readWav(readFileSync(join(here, '..', 'data', 'teaching-whistle.wav')).buffer);

const demoRegion = {start: .416, end: 1.52, low: 850, high: 1500, gain: .08};

function runStream(pcm, rate, deadline, chunkSizes, region = demoRegion, maskOverride) {
  const grid = analyze({rate, pcm});
  const mask = maskOverride ?? makeMask(grid, region);
  const stream = createStreamingRepair({rate, mask, deadline});
  const pieces = [];
  let pos = 0;
  let k = 0;
  while (pos < pcm.length) {
    const size = chunkSizes[k % chunkSizes.length];
    const end = Math.min(pcm.length, pos + size);
    pieces.push(stream.push(pcm.slice(pos, end)));
    pos = end;
    k++;
  }
  const tail = stream.flush();
  pieces.push(tail.samples);
  const out = new Float64Array(pieces.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const piece of pieces) {
    out.set(piece, offset);
    offset += piece.length;
  }
  return {out, report: tail.report, stats: stream.stats()};
}

test('deadline 511 reproduces the offline render bit-for-bit regardless of chunking', () => {
  const {rate, pcm} = teaching;
  const grid = analyze({rate, pcm});
  const mask = makeMask(grid, demoRegion);
  const offline = synthesize(grid, mask);
  for (const chunks of [[1], [37], [128], [511], [1000], [130, 77, 251, 3], [16000]]) {
    const {out, report} = runStream(pcm, rate, 511, chunks);
    assert.equal(out.length, offline.length);
    for (let i = 0; i < out.length; i++) assert.equal(out[i], offline[i], `sample ${i}, chunks ${chunks}`);
    assert.equal(report.partialSamples, 0);
    assert.deepEqual(report.bypassRanges, []);
  }
});

test('full-coverage deadline is partition-independent down to the last bit', () => {
  const {rate, pcm} = teaching;
  const partitions = [[64], [129], [33, 71, 5], [500, 128, 128, 9], [16000]];
  const outputs = partitions.map(chunks => runStream(pcm, rate, 511, chunks).out);
  for (let i = 0; i < outputs[0].length; i++) {
    for (const other of outputs.slice(1)) assert.equal(other[i], outputs[0][i]);
  }
});

test('tighter deadlines trade partition-dependence for latency and still stay bounded', () => {
  const {rate, pcm} = teaching;
  const partitions = [[64], [129], [33, 71, 5], [500, 128, 128, 9]];
  // Early released samples are normalized by whichever frames arrived in time,
  // so chunk alignment can change them; they must never exceed unit amplitude.
  const outputs = partitions.map(chunks => runStream(pcm, rate, 200, chunks).out);
  for (const out of outputs) for (const value of out) assert.ok(Math.abs(value) <= 1 + 1e-12);
  let worst = 0;
  for (let i = 0; i < outputs[0].length; i++) {
    for (const other of outputs.slice(1)) worst = Math.max(worst, Math.abs(other[i] - outputs[0][i]));
  }
  assert.ok(worst <= .05, `partition dependence ${worst}`);
});

test('reported latency is the block-independent algorithmic deadline', () => {
  const {rate, pcm} = teaching;
  const deadline = 256;
  const chunks = [130, 77, 251, 3];
  const {report} = runStream(pcm, rate, deadline, chunks);
  // Algorithmic latency is always the configured deadline, independent of blocks.
  assert.equal(report.algorithmicWaitSamples, deadline);
  assert.equal(report.algorithmicWaitSeconds, deadline / rate);
  // The tail flush drains at most one deadline worth of buffered samples.
  assert.ok(report.tailWaitSamples <= deadline);
  assert.equal(report.tailWaitSeconds, report.tailWaitSamples / rate);
});

test('tight deadline still attenuates the whistle band and preserves nearby tones', () => {
  const {rate, pcm} = teaching;
  const maskRegion = demoRegion;
  // Deadline 200 with fine chunks keeps every sample covered by at least one
  // frame; samples near release time leave with partial frame coverage.
  const {out, report} = runStream(pcm, rate, 200, [64]);
  const result = evaluateStream({
    original: pcm, repaired: out, rate, maskRegion,
    protectedLines: [
      {frequency: 250, start: .1, end: .4},
      {frequency: 625, start: .1, end: .4},
    ],
    residualLimitDb: -18,
    lineLimitDb: .5,
  });
  assert.ok(result.pass.residual, `residual ${result.residual.db} dB`);
  assert.ok(result.pass.lines, JSON.stringify(result.lines));
  assert.ok(report.partialSamples > 0);
  assert.deepEqual(report.bypassRanges, []);
});

test('deadlines below the 127-sample coverage floor dry-pass unreachable samples and report ranges', () => {
  const {rate, pcm} = teaching;
  const {out, report} = runStream(pcm, rate, 64, [128]);
  assert.equal(out.length, pcm.length);
  assert.ok(report.bypassRanges.length > 0);
  assert.deepEqual(report.bypassRanges[0], {from: 0, to: 63});
  let bypassed = 0;
  for (const range of report.bypassRanges) {
    bypassed += range.to - range.from + 1;
    for (let j = range.from; j <= range.to; j++) assert.equal(out[j], pcm[j]);
  }
  assert.ok(bypassed >= 64);
});

test('irregular chunk alignment can push a few early samples below the coverage floor', () => {
  const {rate, pcm} = teaching;
  // With deadline 200 and a 251-sample block, the first seven samples cannot
  // meet any frame in time; they pass through dry and the range is reported.
  const {report} = runStream(pcm, rate, 200, [130, 77, 251, 3]);
  assert.deepEqual(report.bypassRanges, [{from: 0, to: 6}]);
});

test('a shortened final chunk still flushes every sample with offline-style zero padding', () => {
  const {rate, pcm} = teaching;
  const fullGrid = analyze(teaching);
  const fullMask = makeMask(fullGrid, demoRegion);
  const offline = synthesize(fullGrid, fullMask);
  const truncated = pcm.slice(0, pcm.length - 31);
  const truncatedRegion = {...demoRegion, end: truncated.length / rate - 1e-9};
  const truncatedMask = makeMask(analyze({rate, pcm: truncated}), truncatedRegion);
  const {out, report} = runStream(truncated, rate, 511, [128], demoRegion, truncatedMask);
  const offlineTruncated = synthesize(analyze({rate, pcm: truncated}), truncatedMask);
  assert.equal(out.length, truncated.length);
  for (let i = 0; i < out.length; i++) assert.equal(out[i], offlineTruncated[i]);
  assert.equal(report.outputSamples, truncated.length);
  assert.ok(report.zeroPadSamples >= 0);
  assert.ok(report.zeroPadSamples <= 511);
  assert.ok(offline.length > out.length);
});

test('truncation before the mask end reports the never-received mask tail as lost scope', () => {
  const {rate, pcm} = teaching;
  const cutAt = Math.round(1.2 * rate); // mask runs until 1.52 s
  const shortened = pcm.slice(0, cutAt);
  const fullMask = makeMask(analyze(teaching), demoRegion);
  // The original band still targets 1.52 s; the stream never receives that tail.
  const {report} = runStream(shortened, rate, 511, [256], demoRegion, fullMask);
  // Everything received is repaired (the tail is zero-padded); only mask time
  // past the last received sample is permanently outside the stream's scope.
  assert.ok(Math.abs(report.unappliedMaskSeconds - .32) < .005, `got ${report.unappliedMaskSeconds}`);
  assert.equal(report.unappliedMaskSamples, Math.round(report.unappliedMaskSeconds * rate));
});

test('full-quality stream leaves the 250/625 Hz lines untouched and introduces no clicks', () => {
  const {rate, pcm} = teaching;
  const {out} = runStream(pcm, rate, 511, [130, 77, 251, 3]);
  const result = evaluateStream({
    original: pcm, repaired: out, rate, maskRegion: demoRegion,
    protectedLines: [
      {frequency: 250, start: .1, end: .4},
      {frequency: 625, start: .1, end: .4},
    ],
    residualLimitDb: -20,
    lineLimitDb: 1e-5,
  });
  assert.ok(result.pass.lines, JSON.stringify(result.lines));
  assert.equal(result.jumps.count, 0);
});

test('stream rejects invalid deadlines, rates and finite-only PCM', () => {
  const grid = analyze(teaching);
  const mask = makeMask(grid, demoRegion);
  assert.throws(() => createStreamingRepair({rate: 8000, mask, deadline: 0}), /Max wait/);
  assert.throws(() => createStreamingRepair({rate: 7000, mask, deadline: 128}), /sample rate/);
  const stream = createStreamingRepair({rate: 8000, mask, deadline: 128});
  assert.throws(() => stream.push([1, NaN]), /non-finite/);
});
