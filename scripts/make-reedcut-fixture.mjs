#!/usr/bin/env node
// Generate the deterministic ReedCut teaching recording:
//   8 kHz, 1 s mono; 12500*sin(2pi*500*t+0.15) + 4500*cos(2pi*875*t+0.3),
// nearest signed 16-bit codes, then asymmetric clamp on [3200,4800)
// to [-8500, 9000]. The protection [3700,3720) is a workbench guarantee and
// is NOT removed from the recording (it contains eight flat-top samples).
//
// Run: node scripts/make-reedcut-fixture.mjs
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { writeWavCodes } from '../src/wav.mjs';
import { TEACHING_SPEC, generateTeachingClip } from '../src/reedcut.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const wavPath = join(here, '..', 'data', 'reedcut-8k-1s.wav');
const manifestPath = join(here, '..', 'data', 'reedcut-teaching.json');

const { rate, codes } = generateTeachingClip(TEACHING_SPEC);
const buffer = writeWavCodes(rate, codes);
await writeFile(wavPath, Buffer.from(buffer));

const manifest = {
  name: 'reedcut-8k-1s.wav',
  description: 'ReedCut teaching recording: asymmetric device clipping with two flat codes.',
  generatedBy: 'scripts/make-reedcut-fixture.mjs',
  spec: {
    rate: TEACHING_SPEC.rate,
    samples: TEACHING_SPEC.samples,
    formula: 'round(12500*sin(2*pi*500*t+0.15) + 4500*cos(2*pi*875*t+0.3)), t=n/8000',
    clampWindow: TEACHING_SPEC.window,
    flatCodes: { positive: TEACHING_SPEC.positive, negative: TEACHING_SPEC.negative },
    protection: TEACHING_SPEC.protection,
    draftOneReference: TEACHING_SPEC.reference,
    draftTwoFrequencies: TEACHING_SPEC.fitFrequencies,
  },
  expected: TEACHING_SPEC.expected,
};
await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
console.log(`Wrote ${wavPath} (${buffer.byteLength} bytes)`);
console.log(`Wrote ${manifestPath}`);
