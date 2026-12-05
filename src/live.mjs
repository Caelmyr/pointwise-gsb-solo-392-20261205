import {writeWav} from './wav.mjs';
import {makeMask} from './mask.mjs';
import {analyze} from './analysis.mjs';
import {createStreamingRepair} from './stream.mjs';
import {evaluateStream} from './metrics.mjs';

const read = id => document.getElementById(id);

// The offline workbench publishes its current source and region here so the
// live panel reuses exactly the same repair band and attenuation strength.
let liveSource = null;
window.reedcutPublishSource = source => {
  liveSource = source;
  read('live-run').disabled = !source;
};

function parseChunks(text) {
  const sizes = text.split(',').map(value => Number(value.trim())).filter(value => value !== 0);
  if (!sizes.length || sizes.some(value => !Number.isInteger(value) || value <= 0)) {
    throw new Error('Block sizes must be positive integers separated by commas.');
  }
  return sizes;
}

function runLiveFeed(event) {
  event.preventDefault();
  if (!liveSource) return;
  const report = read('live-report');
  try {
    const deadline = read('live-deadline').valueAsNumber;
    if (!Number.isInteger(deadline) || deadline <= 0) throw new Error('Max wait must be a positive integer number of samples.');
    const chunkSizes = parseChunks(read('live-chunks').value);
    const residualLimitDb = read('live-residual-limit').valueAsNumber;
    const lineLimitDb = read('live-line-limit').valueAsNumber;
    const truncate = read('live-truncate').checked;

    const fullLength = liveSource.pcm.length;
    const source = truncate ? liveSource.pcm.slice(0, fullLength - 400) : liveSource.pcm;
    const grid = analyze({rate: liveSource.rate, pcm: source});
    // Build the band against what is actually received, mirroring a real card
    // that only knows the samples it has been handed.
    const region = {
      start: read('start').valueAsNumber,
      end: Math.min(read('end').valueAsNumber, source.length / liveSource.rate - 1e-12),
      low: read('low').valueAsNumber,
      high: read('high').valueAsNumber,
      gain: read('gain').valueAsNumber / 100,
    };
    const mask = makeMask(grid, region);
    const stream = createStreamingRepair({rate: liveSource.rate, mask, deadline});

    const pieces = [];
    let pos = 0;
    let k = 0;
    while (pos < source.length) {
      const end = Math.min(source.length, pos + chunkSizes[k % chunkSizes.length]);
      pieces.push(stream.push(source.slice(pos, end)));
      pos = end;
      k++;
    }
    const tail = stream.flush();
    pieces.push(tail.samples);
    const repaired = new Float64Array(pieces.reduce((n, p) => n + p.length, 0));
    let offset = 0;
    for (const piece of pieces) {
      repaired.set(piece, offset);
      offset += piece.length;
    }

    const protectedLines = [
      {frequency: 250, start: .1, end: .4},
      {frequency: 625, start: .1, end: .4},
    ];
    const measurement = evaluateStream({
      original: source, repaired, rate: liveSource.rate, maskRegion: region,
      protectedLines, residualLimitDb, lineLimitDb,
    });
    const r = tail.report;
    const bypassed = r.bypassRanges.reduce((n, range) => n + range.to - range.from + 1, 0);
    const lines = measurement.lines.map(line =>
      `  ${line.frequency} Hz line: ${line.db.toExponential(2)} dB (limit ±${lineLimitDb}, ` +
      `${Math.abs(line.db) <= lineLimitDb ? 'kept' : 'LOST'})`).join('\n');
    report.textContent =
      `Deadline ${r.algorithmicWaitSamples} samples = ${(r.algorithmicWaitSeconds * 1000).toFixed(2)} ms algorithmic wait\n` +
      `Tail flush wait ${r.tailWaitSamples} samples (${(r.tailWaitSeconds * 1000).toFixed(2)} ms)\n` +
      `Frames ${r.framesProcessed}, partial-coverage samples ${r.partialSamples}, dry bypass ${bypassed}\n` +
      `Zero-padded tail ${r.zeroPadSamples} samples; unapplied mask ${r.unappliedMaskSeconds.toFixed(3)} s ` +
      `(lost scope past the received end)\n` +
      `Whistle residual ${measurement.residual.db.toFixed(2)} dB (limit ${residualLimitDb}, ` +
      `${measurement.pass.residual ? 'pass' : 'FAIL'})\n` +
      `${lines}\n` +
      `Clicks ${measurement.jumps.count} (max jump ${measurement.jumps.maxJump.toFixed(4)}, ` +
      `threshold ${measurement.jumps.threshold.toFixed(4)})\n` +
      `Output ${repaired.length} of ${fullLength} source samples`;

    const buffer = writeWav(liveSource.rate, repaired);
    const url = URL.createObjectURL(new Blob([buffer], {type: 'audio/wav'}));
    const play = read('live-play');
    play.disabled = false;
    play.onclick = () => {
      const audio = new Audio(url);
      audio.play();
    };
    const download = read('live-download');
    download.disabled = false;
    download.onclick = () => {
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `reedcut-live-D${deadline}.wav`;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    };
  } catch (error) {
    report.textContent = error.message;
  }
}

read('live-controls').addEventListener('submit', runLiveFeed);
read('live-run').disabled = true;
