// Generate the long patrol fixtures into data/. Run from the repository root:
//   node -I tools/generate-fixtures.mjs
import {writeFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {writeWav} from '../src/wav.mjs';
import {scenarioA, scenarioB} from '../src/scenarios.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(here, '..', 'data');

for (const scenario of [scenarioA(), scenarioB()]) {
  const buffer = writeWav(scenario.rate, scenario.pcm);
  const target = resolve(outDir, `${scenario.name}.wav`);
  writeFileSync(target, Buffer.from(buffer));
  console.log(`${target} ${buffer.byteLength} bytes`);
}
