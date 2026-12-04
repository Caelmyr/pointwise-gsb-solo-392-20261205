import {readWav,writeWav} from './wav.mjs';
import {analyze} from './analysis.mjs';
import {makeMask} from './mask.mjs';
import {difference,synthesize,synthesizeLine} from './synthesis.mjs';
import {makeLinePlan,makeRectanglePlan} from './line.mjs';
import {measureComparison,measurementChecks,validateChecks} from './measure.mjs';
import {rectangleSettings,lineSettings,keepSettings,checkSettings} from './controls.mjs';
import {createEditor} from './revision.mjs';
import {createRecord} from './record.mjs';
import {paintSpectrum,rasterize} from './spectrum.mjs';

const read = id => document.getElementById(id);
const auditionIds = {original: 'original', rect: 'rect-audio', line: 'line-audio', rectDiff: 'rect-diff', lineDiff: 'line-diff'};
const editor = createEditor();
let loading = 0;
let source = null;
let viewport = null;
let audioUrl = null;
let currentAudio = null;

function message(text) { read('status').textContent = text; }

function clearAudio() {
  const element = read('audio');
  element.pause();
  element.removeAttribute('src');
  element.load();
  if (audioUrl) URL.revokeObjectURL(audioUrl);
  audioUrl = null;
  currentAudio = null;
}

function pcmFor(mode) {
  if (mode === 'original') return source?.pcm ?? null;
  if (mode === 'rect') return editor.get('rect')?.repaired ?? null;
  if (mode === 'line') return editor.get('line')?.repaired ?? null;
  if (mode === 'rectDiff') return editor.get('rect')?.removed ?? null;
  if (mode === 'lineDiff') return editor.get('line')?.removed ?? null;
  return null;
}

function audition(mode) {
  const pcm = pcmFor(mode);
  if (!pcm) return;
  clearAudio();
  const element = read('audio');
  audioUrl = URL.createObjectURL(new Blob([writeWav(source.rate, pcm)], {type: 'audio/wav'}));
  element.src = audioUrl;
  currentAudio = mode;
  refresh();
}

function refresh() {
  const rect = editor.get('rect'), line = editor.get('line');
  read('render').disabled = !source;
  read('render-line').disabled = !source;
  read('render-both').disabled = !source;
  read('original').disabled = !source;
  read('rect-audio').disabled = !rect;
  read('rect-diff').disabled = !rect;
  read('line-audio').disabled = !line;
  read('line-diff').disabled = !line;
  read('download-rect').disabled = !rect;
  read('download-rect-diff').disabled = !rect;
  read('download-line').disabled = !line;
  read('download-line-diff').disabled = !line;
  read('download-record').disabled = !(source && rect && line);
  for (const [mode, id] of Object.entries(auditionIds)) read(id).setAttribute('aria-pressed', String(mode === currentAudio));
}

function geometry() {
  const canvas = read('canvas');
  const width = canvas.clientWidth, height = canvas.clientHeight;
  if (!source || !width || !height) return null;
  return {width, height, duration: source.pcm.length / source.rate, nyquist: source.rate / 2};
}

function draw() {
  const canvas = read('canvas');
  const view = geometry();
  if (!source || !viewport || !canvas.clientWidth || !canvas.clientHeight) return;
  let rectangle = null;
  try { rectangle = rectangleSettings(read); } catch { rectangle = null; }
  if (rectangle && !makeMask(source.grid, rectangle)) rectangle = null;
  const published = editor.get('line');
  paintSpectrum({
    canvas, image: viewport, duration: view.duration, nyquist: view.nyquist,
    rectangle, line: published?.plan ?? previewLinePlan(), anchors: currentAnchors(),
    published: Boolean(published), hop: source.hop, rate: source.rate,
  });
}

function marks(id, labels) {
  read(id).replaceChildren(...labels.map(text => Object.assign(document.createElement('span'), {textContent: text})));
}

