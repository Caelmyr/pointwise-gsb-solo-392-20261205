import {readWav, writeWav} from './wav.mjs';
import {analyze} from './analysis.mjs';
import {makeMask} from './mask.mjs';
import {createMaster} from './master.mjs';

const read = id => document.getElementById(id);
const master = createMaster('coverage');
let source = null;
let viewport = null;
let audioUrl = null;
let currentAudio = null;
let lastCompose = null;

const PRESETS = {
  adjacent: [
    {author: 'Avery', label: 'A lower whistle', start: .416, end: .900, low: 820, high: 1080, gain: 8},
    {author: 'Blake', label: 'B upper whistle', start: .900, end: 1.520, low: 1080, high: 1500, gain: 8},
  ],
  independent: [
    {author: 'Avery', label: 'A independent low tone', start: .10, end: .35, low: 150, high: 350, gain: 25},
  ],
  conflict: [
    {author: 'Blake', label: 'B overlapping redo', start: .416, end: .900, low: 900, high: 1200, gain: 50},
  ],
};
const COLORS = ['#efaf60', '#8fc7e8', '#b6e089', '#e89bb0', '#c3a6e8', '#e8d28f'];

function message(text) { read('status').textContent = text; }

function clearAudio() {
  const element = read('audio');
  element.pause(); element.removeAttribute('src'); element.load();
  if (audioUrl) URL.revokeObjectURL(audioUrl);
  audioUrl = null; currentAudio = null;
}

function audition(mode) {
  if (!source || !lastCompose || !lastCompose.rendered) return;
  const pcm = mode === 'original' ? source.pcm : lastCompose[mode === 'repaired' ? 'rendered' : 'difference'];
  if (!pcm) return;
  clearAudio();
  const element = read('audio');
  audioUrl = URL.createObjectURL(new Blob([writeWav(source.rate, pcm)], {type: 'audio/wav'}));
  element.src = audioUrl;
  currentAudio = mode;
  refreshButtons();
}

