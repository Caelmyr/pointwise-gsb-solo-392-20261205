import {transform} from './fft.mjs';
import {hann} from './analysis.mjs';
import {scalePair} from './mask.mjs';

function grow(buffer, needed) {
  if (buffer && buffer.length >= needed) return buffer;
  let size = buffer ? buffer.length : 1024;
  while (size < needed) size *= 2;
  const next = new Float64Array(size);
  if (buffer) next.set(buffer);
  return next;
}

function mergeRange(ranges, index) {
  const last = ranges[ranges.length - 1];
  if (last && index === last.to + 1) last.to = index;
  else ranges.push({from: index, to: index});
}

/**
 * Push-based, low-latency version of the offline mask repair.
 *
 * Options:
 *   rate     - sample rate in Hz
 *   mask     - mask shape from makeMask(): {a, b, first, last, gain}, all in
 *              absolute samples / bins; frame centers in [a, b) are attenuated
 *   window   - analysis window size (power of two, default 512)
 *   hop      - analysis hop (default 128)
 *   deadline - maximum wait in samples: input sample j is released for playback
 *              no later than the push that delivers sample j + deadline.
 *
 * A frame centered at c needs input through c + window/2 - 1. With the default
 * 512/128 grid every sample is fully covered once 511 later samples arrived, so
 * deadline >= 511 reproduces the offline render sample-for-sample. Tighter
 * deadlines release samples normalized by the frames already available; samples
 * no frame can reach in time pass through dry and are reported as bypass ranges.
 */
export function createStreamingRepair({rate, mask, window = 512, hop = 128, deadline}) {
  if (!Number.isInteger(rate) || rate < 8000 || rate > 48000) throw new Error('Invalid sample rate.');
  if (!Number.isInteger(deadline) || deadline <= 0) throw new Error('Max wait must be a positive integer number of samples.');
  if (window < 4 || (window & (window - 1)) || !Number.isInteger(hop) || hop <= 0 || hop > window / 2) {
    throw new Error('Invalid analysis window.');
  }
  for (const key of ['a', 'b', 'first', 'last', 'gain']) {
    if (!Number.isFinite(mask[key])) throw new Error('The repair band is incomplete.');
  }
  const half = window / 2;
  const weights = hann(window);

  let input = null;               // received samples, valid indices [0, received)
  let acc = null;                 // overlap-add numerator
  let wsum = null;                // accumulated squared window weights
  let received = 0;
  let released = 0;
  let nextCenter = 0;
  let horizon = -hop;             // last processed frame center
  let partialSamples = 0;
  let bypassRanges = [];
  const pushes = [];

  const readAt = index => (index >= 0 && index < received ? input[index] : 0);
  const lastCoveringCenter = index => hop * Math.floor((index + half) / hop);
  const isFullyCovered = index => lastCoveringCenter(index) <= horizon;

  function processFrame() {
    const center = nextCenter;
    const start = center - half;
    const real = new Float64Array(window);
    const imag = new Float64Array(window);
    for (let i = 0; i < window; i++) real[i] = readAt(start + i) * weights[i];
    transform(real, imag);
    if (center >= mask.a && center < mask.b) {
      for (let bin = mask.first; bin <= mask.last; bin++) scalePair({real, imag}, bin, mask.gain);
    }
    transform(real, imag, true);
    acc = grow(acc, Math.min(center + half, Math.max(received, 1)));
    wsum = grow(wsum, Math.min(center + half, Math.max(received, 1)));
    const hi = Math.min(center + half, received);
    for (let j = Math.max(0, start); j < hi; j++) {
      const coefficient = weights[j - start];
      acc[j] += real[j - start] * coefficient;
      wsum[j] += coefficient ** 2;
    }
    horizon = center;
    nextCenter += hop;
  }

  function processAvailableFrames() {
    while (nextCenter + half <= received) processFrame();
  }

  function release(limit, deadlineDriven) {
    if (released >= limit) return new Float64Array(0);
    acc = grow(acc, Math.max(limit, 1));
    wsum = grow(wsum, Math.max(limit, 1));
    const out = new Float64Array(limit - released);
    for (let j = released; j < limit; j++) {
      if (wsum[j] > 0) {
        out[j - released] = acc[j] / wsum[j];
        if (deadlineDriven && !isFullyCovered(j)) partialSamples++;
      } else {
        // No analysis frame can be built before this sample's deadline: emit
        // the dry signal rather than silence, and record the lost scope.
        out[j - released] = readAt(j);
        mergeRange(bypassRanges, j);
      }
    }
    released = limit;
    return out;
  }

  function pushChunk(chunk) {
    const data = Float64Array.from(chunk, value => {
      if (!Number.isFinite(value)) throw new Error('Input PCM contains a non-finite sample.');
      return value;
    });
    if (!data.length) return new Float64Array(0);
    input = grow(input, received + data.length);
    input.set(data, received);
    received += data.length;
    processAvailableFrames();
    const playable = release(received - deadline, true);
    pushes.push({
      chunkSamples: data.length,
      received,
      releasedSamples: playable.length,
      buffered: received - released,
    });
    return playable;
  }

  function endStream() {
    if (!received) throw new Error('No input samples were received.');
    // Same final frame as analysis.analyze: last center is hop*ceil((N-1)/hop),
    // missing tail samples are zero-padded inside the final windows.
    const lastCenter = hop * Math.ceil((received - 1) / hop);
    while (nextCenter <= lastCenter) processFrame();
    const bufferedAtFlush = received - released;
    const tail = release(received, false);
    const zeroPadSamples = Math.max(0, lastCenter + half - received);
    // The received span is always fully covered (flush builds the same final,
    // zero-padded frames as the offline analyzer). Only mask time beyond the
    // last received sample can never be applied.
    const unreceivedMaskSamples = Math.max(0, mask.b - Math.max(mask.a, received));
    return {
      samples: tail,
      report: {
        inputSamples: received,
        outputSamples: received,
        framesProcessed: nextCenter / hop,
        zeroPadSamples,
        deadline,
        // Algorithmic latency is exactly the configured deadline: with a
        // continuously fed card, sample j is released once sample j+deadline
        // arrives. Wall-clock jitter from block scheduling is a property of
        // the card, not the repair; the final flush waits for the tail window.
        algorithmicWaitSamples: deadline,
        algorithmicWaitSeconds: deadline / rate,
        tailWaitSamples: bufferedAtFlush,
        tailWaitSeconds: bufferedAtFlush / rate,
        partialSamples,
        bypassRanges,
        unappliedMaskSamples: unreceivedMaskSamples,
        unappliedMaskSeconds: unreceivedMaskSamples / rate,
        pushes: pushes.slice(),
      },
    };
  }

  return {
    push: pushChunk,
    flush: endStream,
    stats() {
      return {
        received, released, buffered: received - released,
        deadline, partialSamples,
        bypassRanges: bypassRanges.map(range => ({...range})),
      };
    },
  };
}