async function open(load, label, demo = false) {
  const id = ++loading;
  editor.setSource(null);
  source = null;
  viewport = null;
  anchorValues = [];
  clearAudio();
  read('source').textContent = 'Opening source…';
  marks('frequency-ticks', []); marks('time-ticks', []);
  read('measurements').replaceChildren();
  refresh(); draw();
  try {
    const decoded = readWav(await load());
    if (id !== loading) return;
    source = {...decoded, id, name: label, length: decoded.pcm.length, size: 512, hop: 128, grid: analyze(decoded)};
    viewport = rasterize(source.grid);
    editor.setSource(id);
    const duration = source.pcm.length / source.rate;
    const settings = demo ? [.416, 1.52, 835, 1500, 9] : [0, duration, 0, source.rate / 2, 20];
    ['start', 'end', 'low', 'high', 'gain'].forEach((field, index) => { read(field).value = settings[index]; });
    if (demo) {
      setAnchors([{time: .416, frequency: 890}, {time: .768, frequency: 1068},
        {time: 1.12, frequency: 1244}, {time: 1.52, frequency: 1445}]);
      read('half-width').value = 55;
      read('line-gain').value = 9;
      read('keep-on').checked = true;
      for (const [field, value] of Object.entries({start: .55, end: 1.05, low: 1234.375, high: 1265.625})) {
        read(`keep-${field}`).value = value;
      }
      for (const [field, value] of Object.entries({a: .64, b: 1.24})) {
        read(`check-${field}-start`).value = value;
      }
      read('check-a-end').value = .92;
      read('check-b-end').value = 1.42;
      read('check-tone').value = 1250;
    } else {
      setAnchors([]);
      read('half-width').value = 55;
      read('line-gain').value = 20;
      read('keep-on').checked = false;
      read('keep-start').value = 0; read('keep-end').value = duration;
      read('keep-low').value = 0; read('keep-high').value = source.rate / 2;
      read('check-a-start').value = 0; read('check-a-end').value = Math.round(duration / 2 * 1000) / 1000;
      read('check-b-start').value = Math.round(duration / 2 * 1000) / 1000; read('check-b-end').value = duration;
      read('check-tone').value = 1250;
    }
    read('source').textContent = `${label} · ${source.rate} Hz · ${source.pcm.length} samples`;
    marks('frequency-ticks', [1, .75, .5, .25, 0].map(frac => `${Math.round(frac * source.rate / 2)} Hz`));
    marks('time-ticks', [0, .25, .5, .75, 1].map(frac => `${(frac * duration).toFixed(2)} s`));
    message(demo ? 'Teaching whistle ready. Render both versions to compare.' : 'Source ready. Set regions and anchors, then render.');
    audition('original');
    if (demo) { renderBoth(); audition('original'); }
  } catch (error) {
    if (id !== loading) return;
    read('source').textContent = 'No audio loaded';
    message(error.message);
  }
  refresh(); draw();
}

let anchorValues = [];

function previewLinePlan() {
  if (!source) return null;
  try {
    const settings = lineSettings(read);
    if (settings.anchors.length < 2 || !settings.anchors.every(anchor => Number.isFinite(anchor.time) && Number.isFinite(anchor.frequency))) return null;
    return makeLinePlan(source.grid, {...settings, keep: keepSettings(read)});
  } catch { return null; }
}

function currentAnchors() { return anchorValues.map(anchor => ({...anchor})); }

