import {influence, classifyPair} from './influence.mjs';
import {synthesizeGains, difference, cellIndex} from './synthesis.mjs';

const PAIR_KINDS = {
  independent: {safe: true, severity: 'none'},
  edge: {safe: true, severity: 'notice'},
  conflict: {safe: false, severity: 'warning'},
};

function pairKey(a, b) {
  return [a, b].sort().join('|');
}

// The master owns every accepted revision but never forgets who signed it.
// Renders are always rebuilt from the original grid, so one operator's withdraw
// can only remove their own cells and can never discard another signature.
export function createMaster(initialPolicy = 'coverage') {
  let policy = initialPolicy === 'protection' ? 'protection' : 'coverage';
  let sequence = 0;
  let grid = null;
  const revisions = new Map();
  const resolutions = new Map(); // pair key -> 'rework' | 'compose' | 'keep-left' | 'keep-right'

  function setGrid(next) {
    if (!next || !next.frames || !next.pcm) throw new Error('The master needs an analyzed grid and its original PCM.');
    grid = next;
  }

  function addRevision({author, label, mask, gain, params = null}) {
    if (!grid) throw new Error('Open a source before accepting a revision.');
    if (!author || typeof author !== 'string') throw new Error('Each revision needs a named operator.');
    const id = `rev-${++sequence}`;
    const footprint = influence(grid, mask);
    if (!footprint.frameIndexes.length) throw new Error('That selection contains no analysis frame.');
    const revision = {id, author, label: label || id, mask, gain, params, footprint, active: true, signed: true};
    revisions.set(id, revision);
    return revision;
  }

  function list() {
    return [...revisions.values()];
  }

  function activeRevisions() {
    return list().filter(revision => revision.active);
  }

  // Static relationship between two stored revisions, independent of active state.
  function pair(leftId, rightId) {
    const left = revisions.get(leftId);
    const right = revisions.get(rightId);
    if (!left || !right) throw new Error('Unknown revision in pair.');
    const verdict = classifyPair(left.footprint, right.footprint);
    return {
      key: pairKey(leftId, rightId),
      left: leftId, right: rightId,
      authors: [left.author, right.author],
      ...verdict,
      safe: PAIR_KINDS[verdict.kind].safe,
      resolution: resolutions.get(pairKey(leftId, rightId)) || null,
    };
  }

  function pairs() {
    const all = list();
    const result = [];
    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) result.push(pair(all[i].id, all[j].id));
    }
    return result;
  }

  function defaultResolution(kind) {
    if (kind === 'conflict') return policy === 'coverage' ? 'compose' : 'rework';
    return null;
  }

  function setPolicy(next) {
    if (next !== 'coverage' && next !== 'protection') throw new Error('Unknown combine policy.');
    policy = next;
    resolutions.clear();
    return policy;
  }

  function getPolicy() { return policy; }

  // A manual verdict on a conflicting pair. Edge and independent pairs need none.
  function resolvePair(leftId, rightId, decision) {
    const verdict = pair(leftId, rightId);
    if (verdict.kind !== 'conflict') throw new Error('Only a shared-cell conflict needs a verdict.');
    if (!['rework', 'compose', 'keep-left', 'keep-right'].includes(decision)) throw new Error('Unknown pair verdict.');
    resolutions.set(verdict.key, decision);
    return pair(leftId, rightId);
  }

  function decide(verdict) {
    return verdict.resolution || defaultResolution(verdict.kind);
  }

  function blockedPairsAmong(entries) {
    const ids = new Set(entries.map(revision => revision.id));
    return pairs().filter(verdict =>
      verdict.kind === 'conflict' &&
      ids.has(verdict.left) && ids.has(verdict.right) &&
      revisions.get(verdict.left).active && revisions.get(verdict.right).active &&
      decide(verdict) === 'rework');
  }

  // Build the per-cell gain table for a chosen set of revisions, applying the
  // current pair verdicts. A blocked rework conflict returns null gains.
  function plan(entries = activeRevisions()) {
    const binCount = grid.size / 2 + 1;
    const owners = new Map(); // cell key -> revision ids
    const entriesById = new Map(entries.map(revision => [revision.id, revision]));
    const blocked = blockedPairsAmong(entries);
    if (blocked.length) return {blocked, gains: null};

    for (const revision of entries) {
      for (const key of revision.footprint.cells) {
        if (!owners.has(key)) owners.set(key, []);
        owners.get(key).push(revision.id);
      }
    }
    const gains = {};
    for (const [key, ids] of owners) {
      const frame = Math.floor(key / binCount);
      const bin = key % binCount;
      let value = 1;
      if (ids.length === 1) {
        value = entriesById.get(ids[0]).gain;
      } else {
        // This demo's conflicts are pairwise; each pair carries an explicit verdict.
        const [firstId, secondId] = ids;
        const decision = decide(pair(firstId, secondId));
        const first = entriesById.get(firstId);
        const second = entriesById.get(secondId);
        if (decision === 'keep-left') value = first.gain;
        else if (decision === 'keep-right') value = second.gain;
        else value = first.gain * second.gain; // compose, the coverage default
      }
      gains[cellIndex(frame, bin, binCount)] = value;
    }
    return {blocked: [], gains};
  }

  function render(entries) {
    const {blocked, gains} = plan(entries);
    if (blocked.length) return {blocked, rendered: null, difference: null, gains: null};
    const rendered = synthesizeGains(grid, gains);
    return {blocked: [], rendered, difference: difference(grid.pcm, rendered), gains};
  }

  // Solo render of one signed revision, rebuilt from the original grid.
  function solo(revisionId) {
    const revision = revisions.get(revisionId);
    if (!revision) throw new Error('Unknown revision.');
    return render([revision]);
  }

  // What the master becomes if this operator's revisions are removed, without
  // changing stored state. Only the named operator may exercise the withdraw.
  function previewWithdraw(author) {
    const mine = list().filter(revision => revision.author === author);
    if (!mine.length) throw new Error(`${author} has no signed revision here.`);
    const remaining = activeRevisions().filter(revision => revision.author !== author);
    const keptSignatures = remaining.map(revision => ({id: revision.id, author: revision.author}));
    const result = render(remaining);
    return {
      author,
      withdrawn: mine.map(revision => revision.id),
      keptSignatures,
      blocked: result.blocked,
      rendered: result.rendered,
      difference: result.difference,
    };
  }

  function withdraw(author) {
    const preview = previewWithdraw(author);
    for (const revision of list()) if (revision.author === author) revision.active = false;
    return preview;
  }

  function reinstate(revisionId, author) {
    const revision = revisions.get(revisionId);
    if (!revision) throw new Error('Unknown revision.');
    if (revision.author !== author) throw new Error('Only the signing operator can reinstate this revision.');
    revision.active = true;
    return revision;
  }

  // Protected frames are frames no active revision attenuated. A sample is only
  // truly protected when no modified frame's Hann window reaches it; everything
  // inside a modified frame's window span is a touched (edge) sample. The
  // protected samples must return exactly to the original tape.
  function verifyProtected(rendered, tolerance = 1e-10) {
    const modifiedFrames = new Set();
    const touchedSamples = new Uint8Array(grid.length);
    for (const revision of activeRevisions()) {
      for (const index of revision.footprint.frameIndexes) {
        modifiedFrames.add(index);
        const frame = grid.frames[index];
        const start = Math.max(0, frame.start);
        const end = Math.min(grid.length, frame.start + grid.size);
        for (let j = start; j < end; j++) touchedSamples[j] = 1;
      }
    }
    const protectedFrames = [];
    grid.frames.forEach((frame, index) => {
      if (!modifiedFrames.has(index)) protectedFrames.push(index);
    });
    let maxDeviation = 0;
    let mismatches = 0;
    let protectedSampleCount = 0;
    for (let j = 0; j < grid.length; j++) {
      if (touchedSamples[j]) continue;
      protectedSampleCount++;
      const delta = Math.abs(rendered[j] - grid.pcm[j]);
      if (delta > tolerance) mismatches++;
      if (delta > maxDeviation) maxDeviation = delta;
    }
    return {protectedFrames, protectedSampleCount, maxDeviation, mismatches, tolerance};
  }

  // Near-edge movement: in every window overlap zone between two cell-disjoint
  // revisions, report the largest change each side's solo render and the
  // combined render make against the protected original tape.
  function edgeReport(combined) {
    const reports = [];
    for (const verdict of pairs()) {
      if (verdict.kind !== 'edge') continue;
      const left = revisions.get(verdict.left);
      const right = revisions.get(verdict.right);
      if (!left.active || !right.active) continue;
      const soloLeft = solo(left.id).rendered;
      const soloRight = solo(right.id).rendered;
      const {start, end} = verdict.overlap;
      let soloLeftDelta = 0;
      let soloRightDelta = 0;
      let combinedDelta = 0;
      for (let j = start; j < end; j++) {
        soloLeftDelta = Math.max(soloLeftDelta, Math.abs(soloLeft[j] - grid.pcm[j]));
        soloRightDelta = Math.max(soloRightDelta, Math.abs(soloRight[j] - grid.pcm[j]));
        combinedDelta = Math.max(combinedDelta, Math.abs(combined[j] - grid.pcm[j]));
      }
      reports.push({
        pair: verdict.key,
        authors: verdict.authors,
        overlap: verdict.overlap,
        overlapSeconds: {start: start / grid.rate, end: end / grid.rate},
        maxSoloLeftDelta: soloLeftDelta,
        maxSoloRightDelta: soloRightDelta,
        maxCombinedDelta: combinedDelta,
      });
    }
    return reports;
  }

  function statuses() {
    return list().map(revision => ({
      id: revision.id,
      author: revision.author,
      label: revision.label,
      active: revision.active,
      signed: revision.signed,
      gain: revision.gain,
      span: revision.footprint.span,
      spanSeconds: {
        start: revision.footprint.span.start / grid.rate,
        end: revision.footprint.span.end / grid.rate,
      },
      frameIndexes: revision.footprint.frameIndexes,
      cellCount: revision.footprint.cells.size,
      params: revision.params,
    }));
  }

  // Full master render plus every audit figure the workbench surface shows.
  function compose() {
    const result = render();
    if (result.blocked.length) {
      return {
        policy,
        blocked: result.blocked,
        rendered: null,
        difference: null,
        protected: null,
        edges: [],
        revisions: statuses(),
        pairs: pairs(),
      };
    }
    return {
      policy,
      blocked: [],
      rendered: result.rendered,
      difference: result.difference,
      protected: verifyProtected(result.rendered),
      edges: edgeReport(result.rendered),
      revisions: statuses(),
      pairs: pairs(),
    };
  }

  return {
    setGrid, addRevision, list, pairs, pair, setPolicy, getPolicy, resolvePair,
    plan, render, solo, previewWithdraw, withdraw, reinstate,
    verifyProtected, edgeReport, compose, statuses,
  };
}
