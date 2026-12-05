import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {readWav} from '../src/wav.mjs';
import {analyze} from '../src/analysis.mjs';
import {makeMask} from '../src/mask.mjs';
import {synthesize, synthesizeGains, cellIndex} from '../src/synthesis.mjs';
import {influence, classifyPair, revisionCells, edgeFrames, cellKey} from '../src/influence.mjs';
import {createMaster} from '../src/master.mjs';

const vector = values => Float64Array.from(values);
const near = (a, b, limit = 1e-10) => assert.ok(Math.abs(a - b) < limit, `${a} versus ${b}`);
const samples = values => ({rate: 8000, pcm: vector(values)});
const tinyGrid = () => analyze(samples([.23, -.17, .14, .3, -.12, .06, .19, -.11, .05, -.09, .12, .21, -.04, .08, -.15, .18]), 8, 2);

function teachingGrid() {
  const buffer = readFileSync(new URL('../data/teaching-whistle.wav', import.meta.url)).buffer.slice(0);
  return analyze(readWav(buffer));
}

// The scenario from the brief: A and B touch at a time edge and use disjoint
// bands, so their windows overlap but their cells do not; C is fully separate.
function scenario(grid, extra = false) {
  const specs = {
    A: {author: 'Avery', label: 'A lower whistle', region: {start: .416, end: .900, low: 820, high: 1080}, gain: .08},
    B: {author: 'Blake', label: 'B upper whistle', region: {start: .900, end: 1.520, low: 1080, high: 1500}, gain: .08},
    C: {author: 'Avery', label: 'A independent low tone', region: {start: .10, end: .35, low: 150, high: 350}, gain: .25},
  };
  if (extra) specs.D = {author: 'Blake', label: 'B overlapping redo', region: {start: .416, end: .900, low: 900, high: 1200}, gain: .5};
  const master = createMaster('coverage');
  master.setGrid(grid);
  const revisions = {};
  for (const [key, spec] of Object.entries(specs)) {
    revisions[key] = master.addRevision({
      author: spec.author, label: spec.label, gain: spec.gain, params: spec.region,
      mask: makeMask(grid, {...spec.region, gain: spec.gain}),
    });
  }
  return {master, revisions, specs};
}

test('influence reports selected cells and the half-window sample footprint', () => {
  const grid = teachingGrid();
  const mask = makeMask(grid, {start: .416, end: .900, low: 820, high: 1080, gain: .08});
  const footprint = influence(grid, mask);
  assert.equal(footprint.frameIndexes.length, 31);
  // 31 frames times 17 positive bins (53..69).
  assert.equal(footprint.cells.size, 31 * 17);
  // Window tails reach 256 samples past the nominal selection on both sides.
  assert.equal(footprint.span.start, 3072);
  assert.equal(footprint.span.end, 7424);
  assert.ok(footprint.span.start < Math.round(.416 * grid.rate));
  assert.ok(footprint.span.end > Math.round(.900 * grid.rate));
});

test('revision cells are keyed per frame and bin', () => {
  const grid = tinyGrid();
  const mask = makeMask(grid, {start: 0, end: .001, low: 0, high: 4000, gain: .5});
  const {binCount, cells, frameIndexes} = revisionCells(grid, mask);
  assert.equal(binCount, 5);
  assert.ok(frameIndexes.length >= 1);
  assert.ok(cells.has(cellKey(frameIndexes[0], 0, binCount)));
  assert.ok(!cells.has(cellKey(99, 0, binCount)));
});

test('classifyPair distinguishes conflict, edge overlap and independence', () => {
  const grid = teachingGrid();
  const {revisions, master} = scenario(grid);
  const byKey = Object.fromEntries(master.pairs().map(pair => [`${pair.left}|${pair.right}`, pair]));
  const edge = byKey[`${revisions.A.id}|${revisions.B.id}`];
  assert.equal(edge.kind, 'edge');
  assert.equal(edge.sharedCells, 0);
  assert.deepEqual(edge.overlap, {start: 7040, end: 7424});
  const independent = byKey[`${revisions.A.id}|${revisions.C.id}`];
  assert.equal(independent.kind, 'independent');
  assert.equal(independent.overlap, null);
});

