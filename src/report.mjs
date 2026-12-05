// Build the inspectable patrol conclusion. Every marked anomaly carries the
// actual spectrum frame that measured it, the original sample range it spans
// and the resolution that produced it. Coarse-only entries are reported as
// unverified; heatmap color alone never counts as a measurement.
import {levelById, resolutionOf} from './levels.mjs';
import {toDb} from './detector.mjs';

export function buildReport(source, result, options) {
  const {rate} = source;
  const findings = result.findings.map(finding => {
    const level = levelById(finding.level);
    const resolution = resolutionOf(level, rate);
    const frame = finding.peakFrame;
    const peakBin = Math.round(finding.peakHz * frame.size / rate);
    const evidenceBins = [];
    for (let bin = Math.max(1, peakBin - 3); bin <= Math.min(frame.size / 2, peakBin + 3); bin++) {
      evidenceBins.push({
        bin,
        hz: bin * rate / frame.size,
        magnitudeDb: toDb(Math.hypot(frame.real[bin], frame.imag[bin]) / frame.size),
      });
    }
    return {
      kind: finding.kind,
      status: finding.status,
      statusReason: finding.statusReason,
      time: {
        startSeconds: finding.start,
        endSeconds: finding.end,
        startSample: finding.startSample,
        endSample: finding.endSample,
      },
      frequency: {
        lowHz: finding.lowHz,
        highHz: finding.highHz,
        peakHz: finding.peakHz,
        peakDb: finding.peakDb,
      },
      resolution: {
        level: finding.level,
        windowSamples: level.size,
        hopSamples: level.hop,
        binHz: resolution.freqHz,
        windowMs: resolution.timeMs,
        hopMs: resolution.hopMs,
      },
      evidence: {
        frameCenterSample: frame.center,
        frameCenterSeconds: frame.center / rate,
        frameStartSample: frame.start,
        windowSamples: frame.size,
        hopSamples: level.hop,
        localBins: evidenceBins,
      },
      coarseReference: finding.coarseId,
    };
  });
  return {
    source: {
      rate,
      samples: source.pcm.length,
      durationSeconds: source.pcm.length / rate,
      name: options.name || 'uploaded recording',
    },
    mode: options.mode,
    budget: {
      windowLimit: result.budget,
      windowsUsed: result.windowsUsed,
      windowsRemaining: result.windowsRemaining,
      withinBudget: result.windowsUsed <= result.budget,
      ledger: result.ledger,
    },
    intervals: {
      protected: (options.mustCover || []).map(part => ({...part})),
      ignored: (options.ignore || []).map(part => ({...part})),
    },
    summary: {
      total: findings.length,
      verifiedFine: findings.filter(f => f.status === 'verified-fine').length,
      verifiedMedium: findings.filter(f => f.status === 'verified-medium').length,
      unverified: findings.filter(f => f.status === 'unverified').length,
    },
    findings,
    notice: 'unverified entries come from the coarse coverage map only and must not be treated as precise measurements.',
  };
}
