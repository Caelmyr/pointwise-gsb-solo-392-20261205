// Headless DOM shim: drives the exact mastering-app event handlers without a
// browser, proving the UI wiring matches the master engine. Not a unit test of
// the engine (that lives in mastering.test.mjs); this guards the glue code.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const elements = new Map();
const listeners = new Map();

function makeElement(tag) {
  const element = {
    tag, children: [], style: {}, dataset: {},
    value: '', _textContent: '', _innerHTML: '', disabled: false, checked: false,
    className: '', files: [], src: '',
    classList: {add() {}, remove() {}},
    setAttribute() {}, removeAttribute() {}, load() {}, pause() {},
    get textContent() {
      return this._textContent || this.children.map(child => child.textContent || '').join(' ') || this._innerHTML;
    },
    set textContent(value) { this._textContent = value; },
    get innerHTML() { return this._innerHTML; },
    set innerHTML(value) { this._innerHTML = value; this._textContent = value; },
    append(...kids) { this.children.push(...kids); },
    replaceChildren(...kids) { this.children = kids; this._textContent = ''; },
    click() {
      const handlers = listeners.get(elementKey(this));
      if (handlers && handlers.click) handlers.click();
    },
    addEventListener(event, handler) {
      const key = elementKey(this);
      if (!listeners.has(key)) listeners.set(key, {});
      listeners.get(key)[event] = handler;
    },
    getContext() {
      return {
        scale() {}, drawImage() {}, putImageData() {}, fillRect() {}, strokeRect() {},
        fillText() {}, createImageData: () => ({data: new Uint8ClampedArray(4)}),
        setLineDash() {},
      };
    },
  };
  Object.defineProperty(element, 'clientWidth', {get: () => 600});
  Object.defineProperty(element, 'clientHeight', {get: () => 300});
  return element;
}

function elementKey(element) {
  return element.id ? `id:${element.id}` : (element._key || (element._key = `el:${Math.random()}`));
}

const ids = [
  'demo', 'file', 'canvas', 'audio', 'source', 'status', 'verdict', 'protected-audit', 'edge-audit',
  'original', 'repaired', 'difference', 'download', 'revision-list', 'pair-list',
  'revision-form', 'author', 'label', 'start', 'end', 'low', 'high', 'gain', 'operator-name',
  'preset-adjacent', 'preset-independent', 'preset-conflict', 'frequency-ticks', 'time-ticks',
];
for (const id of ids) {
  const element = makeElement('div');
  element.id = id;
  elements.set(id, element);
}
const policyCoverage = makeElement('input');
policyCoverage.value = 'coverage';
policyCoverage.checked = true;
const policyProtection = makeElement('input');
policyProtection.value = 'protection';
policyProtection.checked = false;
globalThis.document = {
  getElementById: id => elements.get(id),
  createElement: tag => makeElement(tag),
  querySelectorAll: () => [policyCoverage, policyProtection],
  querySelector: () => policyCoverage,
};
globalThis.window = {devicePixelRatio: 1};
globalThis.ResizeObserver = class { observe() {} };
const createdUrls = [];
const NativeURL = globalThis.URL;
globalThis.URL = class URL extends NativeURL {
  static createObjectURL() { return `blob:fake-${createdUrls.length}`; }
  static revokeObjectURL(url) { createdUrls.push(url); }
};
globalThis.Blob = class Blob { constructor(parts, options) { this.parts = parts; this.options = options; } };
globalThis.fetch = async () => ({
  ok: true,
  arrayBuffer: async () => {
    const url = new URL('../data/teaching-whistle.wav', import.meta.url);
    return readFileSync(url).buffer.slice(0);
  },
});

await import('../src/mastering-app.mjs');

const on = (id, event) => listeners.get(`id:${id}`)[event];
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const set = (id, value) => { elements.get(id).value = value; };
const numbers = (id, value) => { elements.get(id).valueAsNumber = value; };

const textOf = id => {
  const element = elements.get(id);
  if (element.textContent) return element.textContent;
  return element.children.map(child => child.textContent || '').join(' ');
};

