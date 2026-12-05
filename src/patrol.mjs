// Budgeted multi-resolution patrol. The workbench only locates alarms; it
// never edits the samples. Every windowed FFT is counted against the budget
// and every reported finding carries the real frame that measured it.

import {LEVELS, levelById, frameCount, alignStart, resolutionOf} from './levels.mjs';
import {analyzeSegment} from './analysis.mjs';
import {detect, overlapScore} from './detector.mjs';

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

function intervalKey(part) {
  return `${part.start.toFixed(4)}-${part.end.toFixed(4)}`;
}

function validateIntervals(parts, lengthSamples, name) {
  for (const part of parts) {
    if (!Number.isFinite(part.start) || !Number.isFinite(part.end) || part.end <= part.start) {
      throw new Error(`Each ${name} interval needs a start before its end.`);
    }
    if (part.start < 0 || part.end > lengthSamples) throw new Error(`A ${name} interval lies outside the recording.`);
  }
  const sorted = [...parts].sort((a, b) => a.start - b.start);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].start < sorted[i - 1].end) throw new Error(`${name} intervals must not overlap.`);
  }
}

// Split [0, length) into covered spans and the spans that fall inside an
// ignored interval. Covered spans are hop-aligned so frames never duplicate.
function tile(lengthSamples, hop, ignored) {
  const spans = [];
  let cursor = 0;
  for (const gap of [...ignored].sort((a, b) => a.start - b.start)) {
    const stop = Math.min(gap.start, lengthSamples);
    if (stop > cursor) spans.push({start: alignStart(cursor, hop), end: stop});
    cursor = Math.max(cursor, gap.end);
  }
  if (cursor < lengthSamples) spans.push({start: alignStart(cursor, hop), end: lengthSamples});
  return spans.filter(span => span.end > span.start);
}

function costOf(spans, hop) {
  return spans.reduce((sum, span) => sum + frameCount(span.start, span.end, hop), 0);
}

function mergeIntervals(parts) {
  const sorted = [...parts].map(part => ({...part})).sort((a, b) => a.start - b.start);
  const merged = [];
  for (const part of sorted) {
    const last = merged[merged.length - 1];
    if (last && part.start <= last.end) last.end = Math.max(last.end, part.end);
    else merged.push({...part});
  }
  return merged;
}

export function planPatrol({lengthSamples, rate, budget, mode = 'guarantee', mustCover = [], ignore = []}) {
  if (!Number.isInteger(budget) || budget <= 0) throw new Error('The analysis budget must be a positive whole number of windows.');
  if (!['guarantee', 'full'].includes(mode)) throw new Error('Choose guarantee or full patrol mode.');
  const coarse = levelById('coarse'), medium = levelById('medium'), fine = levelById('fine');
  const asSamples = part => ({...part, start: Math.round(part.start * rate), end: Math.round(part.end * rate)});
  const coverParts = mergeIntervals(mustCover.map(asSamples));
  const ignoredParts = mergeIntervals(ignore.map(asSamples));
  validateIntervals(coverParts, lengthSamples, 'protected');
  validateIntervals(ignoredParts, lengthSamples, 'ignored');
  for (const cover of coverParts) {
    for (const gap of ignoredParts) {
      if (cover.start < gap.end && gap.start < cover.end) throw new Error('Protected and ignored intervals cannot overlap.');
    }
  }
  const coarseSpans = tile(lengthSamples, coarse.hop, ignoredParts);
  const coarseCost = costOf(coarseSpans, coarse.hop);
  if (coarseCost > budget) {
    throw new Error(`Budget ${budget} cannot pay for the ${coarseCost} coarse windows needed for full coverage outside ignored intervals.`);
  }

  const ledger = [{stage:'coarse coverage', level:coarse.id, windows:coarseCost, note:'full coverage outside ignored intervals'}];
  let committed = coarseCost;
  const mandatory = [];
  const plan = {
    budget, mode, rate, lengthSamples,
    ignored: ignoredParts, mustCover: coverParts,
    coarseSpans, mandatory, ledger,
    coarseCost, residual: budget - committed,
    targetLevel: mode === 'full' ? fine.id : coarse.id,
    resolutions: Object.fromEntries(LEVELS.map(level => [level.id, resolutionOf(level, rate)])),
  };

  const reserve = (spans, level, reason) => {
    const windows = costOf(spans, level.hop);
    if (!windows) return 0;
    if (committed + windows > budget) {
      throw new Error(`Budget ${budget} cannot reserve ${windows} ${level.id} windows (${reason}); ${budget - committed} remain after ${committed} committed.`);
    }
    mandatory.push({level: level.id, spans, windows, reason});
    ledger.push({stage:reason, level:level.id, windows, note:'reserved before the run'});
    committed += windows;
    plan.residual = budget - committed;
    return windows;
  };

  if (mode === 'guarantee') {
    for (const cover of coverParts) reserve([cover], fine, cover.reason || 'protected interval');
  } else {
    // Full mode: fine coverage everywhere it is affordable, then medium,
    // leaving the coarse pass to cover the rest without exceeding budget.
    const fineSpans = tile(lengthSamples, fine.hop, ignoredParts);
    const mediumSpans = tile(lengthSamples, medium.hop, ignoredParts);
    if (committed + costOf(fineSpans, fine.hop) <= budget) {
      reserve(fineSpans, fine, 'full fine coverage');
    } else if (committed + costOf(mediumSpans, medium.hop) <= budget) {
      reserve(mediumSpans, medium, 'full medium coverage after fine exceeded the budget');
    } else {
      plan.targetLevel = 'coarse';
      ledger.push({stage:'full coverage', level:'coarse', windows:0, note:'finer full passes exceeded the budget; coarse only'});
    }
  }
  return plan;
}