test('a shared-cell pair is a conflict that is not safe to combine blindly', () => {
  const grid = teachingGrid();
  const {master, revisions} = scenario(grid, true);
  const conflict = master.pairs().find(pair => pair.kind === 'conflict');
  assert.equal(conflict.left, revisions.A.id);
  assert.equal(conflict.right, revisions.D.id);
  assert.ok(conflict.sharedCells > 0);
  assert.equal(conflict.safe, false);
});

test('edge frames sit inside the footprint but were never selected', () => {
  const grid = teachingGrid();
  const mask = makeMask(grid, {start: .416, end: .900, low: 820, high: 1080, gain: .08});
  const footprint = influence(grid, mask);
  const edges = edgeFrames(grid, footprint);
  assert.ok(edges.length > 0);
  const modified = new Set(footprint.frameIndexes);
  for (const index of edges) assert.ok(!modified.has(index));
});

test('gain-table synthesis matches the original single-mask renderer exactly', () => {
  const grid = teachingGrid();
  const mask = makeMask(grid, {start: .416, end: .900, low: 820, high: 1080, gain: .08});
  const legacy = synthesize(grid, mask);
  const {frameIndexes, cells, binCount} = revisionCells(grid, mask);
  const gains = {};
  for (const key of cells) gains[key] = .08;
  const rendered = synthesizeGains(grid, gains);
  assert.equal(rendered.length, legacy.length);
  for (let i = 0; i < rendered.length; i++) near(rendered[i], legacy[i], 1e-15);
  // Identity gains reconstruct the tape.
  const identity = synthesizeGains(grid, {});
  for (let i = 0; i < identity.length; i++) near(identity[i], grid.pcm[i], 1e-15);
  assert.equal(cellIndex(3, 2, 5), 17);
});

test('master solo render is identical to the legacy per-revision render', () => {
  const grid = teachingGrid();
  const {master, revisions, specs} = scenario(grid);
  const legacy = synthesize(grid, makeMask(grid, {...specs.A.region, gain: specs.A.gain}));
  const solo = master.solo(revisions.A.id).rendered;
  for (let i = 0; i < solo.length; i++) near(solo[i], legacy[i], 1e-15);
});

test('cell-disjoint revisions combine exactly as a linear sum of edits', () => {
  const grid = teachingGrid();
  const {master, revisions} = scenario(grid);
  const combined = master.compose();
  assert.equal(blocked(combined), 0);
  const soloA = master.solo(revisions.A.id).rendered;
  const soloB = master.solo(revisions.B.id).rendered;
  const soloC = master.solo(revisions.C.id).rendered;
  const expected = grid.pcm.map((x, i) => x + (soloA[i] - x) + (soloB[i] - x) + (soloC[i] - x));
  for (let i = 0; i < expected.length; i++) near(combined.rendered[i], expected[i], 1e-14);
});

test('protected frames and untouched samples return exactly to the original', () => {
  const grid = teachingGrid();
  const {master} = scenario(grid);
  const combined = master.compose();
  assert.equal(combined.protected.mismatches, 0);
  assert.ok(combined.protected.maxDeviation < 1e-12);
  assert.ok(combined.protected.protectedSampleCount > 0);
  // Every protected frame index is outside every modified frame list.
  const modified = new Set(master.statuses().flatMap(status => status.frameIndexes));
  for (const index of combined.protected.protectedFrames) assert.ok(!modified.has(index));
});

