import {readWav, writeWav} from './wav.mjs';
import {analyze} from './analysis.mjs';
import {makeMask} from './mask.mjs';
import {difference} from './synthesis.mjs';
import {createEditor} from './revision.mjs';
import {auditPlan, silenceFloor, renderStrategy, planLayer, applyHardGuard} from './margin.mjs';
import {buildFixture} from './fixture.mjs';
import {buildSealedPackage, sealMatchesSource, sha256} from './seal.mjs';

const read = (id) => document.getElementById(id);
const layerFields = [
  ['start', 'end', 'low', 'high', 'gain'],
  ['start2', 'end2', 'low2', 'high2', 'gain2'],
];
const modes = ['original', 'repaired', 'difference'];
const editor = createEditor();
let loading = 0;
let source = null;
let viewport = null;
let audioUrl = null;
let currentAudio = null;
let sourceBuffer = null;
let sourceHash = null;
let audit = null;
let sealedPackage = null;

function layerParameters(layerIndex) {
  const values = Object.fromEntries(layerFields[layerIndex].map((id) => [id, read(id).valueAsNumber]));
  const keys = layerFields[0];
  return {
    label: layerIndex === 0 ? 'master' : 'cue',
    start: values[keys[0]], end: values[keys[1]], low: values[keys[2]], high: values[keys[3]],
    gain: values[keys[4]] / 100,
  };
}
function allParameters() {
  return layerFields.map((_, index) => layerParameters(index));
}
function guarantees() {
  return {
    allowedNeighborLossDb: read('neighbor-limit').valueAsNumber,
    allowedCueRemainingDb: read('cue-limit').valueAsNumber,
    allowedOutsideErrorDb: read('outside-limit').valueAsNumber,
  };
}
function message(text) { read('status').textContent = text; }
function invalidate() {
  editor.begin();
  audit = null;
  sealedPackage = null;
  read('audit-report').replaceChildren();
  if (currentAudio && currentAudio !== 'original') audition('original');
  refresh();
}
function clearAudio() {
  const element = read('audio');
  element.pause(); element.removeAttribute('src'); element.load();
  if (audioUrl) URL.revokeObjectURL(audioUrl);
  audioUrl = null; currentAudio = null;
}
function refresh() {
  const rendered = editor.get();
  read('render').disabled = !source;
  read('audit').disabled = !source;
  read('original').disabled = !source;
  for (const id of ['repaired', 'difference']) read(id).disabled = !rendered;
  read('download').disabled = !rendered;
  read('seal').disabled = !sealedPackage;
  for (const id of modes) read(id).setAttribute('aria-pressed', String(id === currentAudio));
}
function audition(mode) {
  const result = editor.get();
  const pcm = mode === 'original' ? source?.pcm : result?.[mode];
  if (!pcm) return;
  clearAudio();
  const element = read('audio');
  audioUrl = URL.createObjectURL(new Blob([writeWav(source.rate, pcm)], {type: 'audio/wav'}));
  element.src = audioUrl; currentAudio = mode;
  refresh();
}

function raster(grid) {
  const image = document.createElement('canvas');
  image.width = grid.frames.length;
  image.height = grid.size / 2 + 1;
  const ctx = image.getContext('2d');
  const bitmap = ctx.createImageData(image.width, image.height);
  for (let index = 0; index < image.width; index++) {
    const {real, imag} = grid.frames[index];
    for (let bin = 0; bin < image.height; bin++) {
      const relative = Math.hypot(real[bin], imag[bin]) / grid.size;
      const intensity = Math.max(0, Math.min(1, (20 * Math.log10(relative + 1e-9) + 90) / 70));
      const offset = ((image.height - 1 - bin) * image.width + index) * 4;
      bitmap.data[offset] = 18 + 232 * intensity;
      bitmap.data[offset + 1] = 12 + 162 * intensity ** 1.6;
      bitmap.data[offset + 2] = 15 + 93 * intensity ** 2.6;
      bitmap.data[offset + 3] = 255;
    }
  }
  ctx.putImageData(bitmap, 0, 0);
  return image;
}
function drawRect(brush, spec, duration, rate, color) {
  const w = brush.canvas.clientWidth;
  const h = brush.canvas.clientHeight;
  const x = spec.start / duration * w;
  const top = h - spec.high / (rate / 2) * h;
  const width = (spec.end - spec.start) / duration * w;
  const height = (spec.high - spec.low) / (rate / 2) * h;
  brush.fillStyle = color.fill; brush.fillRect(x, top, width, height);
  brush.strokeStyle = color.stroke; brush.lineWidth = 1.5; brush.strokeRect(x, top, width, height);
}
function draw() {
  const canvas = read('canvas');
  const ratio = window.devicePixelRatio || 1;
  const w = canvas.clientWidth; const h = canvas.clientHeight;
  canvas.width = Math.round(w * ratio); canvas.height = Math.round(h * ratio);
  if (!source || !viewport || !w || !h) return;
  const brush = canvas.getContext('2d');
  brush.scale(ratio, ratio);
  brush.imageSmoothingEnabled = false;
  brush.drawImage(viewport, 0, 0, w, h);
  const duration = source.pcm.length / source.rate;
  const colors = [
    {fill: 'rgba(255,209,138,.14)', stroke: '#ffe0a2'},
    {fill: 'rgba(138,209,255,.16)', stroke: '#a2d8ff'},
  ];
  allParameters().forEach((spec, index) => {
    try { makeMask(source.grid, spec); drawRect(brush, spec, duration, source.rate, colors[index]); }
    catch { /* invalid layer is simply not drawn */ }
  });
}
function marks(id, labels) {
  read(id).replaceChildren(...labels.map((text) => Object.assign(document.createElement('span'), {textContent: text})));
}

