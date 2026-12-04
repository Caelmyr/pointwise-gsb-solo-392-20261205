import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {readWav,writeWav} from '../src/wav.mjs';
import {analyze} from '../src/analysis.mjs';
import {makeMask} from '../src/mask.mjs';
import {difference,synthesize,synthesizeLine} from '../src/synthesis.mjs';
import {makeLinePlan,makeRectanglePlan} from '../src/line.mjs';
import {measureComparison,measurementChecks} from '../src/measure.mjs';
import {createRecord} from '../src/record.mjs';

const path = fileURLToPath(new URL('../data/teaching-whistle.wav', import.meta.url));
const bytes = fs.readFileSync(path);
const source = readWav(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
const grid = analyze(source);
const anchors = [{time: .416, frequency: 890}, {time: .768, frequency: 1068}, {time: 1.12, frequency: 1244}, {time: 1.52, frequency: 1445}];
const keep = {start: .55, end: 1.05, low: 1234.375, high: 1265.625};
const rectMask = makeMask(grid, {start: .416, end: 1.52, low: 835, high: 1500, gain: .09});
const linePlan = makeLinePlan(grid, {anchors, halfWidth: 55, gain: .09, keep});
const rectangle = synthesize(grid, rectMask);
const sweep = synthesizeLine(grid, linePlan);
const checks = measurementChecks();
const comparison = measureComparison(grid, source.pcm, {rect: rectangle, line: sweep}, checks, linePlan.anchors);

test('teaching whistle: swept line passes both whistle windows and keeps the tone',()=>{
  const head = comparison.find(check => check.key === 'whistle-head');
  const tail = comparison.find(check => check.key === 'whistle-tail');
  const tone = comparison.find(check => check.key === 'tone');
  assert.ok(head.versions.line.ratio <= .22, `head ${head.versions.line.ratio}`);
  assert.ok(tail.versions.line.ratio <= .22, `tail ${tail.versions.line.ratio}`);
  assert.ok(tone.versions.line.ratio >= .90, `tone ${tone.versions.line.ratio}`);
  assert.equal(head.windows, 18);
  assert.equal(tail.windows, 11);
  assert.ok(head.versions.line.pass && tail.versions.line.pass && tone.versions.line.pass);
});
test('teaching whistle: rectangle loses the protected tone that the line keeps',()=>{
  const tone = comparison.find(check => check.key === 'tone');
  assert.ok(tone.versions.rect.ratio < .10);
  assert.equal(tone.versions.rect.pass, false);
});
test('teaching whistle: keep band yields exactly the colliding bins and reports them',()=>{
  assert.equal(linePlan.yieldedBinCount, 6);
  assert.equal(linePlan.collisions.length, 4);
  const binHz = source.rate / grid.size;
  for (const window of linePlan.collisions) {
    assert.ok(window.time >= .99 && window.time <= 1.05);
    for (const bin of window.yielded) {
      assert.ok(!window.suppressed.includes(bin));
      assert.ok(bin * binHz >= 1234.375 && bin * binHz <= 1265.625);
    }
  }
  assert.ok(linePlan.suppressedBinCount < makeRectanglePlan(grid, rectMask).suppressedBinCount);
});
test('teaching whistle: downloads keep the source rate and sample count',()=>{
  const rendered = writeWav(source.rate, sweep);
  const reread = readWav(rendered);
  assert.equal(reread.rate, source.rate);
  assert.equal(reread.pcm.length, source.pcm.length);
  assert.equal(sweep.length, source.pcm.length);
  assert.equal(difference(source.pcm, sweep).length, source.pcm.length);
});
test('teaching whistle: record carries windows, bins and measured values',()=>{
  const record = createRecord({
    source: {name: 'Teaching whistle', rate: source.rate, length: source.pcm.length, size: grid.size, hop: grid.hop},
    rectangle: makeRectanglePlan(grid, rectMask), line: linePlan, measurements: comparison,
    settings: {rectangle: {start: .416, end: 1.52, low: 835, high: 1500, gain: .09},
      line: {anchors, halfWidth: 55, gain: .09}, keep},
  });
  assert.equal(record.source.rate, 8000);
  assert.equal(record.source.samples, 16000);
  assert.equal(record.plans.rectangle.windows.length, linePlan.rows.length);
  assert.deepEqual(record.plans.line.keep, {start: .55, end: 1.05, low: 1234.375, high: 1265.625, firstBin: 79, lastBin: 81});
  assert.equal(record.plans.line.collisionWindows.length, 4);
  for (const window of record.plans.line.windows) {
    assert.ok(window.suppressedHz.every(hz => Math.round(hz * 1600) / 1600 === hz));
  }
  const tone = record.measurements.find(check => check.key === 'tone');
  assert.ok(tone.versions.line.ratio >= .90 && tone.versions.line.pass);
  assert.ok(tone.versions.rect.ratio < .10 && !tone.versions.rect.pass);
  assert.equal(tone.versions.line.frames.length, tone.windows);
});
