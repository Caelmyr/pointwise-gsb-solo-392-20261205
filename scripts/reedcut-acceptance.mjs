// Shared ReedCut teaching acceptance scenario.
//
// Implements the exact protocol from the task brief:
//   8 kHz / 1 s mono teaching signal, asymmetric clamp [3200,4800) to
//   [-8500, 9000], protection [3700,3720); draft one uses the 64 samples
//   [3008,3072) as a same-phase period reference (period 64, phase 0);
//   draft two fits 500/875 Hz components on normal window samples.
//   Both drafts must change exactly 643 frames, the eight flat samples
//   inside protection must stay untouched, restored peaks/valleys must cross
//   the original limits and stay in int16. A 48-frame reference length with
//   the same 64-sample period must be rejected for missing phases.
//   Parameter/source changes must block old draft downloads; saving and
//   reopening a parameter project with the same source must restore work.

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readWavCodes, writeWavCodes } from '../src/wav.mjs';
import {
  TEACHING_SPEC,
  teachingParams,
  generateTeachingClip,
  planRepair,
  createReedCutSession,
  buildReferenceDraft,
  buildFitDraft,
  paramsFingerprint,
} from '../src/reedcut.mjs';

const here = dirname(fileURLToPath(import.meta.url));
export const FIXTURE_WAV = join(here, '..', 'data', 'reedcut-8k-1s.wav');

export function createChecker() {
  const checks = [];
  const check = (name, condition, detail = '') => {
    checks.push({ name, ok: !!condition, detail: typeof detail === 'string' ? detail : JSON.stringify(detail) });
  };
  return { checks, check };
}

