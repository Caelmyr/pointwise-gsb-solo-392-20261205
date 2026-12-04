import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readWavCodes, writeWavCodes, readWav, writeWav } from '../src/wav.mjs';
import {
  TEACHING_SPEC,
  teachingParams,
  generateTeachingClip,
  detectRuns,
  planRepair,
  buildReferenceDraft,
  buildFitDraft,
  createReedCutSession,
  stableStringify,
  paramsFingerprint,
} from '../src/reedcut.mjs';
import { runReedCutAcceptance } from '../scripts/reedcut-acceptance.mjs';

test('ReedCut teaching acceptance scenario passes all 57 checks', async () => {
  const result = await runReedCutAcceptance();
  for (const check of result.checks) {
    assert.ok(check.ok, `${check.name}${check.detail ? ` -- ${check.detail}` : ''}`);
  }
  assert.equal(result.total, 57);
  assert.equal(result.ok, true);
});

test('strict integer WAV round trips every signed 16-bit code', () => {
  const codes = new Int16Array([-32768, -8500, -1, 0, 1, 9000, 32767]);
  const buffer = writeWavCodes(8000, codes);
  const decoded = readWavCodes(buffer);
  assert.equal(decoded.rate, 8000);
  assert.deepEqual([...decoded.codes], [...codes]);
  // The normalized reader sees the same codes.
  assert.deepEqual([...readWav(buffer).pcm], [...codes].map(c => c / 32768));
});

test('writeWavCodes refuses codes outside the real 16-bit representation', () => {
  assert.throws(() => writeWavCodes(8000, [1.5]), /does not fit a signed 16-bit/);
  assert.throws(() => writeWavCodes(8000, [40000]), /does not fit a signed 16-bit/);
  assert.throws(() => writeWavCodes(8000, [-32769]), /does not fit a signed 16-bit/);
});

test('detection only flags runs of at least two exact threshold codes', () => {
  const codes = new Int16Array(32);
  codes.fill(1234);
  codes[4] = 9000;          // isolated positive code: not a candidate
  codes[8] = 9000; codes[9] = 9000; codes[10] = 9000; // run of three
  codes[20] = -8500; codes[21] = -8500;             // run of two
  const params = {
    window: { start: 0, end: 32 }, positive: 9000, negative: -8500,
    protection: { start: 30, end: 32 }, reference: { start: 0, length: 1, period: 1, phase: 0 },
    fit: { frequencies: [] },
  };
  const detection = detectRuns(codes, params);
  assert.deepEqual(detection.candidateList.map(c => c.index), [8, 9, 10, 20, 21]);
  const plan = planRepair(codes, params);
  assert.equal(plan.defects.length, 5);
  assert.equal(plan.protectedCandidates.length, 0);
  // The isolated threshold sample is reported as a protected-flat only if in protection.
  assert.equal(plan.protectedFlatSamples.length, 0);
});

test('protection copies candidate frames and reports all threshold samples inside it', () => {
  const codes = new Int16Array(40);
  codes.fill(0);
  codes[5] = 9000; codes[6] = 9000;          // candidate run, outside protection
  codes[10] = 9000; codes[11] = 9000;         // candidate run inside protection
  codes[15] = 9000;                           // isolated threshold inside protection
  codes[20] = -8500; codes[21] = -8500;       // candidate run inside protection
  const params = {
    window: { start: 0, end: 40 }, positive: 9000, negative: -8500,
    protection: { start: 10, end: 25 }, reference: { start: 0, length: 1, period: 1, phase: 0 },
    fit: { frequencies: [] },
  };
  const plan = planRepair(codes, params);
  assert.deepEqual(plan.defects.map(d => d.index), [5, 6]);
  assert.deepEqual(plan.protectedCandidates.map(c => c.index), [10, 11, 20, 21]);
  assert.deepEqual(plan.protectedFlatSamples.map(s => s.index), [10, 11, 15, 20, 21]);
});

test('reference draft blocks on uncovered phases instead of inventing values', () => {
  const codes = new Int16Array(128);
  codes.fill(0);
  codes[10] = 100; codes[11] = 100; codes[12] = 100;
  codes[20] = -100; codes[21] = -100;
  // Reference [64,72) is only 8 samples while the period grid is 16.
  codes[64 + 4] = -50; // phase 4 -> defect 20
  codes[64 + 5] = -50; // phase 5 -> defect 21
  const source = { name: 'tiny.wav', rate: 8000, codes };
  const params = {
    window: { start: 0, end: 64 }, positive: 100, negative: -100,
    protection: { start: 120, end: 128 },
    reference: { start: 64, length: 8, period: 16, phase: 0 },
    fit: { frequencies: [] },
  };
  const draft = buildReferenceDraft(source, params);
  assert.equal(draft.ok, false);
  assert.equal(draft.codes, null);
  const error = draft.report.errors.find(e => e.code === 'REFERENCE_PHASE_UNCOVERED');
  assert.ok(error);
  assert.deepEqual(error.details.missingPhases, [10, 11, 12]);
  assert.deepEqual(error.details.missingFrames, [10, 11, 12]);
});

