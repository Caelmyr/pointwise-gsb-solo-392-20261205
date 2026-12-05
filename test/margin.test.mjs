import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildFixture, sineBurst, interviewCarrier, addInto, FIXTURE_RATE} from '../src/fixture.mjs';
import {analyze} from '../src/analysis.mjs';
import {auditPlan, planLayer, firstFrameAt, lastFrameCovering, binsFor, applyHardGuard, silenceFloor} from '../src/margin.mjs';
import {synthesizeGuarded} from '../src/synthesis.mjs';
import {buildSealedPackage, sealMatchesSource, sha256, sealableReport} from '../src/seal.mjs';
import {writeWav, readWav} from '../src/wav.mjs';

const strictLimits = {allowedNeighborLossDb: 1, allowedCueRemainingDb: -20, allowedOutsideErrorDb: -120};
const relaxedLimits = {allowedNeighborLossDb: 1.5, allowedCueRemainingDb: -6, allowedOutsideErrorDb: -120};

function twoLayers(cue) {
  return [
    {label: 'master', start: 0.1, end: 0.2, low: 100, high: 600, gain: 0.5},
    {label: 'cue', start: cue.start, end: cue.end,
      low: cue.targetFrequency - 1.5 * cue.spacing,
      high: cue.targetFrequency + 1.5 * cue.spacing, gain: 0},
  ];
}
function row(audit, size, mode) {
  return audit.rows.find((r) => r.windowSize === size && r.mode === mode);
}

test('fixture is mono material with two tones at adjacent recorded frequencies', () => {
  const fixture = buildFixture();
  assert.equal(fixture.rate, FIXTURE_RATE);
  assert.equal(fixture.pcm.length, 16000);
  assert.equal(fixture.cue.targetFrequency, 2000);
  assert.equal(fixture.cue.guardFrequency - fixture.cue.targetFrequency, 3 * fixture.cue.spacing);
  assert.ok(fixture.cue.end > fixture.cue.start);
});

test('sine burst only writes inside its recorded time span', () => {
  const burst = sineBurst(8000, 800, 1000, 0.01, 0.02);
  assert.equal(burst[0], 0);
  assert.ok(burst[120] !== 0);
  assert.equal(burst[799], 0);
});

test('carrier and burst mix without clipping and keep length', () => {
  const carrier = interviewCarrier(8000, 400);
  const burst = sineBurst(8000, 400, 2000, 0.01, 0.03, 0.2);
  const mix = addInto(carrier, burst);
  assert.equal(mix.length, 400);
  assert.ok(Math.max(...mix.map(Math.abs)) < 1);
});

test('layer plan pins both recording time and actual frequency bins', () => {
  const fixture = buildFixture();
  const grid = analyze(fixture, 512, 128);
  const layer = planLayer(grid, twoLayers(fixture.cue)[1]);
  assert.equal(layer.binLowHertz, 1984.375);
  assert.equal(layer.binHighHertz, 2031.25);
  assert.ok(layer.spanFirstSample < layer.centerFirstSample);
  assert.ok(layer.spanLastSample > layer.centerLastSample);
  assert.equal(layer.frameFirst, firstFrameAt(grid, layer.startSecond));
  assert.equal(layer.frameLast, lastFrameCovering(grid, layer.endSecond));
  const bins = binsFor(grid, layer.lowHertz, layer.highHertz);
  assert.deepEqual([bins.first, bins.last], [layer.binFirst, layer.binLast]);
});

test('long-window naive center rule leaks cue energy at the seam', () => {
  const fixture = buildFixture();
  const audit = auditPlan(fixture, twoLayers(fixture.cue), strictLimits);
  const naive = row(audit, 512, 'naive');
  const guarded = row(audit, 512, 'guarded');
  // The overlapping edge windows keep the cue: naive seam leakage is materially
  // worse than the full-coverage guarded plan.
  assert.ok(naive.metrics.seamLeakDb > guarded.metrics.seamLeakDb + 1);
  assert.equal(naive.compliant, false);
});

test('guarded long window suppresses the cue and protects the neighbor band', () => {
  const fixture = buildFixture();
  const audit = auditPlan(fixture, twoLayers(fixture.cue), strictLimits);
  const guarded = row(audit, 512, 'guarded');
  assert.ok(guarded.metrics.cueRemainingDb <= strictLimits.allowedCueRemainingDb);
  assert.ok(guarded.metrics.neighborLossDb <= strictLimits.allowedNeighborLossDb);
  assert.ok(guarded.metrics.outsideErrorDb <= strictLimits.allowedOutsideErrorDb);
  assert.equal(guarded.compliant, true);
  assert.equal(audit.chosen.windowSize, 512);
});

test('shortening the guard trades time margin against neighbor-band loss', () => {
  const fixture = buildFixture();
  const audit = auditPlan(fixture, twoLayers(fixture.cue), strictLimits);
  const long = row(audit, 512, 'guarded');
  const medium = row(audit, 256, 'guarded');
  const short = row(audit, 128, 'guarded');
  assert.ok(medium.timeMarginMs < long.timeMarginMs);
  assert.ok(short.timeMarginMs < medium.timeMarginMs);
  assert.ok(medium.metrics.neighborLossDb > long.metrics.neighborLossDb);
  assert.ok(short.metrics.neighborLossDb > medium.metrics.neighborLossDb);
  assert.equal(medium.compliant, false);
  assert.equal(short.compliant, false);
});

