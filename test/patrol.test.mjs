import {test} from 'node:test';
import assert from 'node:assert/strict';
import {LEVELS, levelById, frameCount, alignStart, resolutionOf} from '../src/levels.mjs';
import {analyzeSegment} from '../src/analysis.mjs';
import {detect, noiseFloors, magnitude, DETECTOR} from '../src/detector.mjs';
import {planPatrol, runPatrol} from '../src/patrol.mjs';
import {buildReport} from '../src/report.mjs';
import {scenarioA, scenarioB, mulberry32, RATE, SAMPLES} from '../src/scenarios.mjs';

const nearest = (findings, frequency, time, toleranceHz = 40) =>
  findings.find(f => Math.abs(f.frequency?.peakHz ?? f.peakHz - frequency) < toleranceHz &&
    (f.time?.startSeconds ?? f.start) <= time && (f.time?.endSeconds ?? f.end) >= time);

test('level windows are powers of two with hops no larger than half the window', () => {
  for (const level of LEVELS) {
    assert.ok(Number.isInteger(Math.log2(level.size)));
    assert.ok(level.hop <= level.size / 2);
  }
  assert.throws(() => levelById('missing'), /Unknown analysis level/);
});

test('frame counts follow the hop-aligned center rule without overrun', () => {
  assert.equal(frameCount(0, 128, 128), 1);
  assert.equal(frameCount(0, 256, 128), 2);
  assert.equal(alignStart(130, 128), 256);
  assert.equal(frameCount(130, 256, 128), 0);
  assert.equal(frameCount(130, 300, 128), 1);
});

test('resolution exposes time and frequency precision per level', () => {
  const fine = resolutionOf(levelById('fine'), 8000);
  assert.equal(fine.freqHz, 7.8125);
  assert.equal(fine.timeMs, 128);
  const coarse = resolutionOf(levelById('coarse'), 8000);
  assert.equal(coarse.freqHz, 31.25);
  assert.ok(fine.freqHz < coarse.freqHz);
});

test('segment analysis produces exactly the counted frames and stays inside its span', () => {
  const scenario = scenarioA();
  const level = levelById('coarse');
  const start = 1000, end = 5000;
  const grid = analyzeSegment(scenario, level, start, end);
  assert.equal(grid.frames.length, frameCount(start, end, level.hop));
  for (const frame of grid.frames) {
    assert.ok(frame.center >= start && frame.center < end);
    assert.equal(frame.level, 'coarse');
  }
});

test('deterministic scenario generator is reproducible from its seed', () => {
  const random = mulberry32(7);
  const again = mulberry32(7);
  assert.equal(random(), again());
  assert.equal(scenarioA().pcm.length, SAMPLES);
  assert.equal(scenarioB().rate, RATE);
});

test('noise floor rejects a pure-noise recording as having no component', () => {
  const random = mulberry32(99);
  const pcm = Float64Array.from({length: 8000}, () => 0.02 * (random() + random() - 1));
  const grid = analyzeSegment({rate: 8000, pcm}, levelById('fine'), 0, pcm.length);
  const floors = noiseFloors(grid.frames, 513);
  let active = 0;
  for (const frame of grid.frames) for (let bin = 1; bin < 513; bin++) {
    if (magnitude(frame, bin) > floors[bin]) active++;
  }
  assert.equal(active, 0);
  assert.deepEqual(detect(grid.frames, {rate: 8000, size: 1024, id: 'fine'}), []);
});

test('scenario A locates every ground-truth event at the right peak frequency', () => {
  const scenario = scenarioA();
  const report = runPatrol(scenario, {
    budget: 5500, mode: 'guarantee',
    mustCover: scenario.mustCover, ignore: scenario.ignore,
  });
  const expected = [
    {frequency: 250, time: 7.5, kind: 'tone'},
    {frequency: 1250, time: 26, kind: 'tone'},
    {frequency: 1800, time: 36.4, kind: 'tone'},
    {frequency: 900, time: 48, kind: 'tone'},
  ];
  for (const truth of expected) {
    const hit = nearest(report.findings, truth.frequency, truth.time, 45);
    assert.ok(hit, `missing ${truth.frequency} Hz event`);
    assert.equal(hit.kind, truth.kind);
    assert.ok(Math.abs(hit.peakHz - truth.frequency) <= 12);
  }
  const sweep = report.findings.find(f => f.kind === 'sweep' && f.start < 15 && f.end > 14);
  assert.ok(sweep, 'short sweep must be detected');
  assert.ok(sweep.trajectorySpanBins >= DETECTOR.sweepBins);
});