function anchorRow(anchor) {
  const row = document.createElement('div');
  row.className = 'anchor-row';
  const index = read('anchor-list').children.length + 1;
  const time = Object.assign(document.createElement('input'), {type: 'number', min: '0', step: 'any', className: 'anchor-time',
    value: anchor.time ?? '', 'aria-label': `Anchor ${index} time in seconds`, placeholder: 'time (s)'});
  const frequency = Object.assign(document.createElement('input'), {type: 'number', min: '0', step: 'any', className: 'anchor-frequency',
    value: anchor.frequency ?? '', 'aria-label': `Anchor ${index} frequency in hertz`, placeholder: 'frequency (Hz)'});
  const remove = Object.assign(document.createElement('button'), {type: 'button', textContent: 'Remove', className: 'anchor-remove',
    'aria-label': `Remove anchor ${index}`});
  remove.addEventListener('click', () => {
    anchorValues = currentAnchors().filter((_, index) => index !== [...read('anchor-list').children].indexOf(row));
    setAnchors(anchorValues);
  });
  time.addEventListener('input', () => syncAnchors('Anchor changed. Render the sweep repair again.'));
  frequency.addEventListener('input', () => syncAnchors('Anchor changed. Render the sweep repair again.'));
  row.append(time, frequency, remove);
  return row;
}

function syncAnchors(text) {
  anchorValues = [...read('anchor-list').children].map(row => ({
    time: row.querySelector('.anchor-time').valueAsNumber,
    frequency: row.querySelector('.anchor-frequency').valueAsNumber,
  }));
  invalidate('line');
  message(text);
  draw();
}

function setAnchors(list) {
  anchorValues = list.map(anchor => ({...anchor}));
  read('anchor-list').replaceChildren(...anchorValues.map(anchorRow));
  invalidate('line');
  refresh(); draw();
}

read('anchor-add').addEventListener('click', () => setAnchors([...currentAnchors(), {time: 0, frequency: 0}]));

function pointOf(event) {
  const view = geometry();
  if (!source || !view) return null;
  const rect = event.currentTarget.getBoundingClientRect();
  return {
    time: Math.max(0, Math.min(view.duration, (event.clientX - rect.left) / rect.width * view.duration)),
    frequency: Math.max(0, Math.min(view.nyquist, (1 - (event.clientY - rect.top) / rect.height) * view.nyquist)),
  };
}

let drawingKeep = null;
let suppressClick = false;

read('keep-draw').addEventListener('click', () => {
  if (!source) return;
  drawingKeep = {start: null};
  suppressClick = false;
  read('keep-draw').setAttribute('aria-pressed', 'true');
  read('canvas').classList.add('drawing');
  message('Drag a box on the spectrum to protect that time and frequency band.');
});

read('canvas').addEventListener('pointerdown', event => {
  if (!drawingKeep) return;
  const point = pointOf(event);
  if (!point) return;
  drawingKeep.start = point;
  event.currentTarget.setPointerCapture(event.pointerId);
});
read('canvas').addEventListener('pointerup', event => {
  if (!drawingKeep?.start) return;
  const point = pointOf(event);
  const start = drawingKeep.start;
  drawingKeep = null;
  suppressClick = true;
  read('keep-draw').setAttribute('aria-pressed', 'false');
  read('canvas').classList.remove('drawing');
  if (!point) return;
  const low = Math.round(Math.min(start.frequency, point.frequency) * 1000) / 1000;
  const high = Math.round(Math.max(start.frequency, point.frequency) * 1000) / 1000;
  const from = Math.round(Math.min(start.time, point.time) * 1000) / 1000;
  const to = Math.round(Math.max(start.time, point.time) * 1000) / 1000;
  if (to - from < .001 || high - low < 1) { message('Drag a larger box to protect a band.'); return; }
  read('keep-on').checked = true;
  Object.assign(read('keep-start'), {value: from});
  Object.assign(read('keep-end'), {value: to});
  Object.assign(read('keep-low'), {value: low});
  Object.assign(read('keep-high'), {value: high});
  invalidate('line');
  message(`Keep box ${from}–${to} s, ${low}–${high} Hz. Render the sweep repair again.`);
  draw();
});

read('canvas').addEventListener('click', event => {
  if (suppressClick) { suppressClick = false; return; }
  if (drawingKeep) return;
  const view = geometry();
  if (!source || !view) return;
  const point = pointOf(event);
  if (event.shiftKey) {
    setAnchors(currentAnchors().slice(0, -1));
    return;
  }
  const list = currentAnchors();
  if (list.length > 1 && point.time < list.at(-1).time) {
    message('Place anchors in increasing time, or remove the last one first.');
    return;
  }
  setAnchors([...list, {time: Math.round(point.time * 1000) / 1000, frequency: Math.round(point.frequency * 10) / 10}]);
});

