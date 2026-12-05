// Signable export package. The seal binds the rendered WAV and the full audit
// to the exact source bytes: replacing the interview file invalidates every
// earlier silence decision and every earlier seal automatically.
import {writeWav} from './wav.mjs';

export async function sha256(buffer) {
  if (globalThis.crypto?.subtle) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', buffer);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  const {createHash} = await import('node:crypto');
  return createHash('sha256').update(Buffer.from(buffer)).digest('hex');
}

export function sealableReport(audit) {
  if (!audit?.chosen) throw new Error('No compliant plan exists; this export cannot be sealed.');
  const {chosen, rows} = audit;
  return {
    sourceLabel: audit.sourceLabel,
    sourceSha256: audit.sourceHash,
    silenceFloorDb: audit.silenceFloorDb,
    limits: {
      neighborLossDb: audit.allowedNeighborLossDb,
      cueRemainingDb: audit.allowedCueRemainingDb,
      outsideErrorDb: audit.allowedOutsideErrorDb,
    },
    chosen: {
      windowSize: chosen.windowSize,
      hop: chosen.hop,
      timeMarginMs: chosen.timeMarginMs,
      metrics: chosen.metrics,
      layers: chosen.layers.map((layer) => ({
        label: layer.label,
        time: {
          requestedStartSecond: layer.startSecond,
          requestedEndSecond: layer.endSecond,
          frameFirst: layer.frameFirst,
          frameLast: layer.frameLast,
          centerFirstSample: layer.centerFirstSample,
          centerLastSample: layer.centerLastSample,
          guardSpanSamples: [layer.spanFirstSample, layer.spanLastSample],
        },
        frequency: {
          requestedLowHertz: layer.lowHertz,
          requestedHighHertz: layer.highHertz,
          binFirst: layer.binFirst,
          binLast: layer.binLast,
          actualLowHertz: layer.binLowHertz,
          actualHighHertz: layer.binHighHertz,
          remainingGain: layer.gain,
        },
      })),
    },
    auditRows: rows.map((row) => ({windowSize: row.windowSize, mode: row.mode, ...row.metrics,
      timeMarginMs: row.timeMarginMs, frequencySpacingHz: row.frequencySpacingHz, compliant: row.compliant})),
  };
}

// Returns the downloadable WAV bytes and a manifest whose hashes cover both the
// source bytes and the rendered bytes. sourceBuffer may be null for in-memory
// sources, in which case the PCM hash is used as the binding identity.
export async function buildSealedPackage({source, sourceBuffer, audit, label}) {
  const wav = writeWav(source.rate, audit.chosen.rendered);
  const sourceSha = sourceBuffer ? await sha256(sourceBuffer)
    : await sha256(writeWav(source.rate, source.pcm));
  const bound = {...audit, sourceHash: sourceSha, sourceLabel: label};
  const report = sealableReport(bound);
  const manifest = {
    format: 'reedcut-seal/v1',
    sealedAt: new Date().toISOString(),
    sourceSha256: sourceSha,
    renderedSha256: await sha256(wav),
    sampleCount: source.pcm.length,
    rate: source.rate,
    ...report,
  };
  const manifestBytes = new TextEncoder().encode(JSON.stringify(manifest, null, 2));
  return {wav, manifest, manifestBytes};
}

// A seal is only valid for the currently loaded source. Any file change changes
// the hash, so a stale silence judgment can never stamp a new interview.
export function sealMatchesSource(manifest, sourceHash) {
  return Boolean(manifest?.sourceSha256 && manifest.sourceSha256 === sourceHash);
}