function runSegment(source, level, span) {
  const grid = analyzeSegment(source, level, span.start, span.end);
  return detect(grid.frames, {
    rate: source.rate, size: level.size, id: level.id,
    segmentStart: span.start, segmentEnd: span.end,
  });
}

function withinProtected(finding, protectedParts) {
  return protectedParts.some(part => finding.startSample >= part.start && finding.endSample <= part.end);
}

// Spend residual budget on candidates, strongest and protected first.
function refine(source, plan, coarseFindings, committed) {
  const medium = levelById('medium'), fine = levelById('fine');
  const candidates = coarseFindings.map(finding => {
    const target = finding.kind === 'sweep' ? medium : fine;
    const pad = target.size;
    const span = {
      start: clamp(alignStart(finding.startSample - pad, target.hop), 0, source.pcm.length),
      end: clamp(finding.endSample + pad, 0, source.pcm.length),
      reason: `${finding.kind} verification`,
    };
    return {finding, target, span, windows: frameCount(span.start, span.end, target.hop)};
  })
    .sort((a, b) => {
      const protect = withinProtected(b.finding, plan.mustCover) - withinProtected(a.finding, plan.mustCover);
      if (protect) return protect;
      return b.finding.peakDb - a.finding.peakDb;
    });

  const ledger = [];
  const verified = [];
  let spent = 0;
  for (const candidate of candidates) {
    if (spent + candidate.windows > plan.residual) {
      ledger.push({stage:`${candidate.finding.kind} at ${candidate.finding.start.toFixed(2)}s`, level:'skipped', windows:0,
        note:`needs ${candidate.windows} windows, only ${plan.residual - spent} remain`});
      continue;
    }
    const measured = runSegment(source, candidate.target, candidate.span);
    spent += candidate.windows;
    ledger.push({stage:`${candidate.finding.kind} at ${candidate.finding.start.toFixed(2)}s`,
      level:candidate.target.id, windows:candidate.windows, note:candidate.span.reason});
    for (const finding of measured) {
      finding.sourceCoarse = candidate.finding.id;
      verified.push(finding);
    }
  }
  return {verified, ledger, spent, total: committed + spent};
}

const levelRank = {fine: 3, medium: 2, coarse: 1};

function sameKind(a, b) {
  return a.kind === b.kind || (a.kind === 'transient' && b.kind === 'tone') || (b.kind === 'transient' && a.kind === 'tone');
}

// Merge repeated measurements of the same acoustic event within one level.
// Distinct close tones overlap in their bin ranges but keep separate peak
// frequencies, so only near-identical peaks measured at overlapping times
// are treated as the same event.
function dedupLevel(findings) {
  const kept = [];
  for (const finding of findings.sort((a, b) => a.startSample - b.startSample)) {
    const duplicate = kept.find(other => {
      if (other.level !== finding.level || !sameKind(other, finding)) return false;
      const timeOverlap = Math.min(other.endSample, finding.endSample) - Math.max(other.startSample, finding.startSample);
      if (timeOverlap <= 0) return false;
      const binHz = finding.peakFrame.rate / finding.peakFrame.size;
      return Math.abs(other.peakHz - finding.peakHz) < 1.5 * binHz;
    });
    if (duplicate) {
      // Keep the longer, louder measurement as the representative.
      if (finding.peakDb >= duplicate.peakDb) Object.assign(duplicate, finding);
    } else {
      kept.push({...finding});
    }
  }
  return kept;
}

// Union adjacent coarse components: close steady tones can be split into
// neighboring coarse blobs, but they are one unresolved cluster until a finer
// pass separates them. Overlapping time and frequency ranges define a group.
function unionCoarse(coarseFindings) {
  const groups = [];
  for (const finding of coarseFindings) {
    const partner = groups.find(group => group.members.some(other =>
      overlapScore(other, finding) > 0 ||
      (finding.startSample < other.endSample && other.startSample < finding.endSample &&
       finding.lowHz <= other.highHz && other.lowHz <= finding.highHz)));
    if (partner) partner.members.push(finding);
    else groups.push({members: [finding]});
  }
  return groups;
}