test('edge report measures near-edge movement inside the window overlap', () => {
  const grid = teachingGrid();
  const {master} = scenario(grid);
  const combined = master.compose();
  assert.equal(combined.edges.length, 1);
  const edge = combined.edges[0];
  assert.deepEqual(edge.overlap, {start: 7040, end: 7424});
  assert.ok(edge.maxSoloLeftDelta > 0);
  assert.ok(edge.maxSoloRightDelta > 0);
  // Sample maxima differ only by overlap-add edge mixing (~1e-4); the strict
  // linear-add property is covered separately at machine precision below.
  const louder = Math.max(edge.maxSoloLeftDelta, edge.maxSoloRightDelta);
  assert.ok(Math.abs(edge.maxCombinedDelta - louder) < 1e-3);
  assert.ok(edge.maxCombinedDelta <= louder + 1e-3);
});

test('withdraw preview lists removed and retained signatures without changing state', () => {
  const grid = teachingGrid();
  const {master, revisions} = scenario(grid);
  const before = master.compose().rendered.slice();
  const preview = master.previewWithdraw('Avery');
  assert.deepEqual(preview.withdrawn.sort(), [revisions.A.id, revisions.C.id].sort());
  assert.deepEqual(preview.keptSignatures, [{id: revisions.B.id, author: 'Blake'}]);
  // State is untouched by a preview.
  const after = master.compose().rendered;
  for (let i = 0; i < before.length; i++) near(after[i], before[i], 1e-15);
});

test('withdrawing one operator leaves every other signed revision intact', () => {
  const grid = teachingGrid();
  const {master, revisions} = scenario(grid);
  master.withdraw('Avery');
  const combined = master.compose();
  const soloB = master.solo(revisions.B.id).rendered;
  for (let i = 0; i < soloB.length; i++) near(combined.rendered[i], soloB[i], 1e-14);
  // The independent revision's whole footprint is back on the original tape.
  const span = revisions.C.footprint.span;
  for (let j = span.start; j < span.end; j++) near(combined.rendered[j], grid.pcm[j], 1e-12);
  assert.ok(master.statuses().find(status => status.id === revisions.B.id).active);
  assert.ok(!master.statuses().find(status => status.id === revisions.A.id).active);
});

test('a full withdraw restores the original recording sample for sample', () => {
  const grid = teachingGrid();
  const {master} = scenario(grid);
  master.withdraw('Avery');
  master.withdraw('Blake');
  const combined = master.compose();
  for (let i = 0; i < grid.length; i++) near(combined.rendered[i], grid.pcm[i], 1e-12);
  assert.equal(combined.protected.mismatches, 0);
});

test('only the signing operator can reinstate a withdrawn revision', () => {
  const grid = teachingGrid();
  const {master, revisions} = scenario(grid);
  master.withdraw('Avery');
  assert.throws(() => master.reinstate(revisions.A.id, 'Blake'), /signing operator/);
  master.reinstate(revisions.A.id, 'Avery');
  assert.ok(master.statuses().find(status => status.id === revisions.A.id).active);
});

test('an operator without revisions cannot withdraw', () => {
  const grid = teachingGrid();
  const {master} = scenario(grid);
  assert.throws(() => master.previewWithdraw('Nobody'), /no signed revision/);
});

test('coverage policy composes shared cells and keeps the master unblocked', () => {
  const grid = teachingGrid();
  const {master, revisions} = scenario(grid, true);
  master.setPolicy('coverage');
  const combined = master.compose();
  assert.equal(blocked(combined), 0);
  // A shared cell ends up with the multiplied remaining level.
  const plan = master.plan();
  const shared = [...revisions.A.footprint.cells].find(key => revisions.D.footprint.cells.has(key));
  const binCount = grid.size / 2 + 1;
  near(plan.gains[shared], .08 * .5, 1e-15);
  assert.equal(combined.protected.mismatches, 0);
  // binCount referenced to keep the indexing intent explicit.
  assert.ok(binCount > 0);
});

