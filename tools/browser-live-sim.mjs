// Headless exercise of src/live.mjs with a minimal DOM shim; proves the panel
// logic produces a downloadable WAV without needing a browser.
import {readFileSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {readWav} from '../src/wav.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const listeners = {};
const elements = {};
function make(id, tag = 'input') {
  elements[id] = {
    id, tag, value: '', disabled: false,
    get valueAsNumber() { return Number(this.value); },
    get checked() { return this.value === 'on'; },
    addEventListener(type, fn) {
      listeners[`${id}:${type}`] = fn;
    },
    onclick: null,
  };
  return elements[id];
}
['live-deadline', 'live-chunks', 'live-residual-limit', 'live-line-limit',
  'start', 'end', 'low', 'high', 'gain', 'live-truncate']
  .forEach(id => make(id));
make('live-controls', 'form');
make('live-run', 'button');
make('live-play', 'button');
make('live-download', 'button');
elements['live-report'] = {id: 'live-report', textContent: ''};

let objectUrl = null;
let downloadedHref = null;
let played = false;
globalThis.document = {
  getElementById: id => elements[id],
  createElement: tag => tag === 'a'
    ? {click() { downloadedHref = this.href; }}
    : {play() { played = true; }},
};
globalThis.window = {};
globalThis.Audio = class { play() { played = true; } };
globalThis.URL = {
  createObjectURL: blob => { objectUrl = blob; return 'blob:simulated'; },
  revokeObjectURL() {},
};
globalThis.Blob = class { constructor(parts) { this.parts = parts; } };
globalThis.setTimeout = fn => fn();

const teaching = readWav(readFileSync(join(root, 'data', 'teaching-whistle.wav')).buffer);
const field = (id, value) => { elements[id].value = String(value); };
field('start', .416); field('end', 1.52); field('low', 850); field('high', 1500); field('gain', 8);
field('live-deadline', 256);
field('live-chunks', '7200,560,1280,400,251,77,130,3');
field('live-residual-limit', -18); field('live-line-limit', .5);
elements['live-truncate'].value = '';

await import('../src/live.mjs');
globalThis.window.reedcutPublishSource({...teaching, grid: null});

const submit = listeners['live-controls:submit'];
if (typeof submit !== 'function') throw new Error('live panel did not register a submit handler.');
submit({preventDefault() {}});

const report = elements['live-report'].textContent;
if (!report.includes('Whistle residual')) throw new Error('live panel produced no measurement report.');
if (elements['live-play'].disabled || elements['live-download'].disabled) {
  throw new Error('play/download buttons were not enabled after the feed.');
}
elements['live-download'].onclick();
if (downloadedHref !== 'blob:simulated') throw new Error('download anchor was not triggered.');
elements['live-play'].onclick();
if (!played) throw new Error('playback was not triggered.');
if (!(objectUrl?.parts?.[0] instanceof ArrayBuffer)) throw new Error('no WAV buffer was published.');

const reread = readWav(new Uint8Array(objectUrl.parts[0]).buffer);
writeFileSync(join(root, 'live-out', 'browser-sim', 'browser-live-D256.wav'),
  Buffer.from(objectUrl.parts[0]));
if (reread.rate !== teaching.rate || reread.pcm.length !== teaching.pcm.length) {
  throw new Error('browser-sim WAV did not round-trip the expected stream length.');
}
console.log('browser simulation OK\n');
console.log(report);
console.log(`\nWAV round trip: ${reread.pcm.length} samples at ${reread.rate} Hz`);
