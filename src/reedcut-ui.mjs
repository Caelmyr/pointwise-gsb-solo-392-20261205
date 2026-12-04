// ReedCut clipping-restoration panel. Talks only to the environment-free
// core in ./reedcut.mjs and the exact integer WAV helpers in ./wav.mjs.
import { readWavCodes, writeWavCodes, writeWav } from './wav.mjs';
import { createReedCutSession, teachingParams, planRepair } from './reedcut.mjs';

const $ = id => document.getElementById(id);
const session = createReedCutSession();

const numFields = [
  ['rc-win-start', 'window.start'], ['rc-win-end', 'window.end'],
  ['rc-pos', 'positive'], ['rc-neg', 'negative'],
  ['rc-prot-start', 'protection.start'], ['rc-prot-end', 'protection.end'],
  ['rc-ref-start', 'reference.start'], ['rc-ref-length', 'reference.length'],
  ['rc-ref-period', 'reference.period'], ['rc-ref-phase', 'reference.phase'],
];

let rcAudioUrl = null;
let rcCurrentMode = null;

function status(message, tone = 'info') {
  const node = $('rc-status');
  node.textContent = message;
  node.className = tone === 'error' ? 'rc-status rc-error' : tone === 'ok' ? 'rc-status rc-ok' : 'rc-status';
}

function setPath(target, path, value) {
  const parts = path.split('.');
  let node = target;
  for (let i = 0; i < parts.length - 1; i++) node = node[parts[i]];
  node[parts[parts.length - 1]] = value;
}
function getPath(target, path) {
  return path.split('.').reduce((node, key) => node?.[key], target);
}

function readFormParams() {
  const params = teachingParams();
  for (const [id, path] of numFields) {
    const input = $(id);
    const value = input.valueAsNumber;
    if (!Number.isInteger(value)) throw new Error(`${input.labels?.[0]?.textContent?.trim() ?? id} must be a whole frame/code.`);
    setPath(params, path, value);
  }
  const freqs = $('rc-freqs').value.split(/[,;\s]+/).map(token => token.trim()).filter(Boolean).map(Number);
  if (freqs.some(f => !Number.isFinite(f) || f <= 0)) throw new Error('Component frequencies must be positive numbers in hertz.');
  params.fit.frequencies = freqs;
  return params;
}

function writeFormParams(params) {
  for (const [id, path] of numFields) $(id).value = getPath(params, path);
  $('rc-freqs').value = (params.fit?.frequencies ?? []).join(', ');
}

function syncSessionFromForm({ announce = false } = {}) {
  const params = readFormParams();
  session.setParams(params);
  if (announce) renderCards();
  return params;
}

function clearRcAudio() {
  const element = $('rc-audio');
  element.pause();
  element.removeAttribute('src');
  element.load();
  if (rcAudioUrl) URL.revokeObjectURL(rcAudioUrl);
  rcAudioUrl = null;
  rcCurrentMode = null;
}

function playBuffer(buffer, mode) {
  clearRcAudio();
  const element = $('rc-audio');
  rcAudioUrl = URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }));
  element.src = rcAudioUrl;
  rcCurrentMode = mode;
  element.play().catch(() => { /* autoplay may wait for a gesture; user can press play */ });
}

function audition(mode) {
  const source = session.getSource();
  if (!source) { status('Load a ReedCut source first.', 'error'); return; }
  try {
    if (mode === 'original') {
      playBuffer(writeWavCodes(source.rate, source.codes), mode);
      return;
    }
    if (mode === 'ref' || mode === 'fit') {
      const kind = mode === 'ref' ? 'reference' : 'fit';
      const draft = session.getDraft(kind);
      if (!draft?.codes) { status(`Build draft ${kind === 'reference' ? '1' : '2'} first.`, 'error'); return; }
      playBuffer(writeWavCodes(source.rate, draft.codes), mode);
      return;
    }
    const kind = mode === 'diff-ref' ? 'reference' : 'fit';
    const draft = session.getDraft(kind);
    if (!draft?.codes) { status('Build the corresponding draft before auditioning its difference.', 'error'); return; }
    const residual = new Float64Array(source.codes.length);
    for (let i = 0; i < source.codes.length; i++) residual[i] = (source.codes[i] - draft.codes[i]) / 32768;
    playBuffer(writeWav(source.rate, residual), mode);
  } catch (error) {
    status(error.message, 'error');
  }
}