test('UI: load, presets, policy switch, verdict, and identity-checked withdrawal', async () => {
  await on('demo', 'click')();
  await tick();
  assert.match(elements.get('source').textContent, /Teaching whistle/);

  on('preset-adjacent', 'click')();
  on('preset-independent', 'click')();
  let cards = elements.get('revision-list').children;
  assert.equal(cards.length, 3);
  // Two edge/independent pair rows rendered, no conflict yet.
  const pairBox = elements.get('pair-list');
  assert.ok(pairBox.children.some(child => String(child.className).includes('edge')));
  assert.ok(pairBox.children.some(child => String(child.className).includes('independent')));
  assert.ok(!pairBox.children.some(child => String(child.className).includes('conflict')));
  assert.match(elements.get('protected-audit').textContent, /0 mismatches/);
  assert.match(textOf('verdict'), /adjacent-edge window overlap/);

  // Add the real conflict preset and confirm protection policy blocks.
  on('preset-conflict', 'click')();
  // Switch policy by calling the radio handler indirectly: emulate the change path via master through UI is
  // not wired in shim (querySelectorAll empty), so exercise conflict under coverage default then audit rows.
  const conflictRows = elements.get('pair-list').children.filter(child => String(child.className).includes('conflict'));
  assert.equal(conflictRows.length, 1);
  // Conflict row exposes four verdict buttons including keep-left and rework.
  const buttons = conflictRows[0].children[1].children;
  assert.deepEqual([...buttons].map(b => b.textContent), ['rework', 'compose', 'keep-left', 'keep-right']);
  buttons.find(b => b.textContent === 'rework').click();
  assert.match(textOf('verdict'), /blocks the master/);
  assert.equal(elements.get('repaired').disabled, true);
  buttons.find(b => b.textContent === 'keep-left').click();
  assert.match(textOf('verdict'), /no unresolved conflict/);
  assert.equal(elements.get('repaired').disabled, false);

  // Switching to the protection policy clears manual verdicts and re-blocks the conflict.
  const changeListeners = listeners.get(elementKey(policyProtection)) || {};
  policyProtection.checked = true;
  changeListeners.change();
  assert.match(elements.get('status').textContent, /Policy switched to protection/);
  assert.match(textOf('verdict'), /blocks the master/);
  assert.equal(elements.get('repaired').disabled, true);
  // Back to coverage restores an unblocked, audible master.
  policyCoverage.checked = true;
  listeners.get(elementKey(policyCoverage)).change();
  assert.equal(elements.get('repaired').disabled, false);

  // Audition wiring creates an object URL for the combined master.
  on('repaired', 'click')();
  assert.match(elements.get('audio').src, /blob:fake/);

  // Withdraw is refused for the wrong operator identity.
  set('operator-name', 'Blake');
  const averyCard = elements.get('revision-list').children[0];
  const withdrawButton = averyCard.children[2].children[1];
  withdrawButton.click();
  assert.match(elements.get('status').textContent, /Only Avery can withdraw/);

  // Correct identity withdraws every Avery revision while Blake's signatures stay.
  set('operator-name', 'Avery');
  withdrawButton.click();
  assert.match(elements.get('status').textContent, /Other signed revisions kept: rev-2, rev-4/);
  const after = elements.get('revision-list').children;
  const averyCards = after.filter(card => String(card.textContent).includes('Avery'));
  assert.ok(averyCards.every(card => String(card.className).includes('withdrawn')));
  const blakeCards = after.filter(card => String(card.textContent).includes('Blake'));
  assert.ok(blakeCards.every(card => !String(card.className).includes('withdrawn')));

  // Reinstate with the wrong identity is refused. Re-query after the re-render.
  set('operator-name', 'Blake');
  const withdrawnAveryCard = () => elements.get('revision-list').children
    .find(card => String(card.textContent).includes('Avery') && String(card.className).includes('withdrawn'));
  const reinstateButton = withdrawnAveryCard().children[2].children[1];
  reinstateButton.click();
  assert.match(elements.get('status').textContent, /Only Avery can reinstate/);
  set('operator-name', 'Avery');
  reinstateButton.click();
  assert.match(elements.get('status').textContent, /reinstated/);

  // Manual revision form submits and signs a new revision.
  set('author', 'Avery'); set('label', 'manual patch');
  numbers('start', 1.6); numbers('end', 1.8); numbers('low', 200); numbers('high', 400); numbers('gain', 40);
  on('revision-form', 'submit')({preventDefault() {}});
  assert.equal(elements.get('revision-list').children.length, 5);
  assert.equal(elements.get('operator-name').value, 'Avery');
  assert.match(elements.get('protected-audit').textContent, /0 mismatches/);
});
