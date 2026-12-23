import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(WEB_ROOT, '..');

function walkFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) {
    return out;
  }
  for (const entry of readdirSync(dir)) {
    if (
      entry === 'node_modules' ||
      entry === '.venv' ||
      entry === 'dist' ||
      entry === '__pycache__' ||
      entry === 'vendor'
    ) {
      continue;
    }
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      walkFiles(full, out);
    } else if (/\.(ts|tsx|js|mjs|py|pine)$/.test(entry)) {
      out.push(full);
    }
  }

  return out;
}

test('0 CC BY-NC-SA, GPL-3.0, or AGPL-3.0 headers remain in production source (#59)', () => {
  const scanned = [
    ...walkFiles(path.join(WEB_ROOT, 'src')),
    ...walkFiles(path.join(REPO_ROOT, 'core', 'BE')),
    ...walkFiles(path.join(REPO_ROOT, 'core', 'zonetrading_sdk')),
  ];
  const forbidden = /\b(BY-NC-SA|CC-BY-NC|GPL-3\.0|AGPL-3\.0)\b/i;
  const violations: string[] = [];

  for (const file of scanned) {
    const content = readFileSync(file, 'utf8');
    if (forbidden.test(content)) {
      violations.push(path.relative(REPO_ROOT, file));
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Forbidden non-commercial/copyleft license strings found in: ${violations.join(', ')}`,
  );
  assert.equal(
    existsSync(path.join(WEB_ROOT, 'src/features/pine/sources/original/zone-multi-suite.pine')),
    false,
    'CC BY-NC-SA zone-multi-suite.pine must be removed',
  );
});

test('Root Apache-2.0 LICENSE, NOTICE, and THIRD_PARTY_NOTICES.md exist', () => {
  const license = readFileSync(path.join(REPO_ROOT, 'LICENSE'), 'utf8');
  const notice = readFileSync(path.join(REPO_ROOT, 'NOTICE'), 'utf8');
  const notices = readFileSync(path.join(WEB_ROOT, 'THIRD_PARTY_NOTICES.md'), 'utf8');

  assert.match(license, /Apache License/i);
  assert.match(license, /Version 2\.0/i);
  assert.match(notice, /non-custodial/i);
  assert.match(notices, /Pine-compatible script/i);
  assert.match(notices, /MPL-2\.0\.txt/i);
  assert.equal(existsSync(path.join(WEB_ROOT, 'public/licenses/MPL-2.0.txt')), true);
});