function refreshButtons() {
  const ready = Boolean(source && lastCompose && lastCompose.rendered);
  read('original').disabled = !source;
  for (const id of ['repaired', 'difference', 'download']) read(id).disabled = !ready;
  for (const id of ['original', 'repaired', 'difference']) {
    read(id).setAttribute('aria-pressed', String(id === currentAudio));
  }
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

function colorFor(index) {
  return COLORS[index % COLORS.length];
}

function draw() {
  const canvas = read('canvas');
  const ratio = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  canvas.width = Math.round(w * ratio);
  canvas.height = Math.round(h * ratio);
  if (!source || !viewport || !w || !h) return;
  const brush = canvas.getContext('2d');
  brush.scale(ratio, ratio);
  brush.imageSmoothingEnabled = false;
  brush.drawImage(viewport, 0, 0, w, h);
  const duration = source.pcm.length / source.rate;
  master.statuses().forEach((status, index) => {
    const p = status.params;
    if (!p) return;
    const x = p.start / duration * w;
    const top = h - p.high / (source.rate / 2) * h;
    const width = (p.end - p.start) / duration * w;
    const height = (p.high - p.low) / (source.rate / 2) * h;
    const color = colorFor(index);
    brush.globalAlpha = status.active ? .9 : .25;
    brush.strokeStyle = color;
    brush.lineWidth = 1.4;
    brush.setLineDash(status.active ? [] : [4, 3]);
    brush.strokeRect(x, top, width, height);
    brush.setLineDash([]);
    brush.globalAlpha = 1;
    brush.fillStyle = color;
    brush.font = '10px system-ui';
    brush.fillText(status.id, x + 3, top + 11);
  });
}

function marks(id, labels) {
  read(id).replaceChildren(...labels.map(text => Object.assign(document.createElement('span'), {textContent: text})));
}

async function open(load, label) {
  clearAudio();
  read('source').textContent = 'Opening source…';
  try {
    const decoded = readWav(await load());
    source = {...decoded, grid: analyze(decoded)};
    viewport = raster(source.grid);
    master.setGrid(source.grid);
    read('source').textContent = `${label} · ${source.rate} Hz · ${source.pcm.length} samples`;
    marks('frequency-ticks', [1, .75, .5, .25, 0].map(frac => `${Math.round(frac * source.rate / 2)} Hz`));
    const duration = source.pcm.length / source.rate;
    marks('time-ticks', [0, .25, .5, .75, 1].map(frac => `${(frac * duration).toFixed(2)} s`));
    lastCompose = null;
    message('Source ready. Submit signed revisions or use the presets.');
    renderAll();
  } catch (error) {
    read('source').textContent = 'No audio loaded';
    message(error.message);
  }
}

function submitRevision(values) {
  if (!source) throw new Error('Open a source first.');
  const gain = values.gain / 100;
  const mask = makeMask(source.grid, {...values, gain});
  return master.addRevision({
    author: values.author.trim(),
    label: values.label?.trim() || `${values.author} revision`,
    gain,
    params: {...values},
    mask,
  });
}

function renderVerdict(result) {
  const box = read('verdict');
  box.className = 'verdict';
  if (!result) {
    box.textContent = '';
    return;
  }
  if (result.blocked.length) {
    box.classList.add('blocked');
    const lines = result.blocked.map(pair =>
      `Conflict ${pair.left} × ${pair.right} (${pair.authors.join(' / ')}): ${pair.sharedCells} shared cells. Protection policy blocks the master — request a rework or choose one side.`);
    box.replaceChildren(...lines.map(text => Object.assign(document.createElement('p'), {textContent: text})));
    return;
  }
  box.classList.add('ok');
  const edgeCount = result.edges.length;
  const text = `Master rendered under the ${result.policy} policy. ${result.revisions.filter(r => r.active).length} active revision(s), ${edgeCount} adjacent-edge window overlap zone(s), no unresolved conflict.`;
  box.replaceChildren(Object.assign(document.createElement('p'), {textContent: text}));
}

function renderProtected(result) {
  const box = read('protected-audit');
  if (!result || !result.protected) {
    box.textContent = 'No master rendered yet.';
    return;
  }
  const p = result.protected;
  box.textContent = `${p.protectedFrames.length} protected STFT frames, ${p.protectedSampleCount} samples outside every modified window. Max deviation from original tape: ${p.maxDeviation.toExponential(2)} (${p.mismatches} mismatches above ${p.tolerance}).`;
}

function renderEdges(result) {
  const box = read('edge-audit');
  if (!result || !result.edges.length) {
    box.textContent = 'No adjacent-edge overlap among active revisions.';
    return;
  }
  box.replaceChildren(...result.edges.map(edge => {
    const row = document.createElement('div');
    row.className = 'edge-row';
    row.textContent = `${edge.authors.join(' / ')} · overlap ${edge.overlapSeconds.start.toFixed(4)}–${edge.overlapSeconds.end.toFixed(4)} s ` +
      `(samples ${edge.overlap.start}–${edge.overlap.end}) · solo max Δ ${edge.maxSoloLeftDelta.toExponential(2)} / ${edge.maxSoloRightDelta.toExponential(2)}, combined max Δ ${edge.maxCombinedDelta.toExponential(2)}`;
    return row;
  }));
}

function renderRevisions() {
  const box = read('revision-list');
  const statuses = master.statuses();
  if (!statuses.length) {
    box.replaceChildren(Object.assign(document.createElement('p'), {textContent: 'No revisions submitted yet.', className: 'muted'}));
    return;
  }
  box.replaceChildren(...statuses.map((status, index) => {
    const card = document.createElement('div');
    card.className = 'revision-card' + (status.active ? '' : ' withdrawn');
    const color = colorFor(index);
    const title = document.createElement('div');
    title.className = 'revision-title';
    title.innerHTML = `<span class="dot" style="background:${color}"></span><strong>${status.id}</strong> · ${status.author} · ${status.label}`;
    const detail = document.createElement('div');
    detail.className = 'revision-detail';
    detail.textContent = `${status.params.start}–${status.params.end} s, ${status.params.low}–${status.params.high} Hz, level ${Math.round(status.gain * 100)}% · ` +
      `${status.cellCount} cells, real window span ${status.spanSeconds.start.toFixed(4)}–${status.spanSeconds.end.toFixed(4)} s · ` +
      `${status.active ? 'signed & active' : 'withdrawn'}`;
    const actions = document.createElement('div');
    actions.className = 'revision-actions';
    const solo = document.createElement('button');
    solo.type = 'button';
    solo.textContent = 'Audition solo';
    solo.disabled = !source || !status.active;
    solo.addEventListener('click', () => auditionSolo(status.id));
    const withdraw = document.createElement('button');
    withdraw.type = 'button';
    withdraw.textContent = status.active ? `Withdraw ${status.author}'s edits` : `Reinstate (${status.author} only)`;
    withdraw.addEventListener('click', () => toggleWithdraw(status));
    actions.append(solo, withdraw);
    card.append(title, detail, actions);
    return card;
  }));
}

function auditionSolo(revisionId) {
  const result = master.solo(revisionId);
  if (!result.rendered) return;
  clearAudio();
  const element = read('audio');
  audioUrl = URL.createObjectURL(new Blob([writeWav(source.rate, result.rendered)], {type: 'audio/wav'}));
  element.src = audioUrl;
  currentAudio = null;
  refreshButtons();
  message(`Solo audition of ${revisionId}, rebuilt from the original grid.`);
}

function toggleWithdraw(status) {
  const operator = read('operator-name').value.trim();
  if (status.active) {
    if (operator !== status.author) {
      message(`Only ${status.author} can withdraw ${status.id}. Set the current operator to "${status.author}" first.`);
      return;
    }
    const preview = master.previewWithdraw(status.author);
    const kept = preview.keptSignatures.map(signature => signature.id).join(', ') || 'none';
    master.withdraw(status.author);
    message(`${status.author} withdrew ${preview.withdrawn.join(', ')}. Other signed revisions kept: ${kept}.`);
  } else {
    try {
      if (operator !== status.author) {
        message(`Only ${status.author} can reinstate ${status.id}. Set the current operator to "${status.author}" first.`);
        return;
      }
      master.reinstate(status.id, status.author);
      message(`${status.author} reinstated ${status.id}.`);
    } catch (error) {
      message(error.message);
    }
  }
  renderAll();
}

function renderPairs() {
  const box = read('pair-list');
  const pairs = master.pairs();
  if (!pairs.length) {
    box.replaceChildren();
    return;
  }
  const heading = document.createElement('h3');
  heading.textContent = 'Pairwise footprint verdicts';
  const rows = pairs.map(pair => {
    const row = document.createElement('div');
    row.className = `pair-row ${pair.kind}`;
    const label = {
      independent: 'independent — safe, no shared samples',
      edge: 'adjacent edge — no shared cells, windows overlap',
      conflict: 'conflict — shared time-frequency cells',
    }[pair.kind];
    const text = document.createElement('span');
    text.textContent = `${pair.left} × ${pair.right} (${pair.authors.join(' / ')}): ${label}` +
      (pair.overlap ? ` · samples ${pair.overlap.start}–${pair.overlap.end}` : '') +
      (pair.sharedCells ? ` · ${pair.sharedCells} shared cells` : '') +
      (pair.resolution ? ` · verdict: ${pair.resolution}` : '');
    row.append(text);
    if (pair.kind === 'conflict') {
      const controls = document.createElement('div');
      controls.className = 'pair-controls';
      for (const decision of ['rework', 'compose', 'keep-left', 'keep-right']) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = decision;
        button.disabled = pair.resolution === decision;
        button.addEventListener('click', () => {
          master.resolvePair(pair.left, pair.right, decision);
          message(`Manual verdict for ${pair.left} × ${pair.right}: ${decision}.`);
          renderAll();
        });
        controls.append(button);
      }
      row.append(controls);
    }
    return row;
  });
  box.replaceChildren(heading, ...rows);
}

