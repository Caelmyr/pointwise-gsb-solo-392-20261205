import {readWav, writeWav} from './wav.mjs';
import {runPatrol} from './patrol.mjs';
import {buildReport} from './report.mjs';
import {scenarioA, scenarioB} from './scenarios.mjs';

const read = id => document.getElementById(id);
let source = null;
let report = null;
let mapImage = null;
let audioUrl = null;

const statusColors = {
  'verified-fine': '#7ee0a3',
  'verified-medium': '#efd07a',
  'unverified': '#e08a7e',
};

function message(text) { read('status').textContent = text; }

function parseIntervals(text) {
  const parts = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = trimmed.match(/^(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)(?:\s*[,，]\s*(.*))?$/);
    if (!match) throw new Error(`Interval "${trimmed}" must look like start-end seconds, optionally followed by a reason.`);
    parts.push({start: Number(match[1]), end: Number(match[2]), reason: (match[3] || '').trim()});
  }
  return parts;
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

function drawMap() {
  const canvas = read('canvas');
  const ratio = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  canvas.width = Math.round(w * ratio);
  canvas.height = Math.round(h * ratio);
  if (!source || !report || !w || !h) return;
  const brush = canvas.getContext('2d');
  brush.scale(ratio, ratio);
  brush.imageSmoothingEnabled = false;
  const duration = source.pcm.length / source.rate;
  const x = seconds => seconds / duration * w;
  const y = hz => h - hz / (source.rate / 2) * h;
  // The base layer is the actual coarse coverage grid, not a redrawn guess.
  if (mapImage) brush.drawImage(mapImage, 0, 0, w, h);
  // Ignored blanks first, then protected spans.
  for (const part of report.intervals.ignored) {
    brush.fillStyle = 'rgba(150,150,160,.16)';
    brush.fillRect(x(part.start), 0, x(part.end) - x(part.start), h);
  }
  for (const part of report.intervals.protected) {
    brush.fillStyle = 'rgba(126,224,163,.13)';
    brush.fillRect(x(part.start), 0, x(part.end) - x(part.start), h);
    brush.strokeStyle = 'rgba(126,224,163,.8)';
    brush.setLineDash([5, 4]);
    brush.strokeRect(x(part.start), 0, x(part.end) - x(part.start), h);
    brush.setLineDash([]);
  }
  // Markers: a box at the measured time/frequency range plus a peak dot.
  report.findings.forEach((finding, index) => {
    const color = statusColors[finding.status];
    const left = x(finding.time.startSeconds), right = x(finding.time.endSeconds);
    const top = y(finding.frequency.highHz), bottom = y(finding.frequency.lowHz);
    brush.strokeStyle = color;
    brush.lineWidth = finding.status === 'unverified' ? 1 : 1.6;
    if (finding.status === 'unverified') brush.setLineDash([4, 3]);
    brush.strokeRect(left, top, Math.max(2, right - left), Math.max(3, bottom - top));
    brush.setLineDash([]);
    brush.fillStyle = color;
    brush.beginPath();
    brush.arc(x((finding.time.startSeconds + finding.time.endSeconds) / 2), y(finding.frequency.peakHz), 3.2, 0, Math.PI * 2);
    brush.fill();
    brush.fillStyle = color;
    brush.font = '10px system-ui';
    brush.fillText(String(index + 1), left + 2, Math.max(10, top - 2));
  });
}

function renderFindingList() {
  const list = read('finding-list');
  list.replaceChildren();
  report.findings.forEach((finding, index) => {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = `finding-row ${finding.status}`;
    row.setAttribute('role', 'listitem');
    row.innerHTML = `<span class="finding-no">${index + 1}</span>
      <span class="finding-body">
        <strong>${finding.kind}</strong> · ${finding.time.startSeconds.toFixed(2)}–${finding.time.endSeconds.toFixed(2)} s ·
        peak ${finding.frequency.peakHz.toFixed(1)} Hz
        <small>${finding.status.replace('verified-', 'verified ')} · ${finding.resolution.level} ${finding.resolution.windowSamples}/${finding.resolution.hopSamples} · ${finding.resolution.binHz.toFixed(1)} Hz/bin</small>
      </span>`;
    row.addEventListener('click', () => showEvidence(index));
    list.appendChild(row);
  });
}

function renderBudget() {
  const b = report.budget;
  read('budget-panel').innerHTML = `
    <div class="budget-line"><span>Windows used</span><strong>${b.windowsUsed} / ${b.windowLimit}</strong></div>
    <div class="budget-bar"><div style="width:${Math.min(100, b.windowsUsed / b.windowLimit * 100)}%"></div></div>
    <div class="budget-line small"><span>Remaining</span><span>${b.windowsRemaining}</span></div>
    <ul class="ledger">${b.ledger.map(entry =>
      `<li><span>${entry.stage}</span><em>${entry.level} · ${entry.windows}</em></li>`).join('')}</ul>`;
}

