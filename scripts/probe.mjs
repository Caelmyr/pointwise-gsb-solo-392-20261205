import {buildFixture} from '../src/fixture.mjs';
import {auditPlan, silenceFloor, db} from '../src/margin.mjs';
import {writeWav} from '../src/wav.mjs';
import {writeFileSync, mkdirSync} from 'node:fs';

const fixture = buildFixture();
const {cue} = fixture;
console.log('cue target Hz', cue.targetFrequency, 'guard Hz', cue.guardFrequency, 'spacing', cue.spacing);

const layers = [
  {label: 'master', start: 0.1, end: 0.2, low: 100, high: 600, gain: 0.5},
  {label: 'cue', start: cue.start, end: cue.end,
    low: cue.targetFrequency - 1.5 * cue.spacing,
    high: cue.targetFrequency + 1.5 * cue.spacing, gain: 0},
];

const floor = silenceFloor(fixture);
for (const limits of [
  {allowedNeighborLossDb: 1, allowedCueRemainingDb: -20, allowedOutsideErrorDb: -120},
  {allowedNeighborLossDb: 1.5, allowedCueRemainingDb: -6, allowedOutsideErrorDb: -120},
]) {
  console.log('limits:', limits);
  const audit = auditPlan(fixture, layers, {
    sourceLabel: 'synthetic-interview', silenceFloorDb: floor, ...limits,
  });
  for (const row of audit.rows) {
    console.log(`  size=${row.windowSize} ${row.mode.padEnd(8)} marginMs=${row.timeMarginMs.toFixed(1)} ` +
      `cueLeft=${row.metrics.cueRemainingDb.toFixed(1)}dB neighborLoss=${row.metrics.neighborLossDb.toFixed(2)}dB ` +
      `seam=${row.metrics.seamLeakDb.toFixed(2)}dB outside=${row.metrics.outsideErrorDb.toFixed(0)}dB ok=${row.compliant}`);
  }
  console.log('  sealed:', audit.sealed, 'chosen size:', audit.chosen?.windowSize,
    'marginMs:', audit.chosen?.timeMarginMs);
}
const audit = auditPlan(fixture, layers, {
  sourceLabel: 'synthetic-interview', silenceFloorDb: floor,
  allowedNeighborLossDb: 1, allowedCueRemainingDb: -20, allowedOutsideErrorDb: -120,
});

// Hard guarantee: outside-span exactness of the chosen render
const chosen = audit.chosen;
const spans = chosen.layers.map((l) => [l.spanFirstSample, l.spanLastSample]);
let changed = 0;
for (let j = 0; j < fixture.pcm.length; j++) {
  if (spans.some(([a, b]) => j >= a && j <= b)) continue;
  if (chosen.rendered[j] !== fixture.pcm[j]) changed++;
}
console.log('outside-span changed samples:', changed);
mkdirSync('/tmp/reedcut-out', {recursive: true});
writeFileSync('/tmp/reedcut-out/export.wav', Buffer.from(writeWav(fixture.rate, chosen.rendered)));
console.log('wrote /tmp/reedcut-out/export.wav');