function renderAll() {
  lastCompose = source ? master.compose() : null;
  renderVerdict(lastCompose);
  renderProtected(lastCompose);
  renderEdges(lastCompose);
  renderRevisions();
  renderPairs();
  refreshButtons();
  draw();
}

read('demo').addEventListener('click', () => open(async () => {
  const response = await fetch('data/teaching-whistle.wav');
  if (!response.ok) throw new Error('The teaching WAV could not open.');
  return response.arrayBuffer();
}, 'Teaching whistle'));

read('file').addEventListener('change', event => {
  const file = event.target.files[0];
  if (file) open(() => file.arrayBuffer(), file.name);
});

read('revision-form').addEventListener('submit', event => {
  event.preventDefault();
  if (!source) {
    message('Open a source before submitting a revision.');
    return;
  }
  const values = {
    author: read('author').value,
    label: read('label').value,
    start: read('start').valueAsNumber,
    end: read('end').valueAsNumber,
    low: read('low').valueAsNumber,
    high: read('high').valueAsNumber,
    gain: read('gain').valueAsNumber,
  };
  try {
    const revision = submitRevision(values);
    read('operator-name').value = revision.author;
    message(`${revision.author} signed ${revision.id} (${revision.label}). Master re-rendered from the original grid.`);
    renderAll();
  } catch (error) {
    message(error.message);
  }
});

for (const radio of document.querySelectorAll('input[name="policy"]')) {
  radio.addEventListener('change', () => {
    master.setPolicy(radio.value);
    message(`Policy switched to ${radio.value}; manual pair verdicts were reset.`);
    renderAll();
  });
}

function fillPreset(key) {
  if (!source) {
    message('Load a source before applying a preset.');
    return;
  }
  for (const spec of PRESETS[key]) {
    try {
      submitRevision(spec);
    } catch (error) {
      message(error.message);
      return;
    }
  }
  message(`Preset applied: ${key}. Review the footprint verdicts and protected-frame audit.`);
  renderAll();
}

read('preset-adjacent').addEventListener('click', () => fillPreset('adjacent'));
read('preset-independent').addEventListener('click', () => fillPreset('independent'));
read('preset-conflict').addEventListener('click', () => fillPreset('conflict'));

read('original').addEventListener('click', () => audition('original'));
read('repaired').addEventListener('click', () => audition('repaired'));
read('difference').addEventListener('click', () => audition('difference'));
read('download').addEventListener('click', () => {
  if (!lastCompose || !lastCompose.rendered) return;
  const url = URL.createObjectURL(new Blob([writeWav(source.rate, lastCompose.rendered)], {type: 'audio/wav'}));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'reedcut-master.wav';
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
});

new ResizeObserver(draw).observe(read('canvas'));
document.querySelector('input[name="policy"][value="coverage"]').checked = true;
renderAll();