// ---------------------------------------------------------------------------
// Report rendering
// ---------------------------------------------------------------------------

function esc(value) {
  return String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function stat(label, value, title = '') {
  return `<div class="rc-stat"${title ? ` title="${esc(title)}"` : ''}><b>${esc(value)}</b><span>${esc(label)}</span></div>`;
}

function segmentList(segments, limit = 400) {
  const shown = segments.slice(0, limit);
  const items = shown.map(s => `<li><code>[${s.start}, ${s.end})</code> · ${s.length} frame${s.length === 1 ? '' : 's'}</li>`).join('');
  const more = segments.length > limit ? `<li>… ${segments.length - limit} more ranges</li>` : '';
  return `<details class="rc-segments-detail"><summary>Changed frame segments — ${segments.length} range${segments.length === 1 ? '' : 's'}</summary>
    <ol class="rc-segments">${items}${more}</ol></details>`;
}

function errorList(errors) {
  if (!errors.length) return '';
  const items = errors.map(error => {
    let detail = '';
    if (error.code === 'REFERENCE_PHASE_UNCOVERED' && error.details) {
      const d = error.details;
      detail = `<div class="rc-detail">Missing phases: <code>${d.missingPhases.join(', ')}</code><br>` +
        `${d.missingFrameCount} uncovered frames.` +
        `<details><summary>All uncovered frame indices</summary><code class="rc-frame-list">${d.missingFrames.join(', ')}</code></details></div>`;
    } else if (error.details && Array.isArray(error.details) && error.details.length) {
      detail = `<details><summary>${error.details.length} record(s)</summary><code class="rc-frame-list">${esc(JSON.stringify(error.details.slice(0, 50)))}</code></details>`;
    } else if (error.details && typeof error.details === 'object') {
      detail = `<details><summary>Details</summary><code class="rc-frame-list">${esc(JSON.stringify(error.details))}</code></details>`;
    }
    return `<li><strong>${esc(error.code)}</strong> — ${esc(error.message)}${detail}</li>`;
  }).join('');
  return `<ul class="rc-reasons rc-errors">${items}</ul>`;
}

function warningList(warnings) {
  if (!warnings.length) return '';
  return `<ul class="rc-reasons rc-warnings">${warnings.map(w => `<li><strong>${esc(w.code)}</strong> — ${esc(w.message)}</li>`).join('')}</ul>`;
}

function fitTable(fit) {
  if (!fit) return '';
  const rows = fit.coefficients.map(c => `<tr>
      <td>${esc(c.frequency)} Hz</td>
      <td>${c.cosine == null ? '—' : c.cosine.toFixed(1)}</td>
      <td>${c.sine == null ? '—' : c.sine.toFixed(1)}</td>
      <td>${c.amplitude == null ? '—' : c.amplitude.toFixed(1)}</td>
      <td>${c.phaseDegrees == null ? '—' : c.phaseDegrees.toFixed(1)}°</td>
    </tr>`).join('');
  return `<div class="rc-fit">
    <div class="rc-stats">
      ${stat('fit samples used', fit.trainCount)}
      ${stat('matrix rank', `${fit.rank}/${fit.coefficientCount}`)}
      ${stat('residual RMS', fit.residualRms == null ? '—' : fit.residualRms.toFixed(2))}
      ${stat('max |residual|', fit.maxAbsResidual == null ? '—' : fit.maxAbsResidual.toFixed(1))}
    </div>
    <table class="rc-coefs"><thead><tr><th>Component</th><th>cos coeff</th><th>sin coeff</th><th>amplitude</th><th>phase</th></tr></thead>
    <tbody>${rows}</tbody></table></div>`;
}

function renderCard(kind) {
  const draft = session.getDraft(kind);
  const suffix = kind === 'reference' ? 'ref' : 'fit';
  const badge = $(`rc-badge-${suffix}`);
  const body = $(`rc-body-${suffix}`);
  const download = $(`rc-download-${suffix}`);
  const play = $(`rc-play-${suffix}`);

  if (!draft) {
    badge.className = 'rc-badge idle';
    badge.textContent = 'not built';
    body.innerHTML = '<p class="rc-hint">Set the window, flat codes, protection and this draft’s fields, then build.</p>';
    download.disabled = true;
    if (play) play.disabled = true;
    return;
  }
  const current = session.isCurrent(draft);
  const r = draft.report;
  if (draft.ok && current) { badge.className = 'rc-badge ready'; badge.textContent = 'ready to download'; }
  else if (!draft.ok) { badge.className = 'rc-badge blocked'; badge.textContent = 'blocked — see reasons'; }
  else { badge.className = 'rc-badge stale'; badge.textContent = 'stale — regenerate'; }

  const peak = r.restoredPeak ? `${r.restoredPeak.value} @ ${r.restoredPeak.frame}` : '—';
  const valley = r.restoredValley ? `${r.restoredValley.value} @ ${r.restoredValley.frame}` : '—';
  body.innerHTML = `
    <div class="rc-stats">
      ${stat('frames changed', r.changedCount, 'Frames where the draft output differs from the source')}
      ${stat('changed segments', r.changedSegments.length)}
      ${stat('protection candidates skipped', r.protectedCandidateCount, 'Defect candidates inside the protection range copied from the source')}
      ${stat('protected flat samples kept', r.protectedFlatCount, 'All threshold-code samples inside protection left exactly as recorded')}
      ${stat('restored peak', peak)}
      ${stat('restored valley', valley)}
    </div>
    ${kind === 'fit' ? fitTable(r.fit) : `<div class="rc-refmeta">Phase grid: period <code>${r.resolution?.period ?? '?'}</code>, offset <code>${r.resolution?.phaseOffset ?? '?'}</code>, covered phases <code>${r.resolution?.coveredPhases ?? '?'}</code> / reference length <code>${r.resolution?.referenceLength ?? '?'}</code>.</div>`}
    ${segmentList(r.changedSegments)}
    ${errorList(r.errors)}
    ${warningList(r.warnings)}
    ${!current && draft.ok ? '<p class="rc-stale-note">Parameters or source changed after this draft was built. The frozen report is shown for inspection; download is locked until you rebuild.</p>' : ''}
  `;
  download.disabled = !(draft.ok && current);
  if (play) play.disabled = !draft.codes;
}

function renderCards() {
  renderCard('reference');
  renderCard('fit');
}

function renderSourceInfo() {
  const source = session.getSource();
  if (!source) return;
  const binding = session.currentBinding().source;
  $('rc-source').textContent = `${source.name} · ${source.rate} Hz · ${source.codes.length} samples · fingerprint ${binding.fingerprint.slice(0, 12)}`;
}

function runDetection() {
  const summary = $('rc-detect-summary');
  const source = session.getSource();
  if (!source) { summary.textContent = 'Load a source first.'; return; }
  try {
    const params = readFormParams();
    const plan = planRepair(source.codes, params);
    const posRuns = plan.runs.filter(r => r.direction === 1);
    const negRuns = plan.runs.filter(r => r.direction === -1);
    const posLong = posRuns.filter(r => r.clipped).length;
    const negLong = negRuns.filter(r => r.clipped).length;
    summary.innerHTML = `Window [${params.window.start}, ${params.window.end}) · codes +${params.positive} / ${params.negative}.<br>` +
      `Runs: +code ${posRuns.length} (${posLong} with ≥2 samples), −code ${negRuns.length} (${negLong} with ≥2).<br>` +
      `Candidate flat frames: <b>${plan.candidateList.length}</b> · protection absorbs <b>${plan.protectedCandidates.length}</b> · ` +
      `restorable defects: <b>${plan.defects.length}</b> · threshold samples inside protection: <b>${plan.protectedFlatSamples.length}</b>.`;
  } catch (error) {
    summary.textContent = error.message;
  }
}

// ---------------------------------------------------------------------------
// Source and project loading
// ---------------------------------------------------------------------------

async function loadBuffer(buffer, name) {
  const decoded = readWavCodes(buffer);
  session.loadSource({ name, rate: decoded.rate, codes: decoded.codes, wavBytes: new Uint8Array(buffer) });
  // A param-only project may be waiting for exactly this source.
  const pending = session.consumePendingProject();
  if (pending && pending.applied) {
    writeFormParams(session.getParams());
    status('Saved project parameters reapplied to the matching source.', 'ok');
  } else {
    writeFormParams(session.getParams());
    status(`${name} ready — ${decoded.rate} Hz, ${decoded.codes.length} codes. Build either draft.`, 'ok');
  }
  clearRcAudio();
  renderSourceInfo();
  runDetection();
  renderCards();
  audition('original');
}

async function loadDemo() {
  status('Loading ReedCut teaching recording…');
  try {
    const response = await fetch('data/reedcut-8k-1s.wav');
    if (!response.ok) throw new Error('The ReedCut teaching WAV could not be loaded. Run node scripts/make-reedcut-fixture.mjs.');
    await loadBuffer(await response.arrayBuffer(), 'reedcut-8k-1s.wav');
  } catch (error) {
    status(error.message, 'error');
  }
}

function downloadJson(project) {
  const blob = new Blob([JSON.stringify(project, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'reedcut-project.json';
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

$('rc-demo').addEventListener('click', loadDemo);
$('rc-file').addEventListener('change', event => {
  const file = event.target.files?.[0];
  if (file) file.arrayBuffer().then(buffer => loadBuffer(buffer, file.name)).catch(error => status(error.message, 'error'));
  event.target.value = '';
});

for (const [id] of numFields) {
  $(id).addEventListener('input', () => {
    try { syncSessionFromForm(); } catch { /* transient typing state */ }
    renderCards();
    runDetection();
  });
}
$('rc-freqs').addEventListener('input', () => {
  try { syncSessionFromForm(); } catch { /* transient typing state */ }
  renderCards();
});

$('rc-detect').addEventListener('click', () => {
  try { syncSessionFromForm(); runDetection(); status('Flat-run scan complete.'); }
  catch (error) { status(error.message, 'error'); }
});

function build(kind) {
  try {
    syncSessionFromForm();
    const draft = session.generate(kind);
    renderCard(kind);
    if (draft.ok) {
      status(`Draft ${kind === 'reference' ? '1 (period reference)' : '2 (component fit)'} ready: ${draft.report.changedCount} frames changed.`,'ok');
      audition(kind === 'reference' ? 'ref' : 'fit');
    } else {
      status(`Draft ${kind === 'reference' ? '1' : '2'} blocked: ${draft.report.errors.map(e => e.code).join(', ')}. See the reasons card.`, 'error');
    }
  } catch (error) {
    status(error.message, 'error');
  }
}
$('rc-gen-ref').addEventListener('click', () => build('reference'));
$('rc-gen-fit').addEventListener('click', () => build('fit'));

for (const [id, mode] of [
  ['rc-play-original', 'original'], ['rc-play-ref', 'ref'], ['rc-play-fit', 'fit'],
  ['rc-play-diff-ref', 'diff-ref'], ['rc-play-diff-fit', 'diff-fit'],
]) $(id).addEventListener('click', () => audition(mode));

function downloadDraft(kind) {
  try {
    const codes = session.downloadCodes(kind); // enforces freshness + validity
    const rate = session.getSource().rate;
    const buffer = writeWavCodes(rate, codes);
    const url = URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `reedcut-${kind}-draft.wav`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    status(`Downloaded reedcut-${kind}-draft.wav (exact 16-bit codes).`, 'ok');
  } catch (error) {
    status(error.message, 'error');
    renderCards();
  }
}
$('rc-download-ref').addEventListener('click', () => downloadDraft('reference'));
$('rc-download-fit').addEventListener('click', () => downloadDraft('fit'));

$('rc-save-project').addEventListener('click', () => {
  if (!session.getSource()) { status('Load a source before saving its edit parameters.', 'error'); return; }
  try {
    syncSessionFromForm();
    downloadJson(session.exportProject());
    status('Saved reedcut-project.json (parameters plus the same source embedded).', 'ok');
  } catch (error) { status(error.message, 'error'); }
});

$('rc-project-file').addEventListener('change', event => {
  const file = event.target.files?.[0];
  if (!file) return;
  file.text().then(text => {
    const project = JSON.parse(text);
    const result = session.importProject(project);
    if (result.applied) {
      writeFormParams(session.getParams());
      renderSourceInfo();
      runDetection();
      renderCards();
      audition('original');
      status(result.sourceRestored ? 'Project reopened with its embedded source and parameters.' : 'Project parameters applied to the open matching source.', 'ok');
    } else {
      writeFormParams(project.params);
      renderCards();
      status('Project parameters loaded, but it needs the same source WAV (fingerprint ' +
        `${result.expected?.fingerprint?.slice(0, 12) ?? '?'}). Open that WAV with “Open clipped WAV” or the teaching button.`, 'error');
    }
  }).catch(error => status(`Could not open project: ${error.message}`, 'error'));
  event.target.value = '';
});

// Initial form mirrors the teaching scenario so the one-click demo flow is
// ready before any interaction.
writeFormParams(session.getParams());
renderCards();