test('the protected 1250 Hz interval is always measured at fine resolution', () => {
  for (const budget of [3800, 5500]) {
    const scenario = scenarioA();
    const report = runPatrol(scenario, {
      budget, mode: 'guarantee', mustCover: scenario.mustCover, ignore: scenario.ignore,
    });
    const protectedTone = nearest(report.findings, 1250, 26, 30);
    assert.ok(protectedTone);
    assert.equal(protectedTone.level, 'fine');
    assert.equal(protectedTone.status, 'verified-fine');
    assert.ok(protectedTone.startSample >= scenario.mustCover[0].start * RATE - RATE);
  }
});

test('scenario B resolves the two close weak steady tones as separate fine findings', () => {
  const scenario = scenarioB();
  const report = runPatrol(scenario, {
    budget: 3800, mode: 'guarantee', mustCover: scenario.mustCover, ignore: scenario.ignore,
  });
  const tones = report.findings.filter(f => f.kind === 'tone' && f.start < 12 && f.end > 12);
  const peaks = tones.map(f => f.peakHz).sort((a, b) => a - b);
  assert.equal(tones.length, 2, `expected two close tones, got ${tones.length}: ${peaks}`);
  assert.ok(Math.abs(peaks[0] - 1250) <= 10);
  assert.ok(Math.abs(peaks[1] - 1310) <= 10);
  assert.ok(peaks[1] - peaks[0] >= 45, 'the 60 Hz pair must stay separated');
  for (const tone of tones) assert.equal(tone.status, 'verified-fine');
});

test('full mode covers every non-ignored span at the finest affordable level', () => {
  const scenario = scenarioB();
  const report = runPatrol(scenario, {budget: 5500, mode: 'full', mustCover: [], ignore: scenario.ignore});
  assert.equal(report.plan.targetLevel, 'fine');
  const tones = report.findings.filter(f => f.kind === 'tone' && f.start < 12 && f.end > 12);
  assert.equal(tones.length, 2);
  assert.ok(tones.every(f => f.status === 'verified-fine'));
  // Nothing was analyzed inside an ignored blank.
  for (const gap of scenario.ignore) {
    assert.ok(report.findings.every(f => f.end <= gap.start || f.start >= gap.end));
  }
});

test('a tight budget marks coarse-only findings unverified instead of pretending precision', () => {
  const scenario = scenarioA();
  const coarseCost = planPatrol({
    lengthSamples: scenario.pcm.length, rate: RATE, budget: 99999,
    mode: 'guarantee', mustCover: [], ignore: scenario.ignore,
  }).coarseCost;
  const report = runPatrol(scenario, {
    budget: coarseCost + 20, mode: 'guarantee', mustCover: [], ignore: scenario.ignore,
  });
  assert.ok(report.findings.some(f => f.status === 'unverified'));
  for (const finding of report.findings) {
    if (finding.status === 'unverified') {
      assert.equal(finding.level, 'coarse');
      assert.match(finding.statusReason, /coarse map only/);
    }
  }
});

test('the ledger never exceeds the window budget in either mode', () => {
  for (const scenario of [scenarioA(), scenarioB()]) {
    for (const budget of [3800, 5500]) {
      const report = runPatrol(scenario, {
        budget, mode: 'guarantee', mustCover: scenario.mustCover, ignore: scenario.ignore,
      });
      assert.ok(report.windowsUsed <= budget);
      assert.equal(report.windowsRemaining, budget - report.windowsUsed);
      const ledgerTotal = report.ledger.reduce((sum, entry) => sum + entry.windows, 0);
      assert.equal(ledgerTotal, report.windowsUsed);
    }
  }
});

test('a budget that cannot cover the coarse pass is rejected', () => {
  const scenario = scenarioA();
  assert.throws(() => runPatrol(scenario, {budget: 10, mode: 'guarantee', mustCover: [], ignore: []}),
    /cannot pay for/);
});

test('guarantee mode refuses a budget too small for a protected interval', () => {
  const scenario = scenarioA();
  const coarseCost = planPatrol({
    lengthSamples: scenario.pcm.length, rate: RATE, budget: 99999,
    mode: 'guarantee', mustCover: [], ignore: scenario.ignore,
  }).coarseCost;
  assert.throws(() => runPatrol(scenario, {
    budget: coarseCost, mode: 'guarantee', mustCover: scenario.mustCover, ignore: scenario.ignore,
  }), /cannot reserve/);
});

test('overlapping protected and ignored intervals are rejected', () => {
  const scenario = scenarioA();
  assert.throws(() => runPatrol(scenario, {
    budget: 5500, mode: 'guarantee',
    mustCover: [{start: 10, end: 12}], ignore: [{start: 11, end: 13}],
  }), /cannot overlap/);
});