test('relaxed limits select the shorter adjacent protection zone', () => {
  const fixture = buildFixture();
  const audit = auditPlan(fixture, twoLayers(fixture.cue), relaxedLimits);
  assert.equal(audit.chosen.windowSize, 256);
  assert.ok(audit.chosen.timeMarginMs < row(audit, 512, 'guarded').timeMarginMs);
  assert.equal(audit.sealed, true);
});

test('hard guard restores every outside-span sample to its exact source value', () => {
  const fixture = buildFixture();
  const grid = analyze(fixture, 512, 128);
  const layers = twoLayers(fixture.cue).map((spec) => planLayer(grid, spec));
  const rendered = synthesizeGuarded(grid, fixture.pcm, twoLayers(fixture.cue));
  const inside = new Uint8Array(fixture.pcm.length);
  for (const layer of layers) {
    for (let j = layer.spanFirstSample; j <= layer.spanLastSample; j++) inside[j] = 1;
  }
  for (let j = 0; j < fixture.pcm.length; j++) {
    if (!inside[j]) assert.equal(rendered[j], fixture.pcm[j], `sample ${j} changed outside spans`);
  }
});

test('applyHardGuard is idempotent and keeps span samples untouched', () => {
  const fixture = buildFixture();
  const grid = analyze(fixture, 256, 64);
  const layer = planLayer(grid, twoLayers(fixture.cue)[1]);
  const spans = [{first: layer.spanFirstSample, last: layer.spanLastSample}];
  const once = applyHardGuard(fixture.pcm, new Float64Array(fixture.pcm.length).fill(0.9), spans);
  const twice = applyHardGuard(fixture.pcm, once, spans);
  assert.deepEqual(Array.from(twice), Array.from(once));
  assert.equal(once[0], fixture.pcm[0]);
});

test('no compliant plan means the export cannot be sealed', () => {
  const fixture = buildFixture();
  const audit = auditPlan(fixture, twoLayers(fixture.cue),
    {allowedNeighborLossDb: 0.01, allowedCueRemainingDb: -40, allowedOutsideErrorDb: -120});
  assert.equal(audit.sealed, false);
  assert.equal(audit.chosen, null);
  assert.throws(() => sealableReport(audit), /cannot be sealed/);
});

test('hard guard boundary is continuous, not a hard click', () => {
  const fixture = buildFixture();
  const grid = analyze(fixture, 512, 128);
  const layer = planLayer(grid, twoLayers(fixture.cue)[1]);
  const rendered = synthesizeGuarded(grid, fixture.pcm, twoLayers(fixture.cue));
  for (const boundary of [layer.spanFirstSample, layer.spanLastSample + 1]) {
    const jump = Math.abs(rendered[boundary] - rendered[boundary - 1]);
    const sourceJump = Math.abs(fixture.pcm[boundary] - fixture.pcm[boundary - 1]);
    assert.ok(jump <= sourceJump + 0.02, `click at guard boundary ${boundary}`);
  }
});

test('silence floor is recomputed per source and differs for changed material', () => {
  const a = buildFixture();
  const b = buildFixture({seconds: 1.2});
  assert.notEqual(silenceFloor(a), silenceFloor(b));
});

test('sealed package binds WAV hashes and breaks when the interview is replaced', async () => {
  const fixture = buildFixture();
  const audit = auditPlan(fixture, twoLayers(fixture.cue), strictLimits);
  const sourceBuffer = writeWav(fixture.rate, fixture.pcm);
  const pkg = await buildSealedPackage({source: fixture, sourceBuffer, audit, label: 'interview-A'});
  assert.equal(pkg.manifest.sourceSha256, await sha256(sourceBuffer));
  assert.equal(pkg.manifest.renderedSha256, await sha256(pkg.wav));
  assert.equal(sealMatchesSource(pkg.manifest, await sha256(sourceBuffer)), true);
  const replaced = writeWav(buildFixture({seconds: 1.6}).rate, buildFixture({seconds: 1.6}).pcm);
  assert.equal(sealMatchesSource(pkg.manifest, await sha256(replaced)), false);
  // The sealed WAV still round-trips as valid mono PCM.
  const decoded = readWav(pkg.wav);
  assert.equal(decoded.rate, fixture.rate);
  assert.equal(decoded.pcm.length, fixture.pcm.length);
});

test('seal manifest records both time and frequency facts for every layer', async () => {
  const fixture = buildFixture();
  const audit = auditPlan(fixture, twoLayers(fixture.cue), strictLimits);
  const pkg = await buildSealedPackage({
    source: fixture, sourceBuffer: writeWav(fixture.rate, fixture.pcm), audit, label: 'interview-A'});
  const cueLayer = pkg.manifest.chosen.layers.find((l) => l.label === 'cue');
  assert.ok(cueLayer.time.guardSpanSamples[1] > cueLayer.time.guardSpanSamples[0]);
  assert.equal(cueLayer.frequency.actualLowHertz, 1984.375);
  assert.ok(pkg.manifest.auditRows.some((r) => r.mode === 'naive' && r.windowSize === 512));
});

test('invalid layer specification is rejected', () => {
  const fixture = buildFixture();
  const grid = analyze(fixture);
  assert.throws(() => planLayer(grid, {label: 'bad', start: 0.5, end: 0.4, low: 1, high: 2, gain: 0}),
    /invalid time range/);
  assert.throws(() => planLayer(grid, {label: 'bad', start: 0, end: 0.1, low: 2, high: 1, gain: 0}),
    /invalid time range/);
});