export async function runReedCutAcceptance({ readFixture = true } = {}) {
  const { checks, check } = createChecker();
  const spec = TEACHING_SPEC;
  const expected = spec.expected;
  const { trueCodes, codes: clippedCodes } = generateTeachingClip(spec);
  const params = teachingParams();

  // --- 1. Detection counts from the generated recording -------------------
  const plan = planRepair(clippedCodes, params);
  check('detection finds 650 run>=2 flat candidate frames', plan.candidateList.length === expected.candidateCount,
    `got ${plan.candidateList.length}`);
  check('protection absorbs 7 candidate frames', plan.protectedCandidates.length === expected.protectedCandidateCount,
    `got ${plan.protectedCandidates.length} indexes ${plan.protectedCandidates.map(c => c.index).join(',')}`);
  check('exactly 643 defect frames remain for restoration', plan.defects.length === expected.defectCount,
    `got ${plan.defects.length}`);
  check('protection contains exactly 8 threshold (flat-top) samples', plan.protectedFlatSamples.length === expected.protectedFlatCount,
    `got ${plan.protectedFlatSamples.length}: ${plan.protectedFlatSamples.map(s => `${s.index}=${s.code}`).join(',')}`);
  check('the eight protected flat samples are 4x+9000 and 4x-8500',
    plan.protectedFlatSamples.filter(s => s.code === 9000).length === 4 &&
    plan.protectedFlatSamples.filter(s => s.code === -8500).length === 4,
    plan.protectedFlatSamples.map(s => `${s.index}:${s.code}`).join(' '));
  check('defect set never intersects protection', plan.defects.every(d => !(d.index >= 3700 && d.index < 3720)));

  // --- 2. Committed teaching WAV matches the deterministic generator ------
  let fixtureBytes = null;
  let fixtureSource = null;
  if (readFixture) {
    fixtureBytes = new Uint8Array(await readFile(FIXTURE_WAV));
    const decoded = readWavCodes(fixtureBytes.buffer.slice(fixtureBytes.byteOffset, fixtureBytes.byteOffset + fixtureBytes.byteLength));
    check('committed fixture is 8 kHz mono 16-bit with 8000 codes',
      decoded.rate === 8000 && decoded.codes.length === 8000, `rate=${decoded.rate} n=${decoded.codes.length}`);
    let identical = decoded.codes.length === clippedCodes.length;
    if (identical) for (let i = 0; i < clippedCodes.length; i++) if (decoded.codes[i] !== clippedCodes[i]) { identical = false; break; }
    check('committed fixture WAV equals the generated clipped recording', identical);
    fixtureSource = { name: 'reedcut-8k-1s.wav', rate: decoded.rate, codes: decoded.codes, wavBytes: fixtureBytes };
  } else {
    fixtureSource = { name: 'reedcut-8k-1s.wav', rate: spec.rate, codes: clippedCodes, wavBytes: null };
  }

  // --- 3. Draft one: 64-sample same-phase period reference -----------------
  const refDraft = buildReferenceDraft(fixtureSource, params);
  check('draft reference (64) is deliverable (ok)', refDraft.ok === true,
    refDraft.ok ? '' : refDraft.report.errors.map(e => `${e.code}: ${e.message}`).join(' | '));
  check('draft reference changes exactly 643 frames', refDraft.report.changedCount === expected.defectCount,
    `changed=${refDraft.report.changedCount}`);
  check('draft reference lists 173 contiguous changed segments',
    refDraft.report.changedSegments.length === expected.changedSegmentCount,
    `segments=${refDraft.report.changedSegments.length}`);
  check('draft reference skips all 7 protected candidates',
    refDraft.report.protectedCandidateCount === 7 && refDraft.report.protectedFlatCount === 8);
  let refDiff = 0, refProtChanged = 0, refInt16 = true;
  for (let i = 0; i < clippedCodes.length; i++) {
    if (refDraft.codes[i] !== clippedCodes[i]) refDiff++;
    if (i >= 3700 && i < 3720 && refDraft.codes[i] !== clippedCodes[i]) refProtChanged++;
    if (refDraft.codes[i] < -32768 || refDraft.codes[i] > 32767) refInt16 = false;
  }
  check('draft reference output differs from source at exactly 643 frames', refDiff === 643, `diff=${refDiff}`);
  check('draft reference leaves all 20 protection samples byte-for-byte', refProtChanged === 0, `protection changed=${refProtChanged}`);
  check('draft reference output fits real int16', refInt16);
  let refMatchesTruth = true;
  for (const d of plan.defects) {
    if (refDraft.codes[d.index] !== trueCodes[d.index]) { refMatchesTruth = false; break; }
  }
  check('draft reference restores the exact periodic true codes at every defect', refMatchesTruth);
  check('draft reference restored high peak >= +9000 and crosses it',
    refDraft.report.restoredPeak.value >= 9000 && refDraft.report.restoredPeak.value > 9000,
    `peak=${JSON.stringify(refDraft.report.restoredPeak)}`);
  check('draft reference restored low valley <= -8500 and crosses it',
    refDraft.report.restoredValley.value <= -8500 && refDraft.report.restoredValley.value < -8500,
    `valley=${JSON.stringify(refDraft.report.restoredValley)}`);
  const refWav = writeWavCodes(8000, refDraft.codes);
  check('draft reference serializes to a strict PCM16 WAV', refWav.byteLength === 44 + 8000 * 2);

  // Direction compliance per defect direction.
  let refDirOk = true;
  for (const d of plan.defects) {
    const v = refDraft.codes[d.index];
    if (d.direction === 1 && v < 9000) refDirOk = false;
    if (d.direction === -1 && v > -8500) refDirOk = false;
  }
  check('draft reference every positive point >= 9000 and every negative <= -8500', refDirOk);

  // --- 4. Draft two: 500/875 Hz least-squares fit ------------------------
  const fitParams = teachingParams();
  const fitDraft = buildFitDraft(fixtureSource, fitParams);
  check('draft fit (500/875) is deliverable (ok)', fitDraft.ok === true,
    fitDraft.ok ? '' : fitDraft.report.errors.map(e => `${e.code}: ${e.message}`).join(' | '));
  check('draft fit used 950 normal window samples and rank 4',
    fitDraft.report.fit.trainCount === 950 && fitDraft.report.fit.rank === 4,
    `train=${fitDraft.report.fit.trainCount} rank=${fitDraft.report.fit.rank}`);
  check('draft fit changes exactly 643 frames', fitDraft.report.changedCount === expected.defectCount,
    `changed=${fitDraft.report.changedCount}`);
  check('draft fit lists 173 contiguous changed segments',
    fitDraft.report.changedSegments.length === expected.changedSegmentCount,
    `segments=${fitDraft.report.changedSegments.length}`);
  let fitDiff = 0, fitProtChanged = 0, fitInt16 = true, fitDirOk = true;
  for (let i = 0; i < clippedCodes.length; i++) {
    if (fitDraft.codes[i] !== clippedCodes[i]) fitDiff++;
    if (i >= 3700 && i < 3720 && fitDraft.codes[i] !== clippedCodes[i]) fitProtChanged++;
    if (fitDraft.codes[i] < -32768 || fitDraft.codes[i] > 32767) fitInt16 = false;
  }
  for (const d of plan.defects) {
    const v = fitDraft.codes[d.index];
    if (d.direction === 1 && v < 9000) fitDirOk = false;
    if (d.direction === -1 && v > -8500) fitDirOk = false;
  }
  check('draft fit output differs from source at exactly 643 frames', fitDiff === 643, `diff=${fitDiff}`);
  check('draft fit leaves all protection samples unchanged', fitProtChanged === 0);
  check('draft fit output fits real int16', fitInt16);
  check('draft fit has zero direction conflicts', fitDraft.report.errors.filter(e => e.code === 'RESTORATION_DIRECTION_CONFLICT').length === 0);
  check('draft fit every positive point >= 9000 and every negative <= -8500', fitDirOk);
  check('draft fit restored peak crosses +9000',
    fitDraft.report.restoredPeak.value > 9000, `peak=${JSON.stringify(fitDraft.report.restoredPeak)}`);
  check('draft fit restored valley crosses -8500',
    fitDraft.report.restoredValley.value < -8500, `valley=${JSON.stringify(fitDraft.report.restoredValley)}`);
  check('draft fit coefficients recover both components approximately',
    Math.abs(fitDraft.report.fit.coefficients[0].amplitude - 12500) < 200 &&
    Math.abs(fitDraft.report.fit.coefficients[1].amplitude - 4500) < 200,
    fitDraft.report.fit.coefficients.map(c => `${c.frequency}Hz amp=${c.amplitude?.toFixed(1)}`).join(', '));

  // --- 5. 48-frame reference length with the same 64-sample period -------
  const shortParams = teachingParams();
  shortParams.reference.length = expected.reference48Length;
  const shortDraft = buildReferenceDraft(fixtureSource, shortParams);
  check('48-frame reference draft is blocked (ok=false)', shortDraft.ok === false);
  const missingError = shortDraft.report.errors.find(e => e.code === 'REFERENCE_PHASE_UNCOVERED');
  check('48-frame reference reports REFERENCE_PHASE_UNCOVERED', !!missingError,
    shortDraft.report.errors.map(e => e.code).join(','));
  check('48-frame reference lists exactly the 7 missing phases',
    missingError && JSON.stringify(missingError.details.missingPhases) === JSON.stringify(expected.reference48MissingPhases),
    missingError ? JSON.stringify(missingError.details.missingPhases) : 'no error');
  check('48-frame reference lists exactly 168 uncovered frames',
    missingError && missingError.details.missingFrameCount === expected.reference48MissingFrameCount,
    missingError ? `count=${missingError.details.missingFrameCount}` : 'no error');
  check('48-frame blocked draft carries no output codes', shortDraft.codes === null);

  // Session-level download gate for the blocked short draft.
  const gateSession = createReedCutSession();
  gateSession.loadSource(fixtureSource);
  gateSession.setParams(shortParams);
  const blocked = gateSession.generate('reference');
  check('session stores the blocked 48-frame draft', blocked.ok === false);
  let blockedDownload = null;
  try { gateSession.downloadCodes('reference'); } catch (error) { blockedDownload = error; }
  check('session refuses to download the missing-phase draft', !!blockedDownload && blockedDownload.code === 'BLOCKED_DRAFT',
    blockedDownload ? `${blockedDownload.code}: ${blockedDownload.message}` : 'download succeeded');

  // Restoring the 64-frame reference makes the draft deliverable again.
  gateSession.setParams(params);
  const again = gateSession.generate('reference');
  check('regenerated 64-frame draft is deliverable', again.ok === true && gateSession.downloadCodes('reference').length === 8000);

  // --- 6. Invalidation: any field/source change blocks old downloads ------
  const session = createReedCutSession();
  session.loadSource(fixtureSource);
  session.setParams(params);
  const first = session.generate('reference');
  check('session publishes a valid reference draft', first.ok === true);
  const codesBefore = session.downloadCodes('reference');
  check('valid draft downloads its codes', codesBefore.length === 8000);

  const changedProtection = teachingParams();
  changedProtection.protection.end = 3721; // any protection field edit
  session.setParams(changedProtection);
  let staleError = null;
  try { session.downloadCodes('reference'); } catch (error) { staleError = error; }
  check('editing protection invalidates the old draft download', !!staleError && staleError.code === 'STALE_DRAFT',
    staleError ? staleError.code : 'download still allowed');
  check('old draft binding no longer matches current params', session.isCurrent(first) === false);

  const changedFreq = teachingParams();
  changedFreq.fit.frequencies = [500, 875, 1250];
  session.setParams(changedFreq);
  const oldFit = session.generate('fit');
  check('fit draft with an extra component still builds (may be ok)', typeof oldFit.ok === 'boolean');
  session.setParams(teachingParams());
  let staleFit = null;
  try { session.downloadCodes('fit'); } catch (error) { staleFit = error; }
  check('editing a restoration field invalidates the old fit draft', !!staleFit && staleFit.code === 'STALE_DRAFT',
    staleFit ? staleFit.code : 'download still allowed');

  // Replacing the source resets drafts entirely.
  const otherSource = { name: 'other.wav', rate: 8000, codes: new Int16Array(8000).fill(123) };
  session.loadSource(otherSource);
  let goneError = null;
  try { session.downloadCodes('reference'); } catch (error) { goneError = error; }
  check('replacing the source removes old drafts', !!goneError && /Generate/.test(goneError.message), goneError?.message);

  // --- 7. Save parameter project and reopen with the same source ----------
  const projectSession = createReedCutSession();
  projectSession.loadSource(fixtureSource);
  projectSession.setParams(params);
  const projectDraft = projectSession.generate('reference');
  check('project session draft is valid before save', projectDraft.ok);
  const project = projectSession.exportProject();
  check('exported project carries format/version/params and embedded WAV',
    project.format === 'reedcut-project' && project.version === 1 && project.source.wavBase64.length > 1000 &&
    JSON.stringify(project.params.reference) === JSON.stringify(params.reference));

  const reopen = createReedCutSession();
  const imported = reopen.importProject(JSON.parse(JSON.stringify(project)));
  check('reopening the project restores source and parameters in one step',
    imported.applied === true && imported.sourceRestored === true);
  const reopenedDraft = reopen.generate('reference');
  check('reopened project produces the same valid reference draft', reopenedDraft.ok === true);
  let sameCodes = reopenedDraft.codes.length === refDraft.codes.length;
  if (sameCodes) for (let i = 0; i < refDraft.codes.length; i++) if (reopenedDraft.codes[i] !== refDraft.codes[i]) { sameCodes = false; break; }
  check('reopened draft codes are identical to the original draft', sameCodes);
  check('reopened params fingerprint matches saved params',
    paramsFingerprint(reopen.getParams()) === paramsFingerprint(params));

  // Param-only project against the already-loaded matching source.
  const paramOnly = JSON.parse(JSON.stringify(project));
  paramOnly.source.wavBase64 = null;
  const matched = createReedCutSession();
  matched.loadSource(fixtureSource);
  const matchedImport = matched.importProject(paramOnly);
  check('param-only project applies when the same source is already open', matchedImport.applied === true);

  // Param-only project against a different source asks for the same source.
  const mismatched = createReedCutSession();
  mismatched.loadSource(otherSource);
  const mismatchImport = mismatched.importProject(paramOnly);
  check('param-only project reports needs-source for a different PCM',
    mismatchImport.applied === false && mismatchImport.needsSource === true);
  const consumed = mismatched.consumePendingProject();
  check('pending project stays unapplied until the matching source loads', consumed.applied === false);
  mismatched.loadSource(fixtureSource);
  const consumedAfter = mismatched.consumePendingProject();
  check('loading the matching source applies the saved parameters', consumedAfter.applied === true);

  const passed = checks.filter(c => c.ok).length;
  return { ok: passed === checks.length, checks, passed, total: checks.length };
}