function showEvidence(index) {
  const finding = report.findings[index];
  const panel = read('evidence-panel');
  panel.hidden = false;
  read('evidence-meta').textContent =
    `${finding.status} · ${finding.kind} · ${finding.resolution.level} window ${finding.evidence.windowSamples} samples, hop ${finding.evidence.hopSamples}`;
  // Spectrum around the measured peak from the real evidence frame.
  const frame = finding.evidence;
  const canvas = read('evidence-canvas');
  canvas.width = 320; canvas.height = 150;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#110e0c';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const bins = frame.localBins;
  const values = bins.map(bin => bin.magnitudeDb);
  const lo = Math.min(...values) - 3, hi = Math.max(...values) + 3;
  ctx.strokeStyle = statusColors[finding.status];
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  bins.forEach((bin, i) => {
    const px = i / (bins.length - 1) * canvas.width;
    const py = canvas.height - (bin.magnitudeDb - lo) / (hi - lo) * (canvas.height - 18) - 8;
    if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
  });
  ctx.stroke();
  ctx.fillStyle = '#c0ae9e';
  ctx.font = '10px system-ui';
  ctx.fillText(`${bins[0].hz.toFixed(0)} Hz`, 4, 12);
  ctx.fillText(`${bins.at(-1).hz.toFixed(0)} Hz`, canvas.width - 52, 12);
  // Original samples, never altered.
  const start = Math.max(0, finding.time.startSample);
  const end = Math.min(source.pcm.length, finding.time.endSample);
  const excerpt = source.pcm.slice(start, end);
  if (audioUrl) URL.revokeObjectURL(audioUrl);
  audioUrl = URL.createObjectURL(new Blob([writeWav(source.rate, excerpt)], {type: 'audio/wav'}));
  read('audio').src = audioUrl;
  read('evidence-details').innerHTML = `
    <dl>
      <dt>Time range</dt><dd>${finding.time.startSeconds.toFixed(4)}–${finding.time.endSeconds.toFixed(4)} s</dd>
      <dt>Original samples</dt><dd>${finding.time.startSample}–${finding.time.endSample} (${finding.time.endSample - finding.time.startSample} samples)</dd>
      <dt>Frequency range</dt><dd>${finding.frequency.lowHz.toFixed(1)}–${finding.frequency.highHz.toFixed(1)} Hz</dd>
      <dt>Peak</dt><dd>${finding.frequency.peakHz.toFixed(2)} Hz, ${finding.frequency.peakDb.toFixed(1)} dB</dd>
      <dt>Resolution used</dt><dd>${finding.resolution.level}: ${finding.resolution.windowSamples}-sample Hann, hop ${finding.resolution.hopSamples}, ${finding.resolution.binHz.toFixed(2)} Hz/bin, window ${finding.resolution.windowMs.toFixed(1)} ms</dd>
      <dt>Evidence frame center</dt><dd>sample ${finding.evidence.frameCenterSample} (${finding.evidence.frameCenterSeconds.toFixed(4)} s), starts at sample ${finding.evidence.frameStartSample}</dd>
      <dt>Status</dt><dd class="${finding.status}">${finding.status} — ${finding.statusReason}</dd>
    </dl>`;
  panel.scrollIntoView({behavior: 'smooth', block: 'nearest'});
}

function ticks() {
  const duration = source.pcm.length / source.rate;
  read('frequency-ticks').replaceChildren(...[1, .75, .5, .25, 0]
    .map(frac => Object.assign(document.createElement('span'), {textContent: `${Math.round(frac * source.rate / 2)} Hz`})));
  read('time-ticks').replaceChildren(...[0, .25, .5, .75, 1]
    .map(frac => Object.assign(document.createElement('span'), {textContent: `${(frac * duration).toFixed(0)} s`})));
}

async function load(loader, label) {
  try {
    const decoded = readWav(await loader());
    if (decoded.rate !== 8000) throw new Error('The patrol workbench expects an 8 kHz mono recording.');
    source = decoded;
    read('source').textContent = `${label} · ${source.rate} Hz · ${source.pcm.length} samples`;
    ticks();
    message('Source loaded. Set the budget and intervals, then run the patrol.');
  } catch (error) {
    message(error.message);
  }
}

read('demo-a').addEventListener('click', () => {
  const scenario = scenarioA();
  read('must-cover').value = scenario.mustCover.map(p => `${p.start}-${p.end}, ${p.reason}`).join('\n');
  read('ignored').value = scenario.ignore.map(p => `${p.start}-${p.end}, ${p.reason}`).join('\n');
  load(async () => {
    const response = await fetch('data/scenario-a-long-patrol.wav');
    if (!response.ok) throw new Error('The long patrol fixture could not open.');
    return response.arrayBuffer();
  }, 'Long patrol fixture');
});
read('demo-b').addEventListener('click', () => {
  const scenario = scenarioB();
  read('must-cover').value = scenario.mustCover.map(p => `${p.start}-${p.end}, ${p.reason}`).join('\n');
  read('ignored').value = scenario.ignore.map(p => `${p.start}-${p.end}, ${p.reason}`).join('\n');
  load(async () => {
    const response = await fetch('data/scenario-b-close-tones.wav');
    if (!response.ok) throw new Error('The close-tone fixture could not open.');
    return response.arrayBuffer();
  }, 'Close-tone fixture');
});
read('file').addEventListener('change', event => {
  const file = event.target.files[0];
  if (file) load(() => file.arrayBuffer(), file.name);
});

read('controls').addEventListener('submit', event => {
  event.preventDefault();
  if (!source) { message('Open a recording first.'); return; }
  try {
    const options = {
      budget: read('budget').valueAsNumber,
      mode: read('mode').value,
      mustCover: parseIntervals(read('must-cover').value),
      ignore: parseIntervals(read('ignored').value),
      name: read('source').textContent,
    };
    const result = runPatrol(source, options);
    mapImage = raster(result.coarseGrid);
    report = buildReport(source, result, options);
    read('download-report').disabled = false;
    renderBudget();
    renderFindingList();
    drawMap();
    message(`Patrol complete: ${report.summary.verifiedFine} fine, ${report.summary.verifiedMedium} medium, ${report.summary.unverified} unverified. Used ${report.budget.windowsUsed} of ${report.budget.windowLimit} windows.`);
  } catch (error) {
    message(error.message);
  }
});

read('download-report').addEventListener('click', () => {
  if (!report) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], {type: 'application/json'}));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'reedcut-patrol-conclusion.json';
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
});

new ResizeObserver(drawMap).observe(read('canvas'));