async function openSource(load, label, {fixtureMode = false} = {}) {
  const id = ++loading;
  editor.setSource(null);
  source = null; viewport = null; clearAudio(); audit = null; sealedPackage = null;
  read('audit-report').replaceChildren();
  read('source').textContent = 'Opening source…';
  marks('frequency-ticks', []); marks('time-ticks', []);
  refresh(); draw();
  try {
    let decoded;
    if (fixtureMode) {
      const built = buildFixture();
      decoded = {rate: built.rate, pcm: built.pcm};
      sourceBuffer = writeWav(built.rate, built.pcm);
      read('file').value = '';
    } else {
      sourceBuffer = await load();
      decoded = readWav(sourceBuffer);
    }
    if (id !== loading) return;
    source = {...decoded, id, grid: analyze(decoded)};
    viewport = raster(source.grid);
    editor.setSource(id);
    sourceHash = await sha256(sourceBuffer);
    const duration = source.pcm.length / source.rate;
    const settings = fixtureMode
      ? [0.1, 0.2, 100, 600, 50, 0.305, 0.445, 1984.375, 2031.25, 0]
      : [0, duration, 0, source.rate / 2, 20, 0, duration, 0, source.rate / 2, 20];
    layerFields.flat().forEach((field, i) => read(field).value = settings[i]);
    read('source').textContent =
      `${label} · ${source.rate} Hz · ${source.pcm.length} samples · sha256 ${sourceHash.slice(0, 10)}…`;
    marks('frequency-ticks', [1, .75, .5, .25, 0].map((frac) => `${Math.round(frac * source.rate / 2)} Hz`));
    marks('time-ticks', [0, .25, .5, .75, 1].map((frac) => `${(frac * duration).toFixed(2)} s`));
    message(fixtureMode
      ? 'Fixture ready: cue at 2000 Hz, protected neighbor at 2046.875 Hz. Audit to measure seam leakage.'
      : 'Source ready. Set both layers and audit before sealing.');
    audition('original');
  } catch (error) {
    if (id !== loading) return;
    read('source').textContent = 'No audio loaded';
    message(error.message);
  }
  refresh(); draw();
}

function renderReport(result) {
  const panel = read('audit-report');
  const table = document.createElement('table');
  const head = document.createElement('tr');
  ['Window', 'Mode', 'Time margin (ms)', 'Cue left (dB)', 'Neighbor loss (dB)', 'Seam leak (dB)', 'Outside (dB)', 'OK']
    .forEach((text) => head.appendChild(Object.assign(document.createElement('th'), {textContent: text})));
  table.appendChild(head);
  for (const row of result.rows) {
    const tr = document.createElement('tr');
    if (row.compliant) tr.className = 'compliant';
    [row.windowSize, row.mode, row.timeMarginMs.toFixed(1),
      row.metrics.cueRemainingDb.toFixed(1), row.metrics.neighborLossDb.toFixed(2),
      row.metrics.seamLeakDb.toFixed(2), row.metrics.outsideErrorDb.toFixed(0),
      row.compliant ? 'yes' : 'no'].forEach((text) =>
      tr.appendChild(Object.assign(document.createElement('td'), {textContent: String(text)})));
    table.appendChild(tr);
  }
  const note = document.createElement('p');
  note.textContent = result.chosen
    ? `Sealed plan: ${result.chosen.windowSize}-sample windows, ${result.chosen.timeMarginMs.toFixed(1)} ms time margin, ` +
      `bin spacing ${(source.rate / result.chosen.windowSize).toFixed(2)} Hz. ` +
      `Silence floor ${result.silenceFloorDb.toFixed(1)} dB, recomputed for this source only.`
    : 'No window satisfies the guarantees; sealing is refused. Relax a limit or widen the frequency margin.';
  panel.replaceChildren(table, note);
}

