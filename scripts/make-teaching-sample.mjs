// Regenerates data/teaching-whistle.wav: 8 kHz, two seconds, mono, three
// continuous steady sines (625 Hz @ .075, 1000 Hz @ .30, 1312.5 Hz @ .20).
import {writeWav} from '../src/wav.mjs';
import {writeFileSync,mkdirSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const rate = 8000;
const seconds = 2;
const tones = [
  {frequency:625, amplitude:.075},
  {frequency:1000, amplitude:.30},
  {frequency:1312.5, amplitude:.20},
];

const pcm = new Float64Array(rate*seconds);
for (let n=0;n<pcm.length;n++) {
  const t = n/rate;
  let sample = 0;
  for (const {frequency,amplitude} of tones) sample += amplitude*Math.sin(2*Math.PI*frequency*t);
  pcm[n] = sample;
}

const target = resolve(dirname(fileURLToPath(import.meta.url)),'../data/teaching-whistle.wav');
mkdirSync(dirname(target),{recursive:true});
writeFileSync(target,Buffer.from(writeWav(rate,pcm)));
console.log(`wrote ${target}: ${pcm.length} samples at ${rate} Hz`);