test('protection policy blocks a conflict and demands a rework or a kept side', () => {
  const grid = teachingGrid();
  const {master, revisions} = scenario(grid, true);
  master.setPolicy('protection');
  const blockedFirst = master.compose();
  assert.equal(blockedFirst.blocked.length, 1);
  assert.equal(blockedFirst.rendered, null);
  assert.equal(blockedFirst.blocked[0].sharedCells > 0, true);
  // Keeping one side unblocks the master and that side's render wins its span.
  const conflict = master.pairs().find(pair => pair.kind === 'conflict');
  master.resolvePair(conflict.left, conflict.right, 'keep-left');
  const resolved = master.compose();
  assert.equal(blocked(resolved), 0);
  // The kept side owns every shared cell exactly.
  const sharedFrame = revisions.A.footprint.frameIndexes[0];
  const binCount = grid.size / 2 + 1;
  const plan = master.plan();
  for (const key of revisions.A.footprint.cells) {
    if (revisions.D.footprint.cells.has(key)) near(plan.gains[key], revisions.A.gain, 1e-15);
  }
  // Switching the verdict from keep-left to compose changes only the frames that
  // contain A/D shared cells; every other sample is byte-identical between them.
  master.resolvePair(conflict.left, conflict.right, 'compose');
  const composed = master.compose();
  const sharedFrames = new Set();
  for (const key of revisions.A.footprint.cells) {
    if (revisions.D.footprint.cells.has(key)) sharedFrames.add(Math.floor(key / binCount));
  }
  const verdictTouched = new Uint8Array(grid.length);
  for (const index of sharedFrames) {
    const frame = grid.frames[index];
    for (let j = Math.max(0, frame.start); j < Math.min(grid.length, frame.start + grid.size); j++) verdictTouched[j] = 1;
  }
  let outsideWorst = 0;
  for (let j = 0; j < grid.length; j++) {
    if (!verdictTouched[j]) outsideWorst = Math.max(outsideWorst, Math.abs(resolved.rendered[j] - composed.rendered[j]));
  }
  near(outsideWorst, 0, 1e-12);
  assert.equal(resolved.protected.mismatches, 0);
  assert.ok(sharedFrame >= 0 && binCount > 0);
  assert.ok(sharedFrame >= 0 && binCount > 0);
});

test('manual rework verdict stays blocking under either policy', () => {
  const grid = teachingGrid();
  const {master} = scenario(grid, true);
  const conflict = master.pairs().find(pair => pair.kind === 'conflict');
  master.resolvePair(conflict.left, conflict.right, 'rework');
  assert.equal(master.compose().blocked.length, 1);
  master.setPolicy('protection');
  assert.equal(master.compose().blocked.length, 1);
});

test('only true conflicts accept a pair verdict', () => {
  const grid = teachingGrid();
  const {master, revisions} = scenario(grid);
  assert.throws(() => master.resolvePair(revisions.A.id, revisions.B.id, 'compose'), /shared-cell conflict/);
});

test('changing policy clears manual pair verdicts', () => {
  const grid = teachingGrid();
  const {master} = scenario(grid, true);
  const conflict = master.pairs().find(pair => pair.kind === 'conflict');
  master.resolvePair(conflict.left, conflict.right, 'keep-left');
  master.setPolicy('protection');
  assert.equal(master.pair(conflict.left, conflict.right).resolution, null);
});

test('independent revisions never block and need no verdict', () => {
  const grid = teachingGrid();
  const {master, revisions} = scenario(grid, true);
  const independent = master.pairs().filter(pair => pair.kind === 'independent');
  assert.ok(independent.length >= 3);
  for (const pair of independent) {
    assert.equal(pair.safe, true);
    assert.equal(pair.resolution, null);
  }
  assert.ok(master.statuses().find(status => status.id === revisions.C.id).signed);
});

test('master rejects work without a grid or an author', () => {
  const idle = createMaster();
  assert.throws(() => idle.addRevision({author: 'A', mask: {}}), /Open a source/);
  const grid = teachingGrid();
  idle.setGrid(grid);
  assert.throws(() => idle.addRevision({author: '', mask: makeMask(grid, {start: .1, end: .2, low: 100, high: 200, gain: .5})}), /named operator/);
});

function blocked(result) {
  return result.blocked.length;
}
