/**
 * Regenerates Core's Zone AI Pine guide from the capability reference and the verified
 * few-shot corpus scripts: node scripts/generate-pine-guide.ts [--check]
 * tests/terminal/pine/assistant-pine-guide.test.ts fails when the Core file is stale.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  PINE_FEW_SHOT_FILES,
  serializePineGuide,
} from '../src/features/chart-assistant/model/pine-guide.ts';

const root = join(import.meta.dirname, '..');
const corpus = join(root, 'tests', 'terminal', 'pine', 'corpus');
const target = join(
  root,
  '..',
  'core',
  'BE',
  'chart_assistant_pine_guide.json',
);
const content = serializePineGuide(
  PINE_FEW_SHOT_FILES.map((name) => ({
    name,
    source: readFileSync(join(corpus, name), 'utf8').replace(/\r\n/g, '\n'),
  })),
);

if (process.argv.includes('--check')) {
  const current = existsSync(target) ? readFileSync(target, 'utf8') : '';
  if (current !== content) {
    console.error(`${target} is stale; run node scripts/generate-pine-guide.ts`);
    process.exit(1);
  }
  console.log('Pine guide is current.');
} else {
  writeFileSync(target, content, 'utf8');
  console.log(`Wrote ${target} (${content.length} bytes).`);
}