function invalidate(slot) {
  editor.begin(slot);
  if (currentAudio === slot || currentAudio === `${slot}Diff`) { clearAudio(); }
  refresh();
  renderMeasurements();
}

function renderMeasurements() {
  const rect = editor.get('rect'), line = editor.get('line');
  if (!source || (!rect && !line)) { read('measurements').replaceChildren(); return; }
  try {
    const checks = readChecks();
    const comparison = measureComparison(source.grid, source.pcm,
      {rect: rect?.repaired ?? null, line: line?.repaired ?? null}, checks, line?.plan.anchors ?? currentAnchors());
    read('measurements').replaceChildren(...comparison.map(check => {
      const card = document.createElement('div');
      card.className = 'readout-card';
      card.append(Object.assign(document.createElement('strong'), {textContent: check.label}));
      card.append(Object.assign(document.createElement('span'), {textContent: `${check.windows} windows · ${check.kind === 'line' ? 'moving projection' : 'fixed projection'}`}));
      if (!check.windows) card.append(Object.assign(document.createElement('span'), {className: 'fail', textContent: 'No analysis windows in this range, or the line does not reach it.'}));
      for (const name of ['rect', 'line']) {
        const report = check.versions[name];
        if (!report) {
          if ((name === 'rect' && !rect) || (name === 'line' && !line)) {
            card.append(Object.assign(document.createElement('span'), {className: 'stale', textContent: `${name}: not rendered yet`}));
          }
          continue;
        }
        const verdict = document.createElement('span');
        verdict.className = report.pass ? 'pass' : 'fail';
        const limit = check.kind === 'line' ? `${(report.threshold * 100).toFixed(0)}%` : `${(report.threshold * 100).toFixed(0)}%`;
        verdict.textContent = `${name}: ${(report.ratio * 100).toFixed(2)}% (${report.direction === 'atMost' ? '≤' : '≥'} ${limit}) ${report.pass ? '✓' : '✗'}`;
        card.append(verdict);
      }
      return card;
    }));
  } catch (error) { read('measurements').replaceChildren(Object.assign(document.createElement('span'), {textContent: error.message})); }
}

function readChecks() {
  const settings = checkSettings(read);
  const checks = measurementChecks(settings);
  validateChecks(checks, source.pcm.length / source.rate);
  return checks;
}

function renderRect() {
  const version = editor.begin('rect');
  try {
    const settings = rectangleSettings(read);
    const mask = makeMask(source.grid, settings);
    const repaired = synthesize(source.grid, mask);
    const removed = difference(source.pcm, repaired);
    const plan = makeRectanglePlan(source.grid, mask);
    if (!editor.publish(source.id, version, {repaired, removed, plan, settings}, 'rect')) return false;
    message(`Rectangle repair ready. ${source.pcm.length} samples at ${source.rate} Hz; ${plan.suppressedBinCount} bins suppressed across ${plan.rows.length} windows.`);
    return true;
  } catch (error) { message(error.message); return false; }
}

function renderLine() {
  const version = editor.begin('line');
  try {
    const settings = lineSettings(read);
    const plan = makeLinePlan(source.grid, {...settings, keep: keepSettings(read)});
    const repaired = synthesizeLine(source.grid, plan);
    const removed = difference(source.pcm, repaired);
    if (!editor.publish(source.id, version, {repaired, removed, plan, settings: {...settings, keep: keepSettings(read)}}, 'line')) return false;
    message(`Sweep repair ready: ${plan.rows.length} windows, ${plan.suppressedBinCount} suppressed bins, ${plan.yieldedBinCount} bins yielded to the kept tone across ${plan.collisions.length} windows.`);
    return true;
  } catch (error) { message(error.message); return false; }
}