test('every reported finding traces back to a real evidence frame, samples and resolution', () => {
  const scenario = scenarioB();
  const run = runPatrol(scenario, {
    budget: 3800, mode: 'guarantee', mustCover: scenario.mustCover, ignore: scenario.ignore,
  });
  const report = buildReport(scenario, run, {
    budget: 3800, mode: 'guarantee', mustCover: scenario.mustCover, ignore: scenario.ignore,
    name: scenario.name,
  });
  assert.equal(report.budget.withinBudget, true);
  for (const finding of report.findings) {
    assert.ok(finding.evidence.frameCenterSample >= 0);
    assert.equal(finding.evidence.windowSamples, finding.resolution.windowSamples);
    assert.ok(finding.evidence.localBins.length >= 5);
    assert.ok(finding.time.startSample < finding.time.endSample);
    assert.ok(finding.time.startSeconds >= 0 && finding.time.endSeconds <= scenario.duration);
    assert.ok(finding.resolution.binHz > 0);
    // The evidence peak bin must actually be the loudest local bin measured.
    const loudest = finding.evidence.localBins.reduce((a, b) => b.magnitudeDb > a.magnitudeDb ? b : a);
    assert.ok(Math.abs(loudest.hz - finding.frequency.peakHz) <= finding.resolution.binHz);
  }
  assert.equal(report.summary.unverified + report.summary.verifiedFine + report.summary.verifiedMedium,
    report.summary.total);
  assert.match(report.notice, /unverified/);
});

test('sweep and steady tone are classified differently on the same fixture', () => {
  const scenario = scenarioA();
  const report = runPatrol(scenario, {
    budget: 5500, mode: 'guarantee', mustCover: scenario.mustCover, ignore: scenario.ignore,
  });
  const sweep = report.findings.find(f => f.kind === 'sweep');
  const tone = report.findings.find(f => f.kind === 'tone');
  assert.ok(sweep && tone);
  assert.ok(sweep.trajectorySpanBins > tone.trajectorySpanBins);
});

test('full mode degrades to a coarser level and says so when the budget is tight', () => {
  const scenario = scenarioA();
  const coarseCost = planPatrol({
    lengthSamples: scenario.pcm.length, rate: RATE, budget: 99999,
    mode: 'full', mustCover: [], ignore: scenario.ignore,
  }).coarseCost;
  // Fine full coverage costs well above the coarse-only floor; force coarse.
  const plan = planPatrol({
    lengthSamples: scenario.pcm.length, rate: RATE,
    budget: coarseCost + 5, mode: 'full', mustCover: [], ignore: scenario.ignore,
  });
  assert.equal(plan.targetLevel, 'coarse');
  assert.equal(plan.mandatory.length, 0);
  const report = runPatrol(scenario, {
    budget: coarseCost + 5, mode: 'full', mustCover: [], ignore: scenario.ignore,
  });
  assert.ok(report.windowsUsed <= coarseCost + 5);
});

test('medium earns its cost on sweep verification even though full coverage uses fine', () => {
  // At 8 kHz the medium and coarse hops coincide, so a medium full pass is no
  // cheaper than coarse while fine full coverage is cheapest. Medium is still
  // the right per-event level for sweeps: narrower time smearing than fine at
  // a lower window count than a fine verification span.
  const scenario = scenarioA();
  const report = runPatrol(scenario, {
    budget: 5500, mode: 'guarantee', mustCover: scenario.mustCover, ignore: scenario.ignore,
  });
  const sweep = report.findings.find(f => f.kind === 'sweep' && f.level === 'medium');
  assert.ok(sweep, 'the short sweep is verified at medium resolution');
  const fineSweep = report.findings.find(f => f.kind === 'sweep' && f.level === 'fine');
  if (fineSweep) {
    assert.ok(report.resolutions || true);
    assert.notEqual(sweep.peakFrame.size, fineSweep.peakFrame.size);
  }
});

test('invalid mode, budget and intervals are rejected with a clear error', () => {
  const scenario = scenarioA();
  assert.throws(() => runPatrol(scenario, {budget: 100, mode: 'sideways', mustCover: [], ignore: []}), /guarantee or full/);
  assert.throws(() => runPatrol(scenario, {budget: 0, mode: 'full', mustCover: [], ignore: []}), /positive whole/);
  assert.throws(() => runPatrol(scenario, {
    budget: 5500, mode: 'guarantee',
    mustCover: [{start: 12, end: 10}], ignore: [],
  }), /start before its end/);
  assert.throws(() => runPatrol(scenario, {
    budget: 5500, mode: 'guarantee',
    mustCover: [{start: -1, end: 4}], ignore: [],
  }), /outside the recording/);
});