// Attach every finer measurement to the coarse cluster that covers it.
// One coarse cluster may resolve into several finer findings (close tones);
// finer findings with no coarse parent are kept as their own entries.
function mergeFindings(coarseFindings, refinedFindings, plan) {
  const refined = dedupLevel(refinedFindings);
  const attached = new Set();
  const clusters = unionCoarse(coarseFindings).map(group => {
    const matches = refined
      .filter(finding => !attached.has(finding) &&
        group.members.some(coarse => overlapScore(coarse, finding) > 0))
      .sort((a, b) => levelRank[b.level] - levelRank[a.level]);
    matches.forEach(match => attached.add(match));
    return {group, matches};
  });
  const findings = [];
  for (const {group, matches} of clusters) {
    if (!matches.length) {
      for (const coarse of group.members) {
        findings.push({...coarse, status:'unverified',
          statusReason:'coarse map only; no window budget was left for a verification pass',
          coarseCluster: group.members.map(member => member.id)});
      }
      continue;
    }
    const preferred = matches[0];
    for (const match of matches) {
      const protectedMatch = withinProtected(match, plan.mustCover);
      findings.push({
        ...match,
        status: match.level === 'fine' ? 'verified-fine' : 'verified-medium',
        statusReason: match.reservedReason
          ? `reserved ${match.level} pass: ${match.reservedReason}`
          : (protectedMatch ? 'measured inside a protected interval' : 'refined within the residual analysis budget'),
        coarseId: group.members.map(member => member.id).join(','),
        coarsePeakHz: group.members.map(member => member.peakHz),
        alsoMeasuredAt: matches.filter(other => other !== match && other.level !== match.level).map(other => other.level),
        preferred: match === preferred,
      });
    }
  }
  for (const orphan of refined) {
    if (attached.has(orphan)) continue;
    findings.push({...orphan, status: orphan.level === 'fine' ? 'verified-fine' : 'verified-medium',
      statusReason: orphan.reservedReason ? `reserved ${orphan.level} pass: ${orphan.reservedReason}` : 'resolved without a coarse parent',
      coarseId:null, preferred:true});
  }
  // Several neighboring coarse clusters can attach to the same measured
  // finding; collapse those to one entry while keeping distinct close tones.
  const unique = [];
  for (const finding of findings) {
    const duplicate = unique.find(other => {
      if (other.level !== finding.level || !sameKind(other, finding)) return false;
      const timeOverlap = Math.min(other.endSample, finding.endSample) - Math.max(other.startSample, finding.startSample);
      if (timeOverlap <= 0) return false;
      const binHz = finding.peakFrame.rate / finding.peakFrame.size;
      return Math.abs(other.peakHz - finding.peakHz) < 1.5 * binHz;
    });
    if (!duplicate) unique.push(finding);
  }
  return unique.sort((a, b) => a.startSample - b.startSample || b.peakDb - a.peakDb);
}

export function runPatrol(source, options) {
  const plan = planPatrol({...options, lengthSamples: source.pcm.length, rate: source.rate});
  const coarse = levelById('coarse');
  const coarseFrames = [];
  let coarseWindows = 0;
  for (const span of plan.coarseSpans) {
    const grid = analyzeSegment(source, coarse, span.start, span.end);
    coarseWindows += grid.frames.length;
    coarseFrames.push(...grid.frames);
  }
  const coarseGrid = {rate:source.rate, length:source.pcm.length, size:coarse.size, hop:coarse.hop, id:'coarse', frames:coarseFrames};
  const coarseFindings = detect(coarseGrid.frames, {rate:source.rate, size:coarse.size, id:'coarse'});

  let committed = coarseWindows;
  const reservedFindings = [];
  for (const job of plan.mandatory) {
    const level = levelById(job.level);
    for (const span of job.spans) {
      const grid = analyzeSegment(source, level, span.start, span.end);
      committed += grid.frames.length;
      const found = detect(grid.frames, {
        rate:source.rate, size:level.size, id:level.id,
        segmentStart:span.start, segmentEnd:span.end,
      });
      for (const finding of found) finding.reservedReason = job.reason;
      reservedFindings.push(...found);
    }
  }

  const result = refine(source, plan, coarseFindings, committed);
  const allRefined = [...reservedFindings, ...result.verified];
  const findings = mergeFindings(coarseFindings, allRefined, plan);

  return {
    plan,
    ledger: [...plan.ledger, ...result.ledger],
    spent: result.total,
    budget: plan.budget,
    windowsUsed: result.total,
    windowsRemaining: plan.budget - result.total,
    findings,
    coarseGrid,
  };
}