function renderBoth() {
  if (!source) return false;
  const rect = renderRect();
  const line = renderLine();
  refresh(); draw();
  renderMeasurements();
  if (rect && line) message('Both versions are current. Audition each above.');
  return rect && line;
}

read('regions').addEventListener('submit', event => {
  event.preventDefault();
  if (!source) return;
  if (renderRect()) {
    if (currentAudio === 'rect' || currentAudio === 'rectDiff') audition('rect');
  }
  refresh(); draw(); renderMeasurements();
});

read('render-both').addEventListener('click', () => {
  if (!source) return;
  const rendered = renderBoth();
  if (rendered) audition('rect');
  refresh();
});
read('line').addEventListener('submit', event => {
  event.preventDefault();
  if (!source) return;
  if (renderLine() && (currentAudio === 'line' || currentAudio === 'lineDiff')) audition('line');
  refresh(); draw(); renderMeasurements();
});

for (const id of ['start', 'end', 'low', 'high', 'gain']) read(id).addEventListener('input', () => {
  invalidate('rect');
  message('Rectangle changed. Render it again before auditioning.');
  draw();
});
for (const id of ['half-width', 'line-gain', 'keep-start', 'keep-end', 'keep-low', 'keep-high', 'keep-on']) {
  read(id).addEventListener(id === 'keep-on' ? 'change' : 'input', () => {
    invalidate('line');
    message('Sweep settings changed. Render it again before auditioning.');
    draw();
  });
}
for (const id of ['check-a-start', 'check-a-end', 'check-tone', 'check-b-start', 'check-b-end']) {
  read(id).addEventListener('input', () => renderMeasurements());
}
read('checks').addEventListener('submit', event => { event.preventDefault(); renderMeasurements(); });

for (const [mode, id] of Object.entries(auditionIds)) read(id).addEventListener('click', () => audition(mode));

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url; anchor.download = name; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

read('download-rect').addEventListener('click', () => {
  const result = editor.get('rect');
  if (result) download(new Blob([writeWav(source.rate, result.repaired)], {type: 'audio/wav'}), 'reedcut-rectangle.wav');
});
read('download-line').addEventListener('click', () => {
  const result = editor.get('line');
  if (result) download(new Blob([writeWav(source.rate, result.repaired)], {type: 'audio/wav'}), 'reedcut-sweep.wav');
});
read('download-rect-diff').addEventListener('click', () => {
  const result = editor.get('rect');
  if (result) download(new Blob([writeWav(source.rate, result.removed)], {type: 'audio/wav'}), 'reedcut-rectangle-removed.wav');
});
read('download-line-diff').addEventListener('click', () => {
  const result = editor.get('line');
  if (result) download(new Blob([writeWav(source.rate, result.removed)], {type: 'audio/wav'}), 'reedcut-sweep-removed.wav');
});
read('download-record').addEventListener('click', () => {
  const rect = editor.get('rect'), line = editor.get('line');
  if (!source || !rect || !line) { message('Render both versions before saving the record.'); return; }
  try {
    const checks = readChecks();
    const comparison = measureComparison(source.grid, source.pcm, {rect: rect.repaired, line: line.repaired}, checks, line.plan.anchors);
    const record = createRecord({
      source, rectangle: rect.plan, line: line.plan, measurements: comparison,
      settings: {rectangle: rect.settings, line: line.settings, keep: line.settings.keep, checks: checkSettings(read)},
    });
    download(new Blob([JSON.stringify(record, null, 2)], {type: 'application/json'}), 'reedcut-record.json');
  } catch (error) { message(error.message); }
});

read('demo').addEventListener('click', () => open(async () => {
  const response = await fetch('data/teaching-whistle.wav');
  if (!response.ok) throw new Error('The teaching WAV could not open.');
  return response.arrayBuffer();
}, 'Teaching whistle', true));
read('file').addEventListener('change', event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (file) open(() => file.arrayBuffer(), file.name);
});

new ResizeObserver(draw).observe(read('canvas'));
refresh();