test('reference draft reports direction conflicts and never re-clamps', () => {
  const codes = new Int16Array(128);
  codes.fill(0);
  codes[10] = 100; codes[11] = 100; codes[12] = 100; // positive flat run
  codes[20] = -100; codes[21] = -100;                 // negative flat run
  // Full 16-phase reference, but the mapped reference values point the wrong way.
  codes[74] = 50; codes[75] = 50; codes[76] = 50;     // phases 10,11,12
  codes[68] = -50; codes[69] = -50;                   // phases 4,5
  const source = { name: 'tiny.wav', rate: 8000, codes };
  const params = {
    window: { start: 0, end: 64 }, positive: 100, negative: -100,
    protection: { start: 120, end: 128 },
    reference: { start: 64, length: 16, period: 16, phase: 0 },
    fit: { frequencies: [] },
  };
  const draft = buildReferenceDraft(source, params);
  assert.equal(draft.ok, false);
  assert.equal(draft.codes, null);
  const conflict = draft.report.errors.find(e => e.code === 'RESTORATION_DIRECTION_CONFLICT');
  assert.ok(conflict);
  assert.equal(conflict.details.length, 5);
});

test('fit draft blocks when fewer normal samples than coefficients exist', () => {
  const codes = new Int16Array(8);
  codes.fill(100); // one long positive flat run covers the whole window
  const source = { name: 'tiny.wav', rate: 8000, codes };
  const params = {
    window: { start: 0, end: 8 }, positive: 100, negative: -100,
    protection: { start: 0, end: 1 },
    reference: { start: 0, length: 1, period: 1, phase: 0 },
    fit: { frequencies: [500] }, // 2 coefficients but zero normal samples
  };
  const draft = buildFitDraft(source, params);
  assert.equal(draft.ok, false);
  assert.ok(draft.report.errors.some(e => e.code === 'FIT_TOO_FEW_SAMPLES'));
});

test('fit rejects frequencies at or above Nyquist', () => {
  const { codes } = generateTeachingClip();
  const params = teachingParams();
  params.fit.frequencies = [4000];
  const draft = buildFitDraft({ name: 't.wav', rate: 8000, codes }, params);
  assert.equal(draft.ok, false);
  assert.ok(draft.report.errors.some(e => e.code === 'FIT_FREQUENCIES'));
});

test('session gates downloads on binding and survives project round trip', () => {
  const { codes } = generateTeachingClip();
  const wavBuffer = writeWavCodes(TEACHING_SPEC.rate, codes);
  const source = { name: 'teaching.wav', rate: TEACHING_SPEC.rate, codes, wavBytes: new Uint8Array(wavBuffer) };
  const session = createReedCutSession();
  session.loadSource(source);
  session.setParams(teachingParams());
  const draft = session.generate('reference');
  assert.equal(draft.ok, true);
  assert.equal(session.downloadCodes('reference').length, codes.length);

  // Any parameter edit makes the frozen draft undownloadable.
  const edited = teachingParams();
  edited.reference.length = 48;
  session.setParams(edited);
  assert.equal(session.isCurrent(draft), false);
  assert.throws(() => session.downloadCodes('reference'), /changed after this draft/);

  // Save with embedded source and reopen in a fresh session.
  session.setParams(teachingParams());
  session.generate('fit');
  const project = session.exportProject();
  const reopened = createReedCutSession();
  const result = reopened.importProject(project);
  assert.equal(result.applied, true);
  assert.equal(result.sourceRestored, true);
  const again = reopened.generate('fit');
  assert.equal(again.ok, true);
  assert.deepEqual([...again.codes], [...session.getDraft('fit').codes]);

  // Stable fingerprints are order-independent for nested parameter objects.
  const a = { window: { start: 1, end: 2 }, fit: { frequencies: [1, 2] } };
  const b = { fit: { frequencies: [1, 2] }, window: { end: 2, start: 1 } };
  assert.equal(paramsFingerprint(a), paramsFingerprint(b));
  assert.equal(stableStringify({ a: 1, b: 2 }), stableStringify({ b: 2, a: 1 }));
});

test('existing normalized WAV round trip still works after wav.mjs refactor', () => {
  const input = [-1, -16384 / 32768, 0, 8192 / 32768, 32767 / 32768];
  assert.deepEqual([...readWav(writeWav(8000, input)).pcm], input);
});
