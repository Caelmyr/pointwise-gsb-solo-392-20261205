// Zero-dependency wiring smoke test for the ReedCut panel.
//
// There is no browser in this environment, so we install a small DOM stub
// whose element ids are taken from the real index.html: importing the UI
// module then fails loudly if any wired id is missing, and we drive the
// same click/input/change handlers the browser would. The restoration logic
// itself is the real src/reedcut.mjs code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

function makeElement(id) {
  const listeners = {};
  const element = {
    id,
    value: '',
    textContent: '',
    innerHTML: '',
    className: '',
    disabled: false,
    href: '',
    download: '',
    src: '',
    listeners,
    addEventListener(type, fn) { (listeners[type] ??= []).push(fn); },
    removeAttribute() {},
    setAttribute() {},
    load() {},
    pause() {},
    play() { return Promise.resolve(); },
    click() {},
    get labels() { return []; },
  };
  Object.defineProperty(element, 'valueAsNumber', {
    get() { return typeof this.value === 'number' ? this.value : Number(this.value); },
  });
  return element;
}

test('ReedCut UI wiring drives the teaching workflow and gates downloads', async () => {
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  const elements = new Map(ids.map(id => [id, makeElement(id)]));

  globalThis.document = {
    getElementById: id => elements.get(id) ?? null,
    createElement: () => makeElement('created'),
  };
  globalThis.URL.createObjectURL = () => 'blob:stub';
  globalThis.URL.revokeObjectURL = () => {};

  const fixture = await readFile(new URL('../data/reedcut-8k-1s.wav', import.meta.url));
  globalThis.fetch = async () => new Response(fixture, { status: 200 });

  await import('../src/reedcut-ui.mjs');

  const emit = async (id, type, event = {}) => {
    const element = elements.get(id);
    assert.ok(element, `element #${id} exists in index.html`);
    for (const listener of element.listeners[type] ?? []) {
      await listener({ target: element, ...event });
    }
    await tick();
    await tick();
  };
  const statusText = () => elements.get('rc-status').textContent;
  const badgeClass = kind => elements.get(`rc-badge-${kind}`).className;
  const bodyHtml = kind => elements.get(`rc-body-${kind}`).innerHTML;
  const downloadDisabled = kind => elements.get(`rc-download-${kind}`).disabled;

  // Initial form is prefilled with the teaching parameters.
  assert.equal(elements.get('rc-ref-length').value, 64);
  assert.equal(elements.get('rc-freqs').value, '500, 875');

  // One-click teaching source load (fetch stub serves the committed WAV).
  await emit('rc-demo', 'click');
  assert.match(elements.get('rc-source').textContent, /reedcut-8k-1s\.wav · 8000 Hz · 8000 samples/);
  assert.match(elements.get('rc-detect-summary').innerHTML, /restorable defects: <b>643<\/b>/);

  // Draft 1 with the 64-frame reference.
  await emit('rc-gen-ref', 'click');
  assert.equal(badgeClass('ref'), 'rc-badge ready');
  assert.equal(downloadDisabled('ref'), false);
  assert.match(bodyHtml('ref'), /<b>643<\/b><span>frames changed<\/span>/);
  assert.match(bodyHtml('ref'), /<b>173<\/b><span>changed segments<\/span>/);
  assert.match(bodyHtml('ref'), /<b>7<\/b><span>protection candidates skipped<\/span>/);
  assert.match(bodyHtml('ref'), /<b>8<\/b><span>protected flat samples kept<\/span>/);
  assert.match(bodyHtml('ref'), /<b>16840 @ 3236<\/b><span>restored peak<\/span>/);
  assert.match(bodyHtml('ref'), /<b>-16634 @ 3259<\/b><span>restored valley<\/span>/);
  assert.match(bodyHtml('ref'), /Changed frame segments — 173 ranges/);
  assert.match(statusText(), /Draft 1.*643 frames changed/);

  // Download is wired to the strict integer writer path.
  await emit('rc-download-ref', 'click');
  assert.match(statusText(), /Downloaded reedcut-reference-draft\.wav/);

  // Draft 2 with the two frequencies.
  await emit('rc-gen-fit', 'click');
  assert.equal(badgeClass('fit'), 'rc-badge ready');
  assert.equal(downloadDisabled('fit'), false);
  assert.match(bodyHtml('fit'), /500 Hz/);
  assert.match(bodyHtml('fit'), /875 Hz/);
  assert.match(bodyHtml('fit'), /<b>950<\/b><span>fit samples used<\/span>/);
  assert.match(bodyHtml('fit'), /<b>4\/4<\/b><span>matrix rank<\/span>/);

  // Same period but a 48-frame reference must be blocked with reasons.
  elements.get('rc-ref-length').value = 48;
  await emit('rc-gen-ref', 'click');
  assert.equal(badgeClass('ref'), 'rc-badge blocked');
  assert.equal(downloadDisabled('ref'), true);
  assert.match(bodyHtml('ref'), /REFERENCE_PHASE_UNCOVERED/);
  assert.match(bodyHtml('ref'), /52, 53, 54, 58, 59, 60, 61/);
  assert.match(bodyHtml('ref'), /168 uncovered frames/);
  await emit('rc-download-ref', 'click');
  assert.match(statusText(), /blocked and cannot be downloaded/);

  // Restoring 64 and rebuilding works again.
  elements.get('rc-ref-length').value = 64;
  await emit('rc-ref-length', 'input');
  await emit('rc-gen-ref', 'click');
  assert.equal(badgeClass('ref'), 'rc-badge ready');
  assert.equal(downloadDisabled('ref'), false);

  // Any protection field edit marks the good draft stale and locks download.
  elements.get('rc-prot-end').value = 3721;
  await emit('rc-prot-end', 'input');
  assert.equal(badgeClass('ref'), 'rc-badge stale');
  assert.equal(downloadDisabled('ref'), true);
  await emit('rc-download-ref', 'click');
  assert.match(statusText(), /changed after this draft/);

  // Saving the parameter project (embedded source) does not throw.
  await emit('rc-save-project', 'click');
  assert.match(statusText(), /Saved reedcut-project\.json/);
});
