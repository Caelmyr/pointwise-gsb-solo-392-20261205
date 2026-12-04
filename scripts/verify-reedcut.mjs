#!/usr/bin/env node
// CLI entry point for the ReedCut teaching acceptance scenario.
// Run: node scripts/verify-reedcut.mjs
import { runReedCutAcceptance } from './reedcut-acceptance.mjs';

const result = await runReedCutAcceptance();
for (const c of result.checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : `  -- ${c.detail}`}`);
}
console.log(`\nReedCut acceptance: ${result.passed}/${result.total} checks passed`);
process.exit(result.ok ? 0 : 1);