read('demo').addEventListener('click', () => openSource(async () => {
  const response = await fetch('data/teaching-whistle.wav');
  if (!response.ok) throw new Error('The teaching WAV could not open.');
  return response.arrayBuffer();
}, 'Teaching whistle'));
read('fixture').addEventListener('click', () => openSource(null, 'Two-tone interview fixture', {fixtureMode: true}));
read('file').addEventListener('change', (event) => {
  const file = event.target.files[0];
  if (file) openSource(() => file.arrayBuffer(), file.name);
});
for (const id of layerFields.flat()) read(id).addEventListener('input', () => { invalidate(); draw(); });
for (const id of ['neighbor-limit', 'cue-limit', 'outside-limit']) read(id).addEventListener('input', invalidate);

read('audit').addEventListener('click', async () => {
  if (!source) return;
  sealedPackage = null;
  try {
    // The silence floor and seal are always recomputed for the current source;
    // a decision from a replaced interview file can never stamp this export.
    audit = auditPlan({rate: source.rate, pcm: source.pcm}, allParameters(), {
      ...guarantees(), sourceHash, sourceLabel: read('source').textContent,
      silenceFloorDb: silenceFloor(source),
    });
    renderReport(audit);
    if (audit.chosen) {
      sealedPackage = await buildSealedPackage({source, sourceBuffer, audit, label: read('source').textContent});
      if (!sealMatchesSource(sealedPackage.manifest, sourceHash)) throw new Error('Source changed during sealing.');
      message('Compliant plan found and sealed. Render to audition, then download the WAV and manifest.');
    } else {
      message('No compliant plan; the seal is refused.');
    }
  } catch (error) { sealedPackage = null; message(error.message); }
  refresh();
});

read('render').addEventListener('click', () => {
  if (!source) return;
  const revision = editor.begin();
  try {
    const windowSize = audit?.chosen?.windowSize || 512;
    const grid = analyze(source, windowSize, windowSize / 4);
    const layers = allParameters().map((spec) => planLayer(grid, spec));
    let repaired = renderStrategy(grid, layers, 'guarded');
    repaired = applyHardGuard(source.pcm, repaired,
      layers.map((layer) => ({first: layer.spanFirstSample, last: layer.spanLastSample})));
    const removed = difference(source.pcm, repaired);
    if (editor.publish(source.id, revision, {repaired, difference: removed})) {
      message(`Repair ready with ${windowSize}-sample windows. ${source.pcm.length} samples at ${source.rate} Hz.`);
      audition('repaired');
    }
  } catch (error) { message(error.message); }
  refresh();
});

for (const id of modes) read(id).addEventListener('click', () => audition(id));
read('download').addEventListener('click', () => {
  const rendered = editor.get();
  if (!rendered) return;
  const url = URL.createObjectURL(new Blob([writeWav(source.rate, rendered.repaired)], {type: 'audio/wav'}));
  const anchor = document.createElement('a'); anchor.href = url; anchor.download = 'reedcut-repair.wav'; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
});
read('seal').addEventListener('click', () => {
  if (!sealedPackage || !sealMatchesSource(sealedPackage.manifest, sourceHash)) {
    message('The seal is stale for this source. Re-audit after replacing the interview file.');
    sealedPackage = null; refresh(); return;
  }
  const manifestUrl = URL.createObjectURL(new Blob([sealedPackage.manifestBytes], {type: 'application/json'}));
  const anchor = document.createElement('a');
  anchor.href = manifestUrl; anchor.download = 'reedcut-seal.json'; anchor.click();
  setTimeout(() => URL.revokeObjectURL(manifestUrl), 2000);
});
new ResizeObserver(draw).observe(read('canvas'));
refresh();
