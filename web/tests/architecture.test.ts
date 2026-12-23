import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import ts from 'typescript';
import { en, vi } from '../src/shared/i18n/index.ts';
const root = path.resolve(import.meta.dirname, '..');
const walk = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);

    return entry.isDirectory() ? walk(file) : [file];
  });

test('components own their folders and the UI entry point contains exports only', () => {
  const entryFile = path.join(root, 'src/shared/ui/index.ts');
  const entrySource = fs.readFileSync(entryFile, 'utf8');
  const entry = ts.createSourceFile(entryFile, entrySource, ts.ScriptTarget.Latest, true);

  assert.ok(entry.statements.every(ts.isExportDeclaration));

  const folders = fs
    .readdirSync(path.join(root, 'src/shared/ui'), { withFileTypes: true })
    .filter((item) => item.isDirectory());
  assert.ok(folders.length >= 30);
  for (const folder of folders) {
    assert.match(folder.name, /^[a-z]+(?:-[a-z]+)*$/);
    assert.ok(fs.readdirSync(path.join(root, 'src/shared/ui', folder.name)).length > 0);
  }

  assert.ok(fs.existsSync(path.join(root, 'src/shared/i18n/locales/en.ts')));
  assert.ok(fs.existsSync(path.join(root, 'src/shared/i18n/locales/vi.ts')));
});

test('English and Vietnamese dictionaries expose the same keys', () => {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(vi).sort());
});

test('the retired UI Lab route and its header are gone', () => {
  assert.ok(!fs.existsSync(path.join(root, 'src/ui-lab')));
  assert.ok(!fs.existsSync(path.join(root, 'src/shared/ui/app-header')));
  const routes = fs.readFileSync(
    path.join(root, 'src/app/route-stage/RouteStage.tsx'),
    'utf8',
  );
  assert.doesNotMatch(routes, /ui-lab/);
  const navigation = fs.readFileSync(
    path.join(root, 'src/shared/navigation/navigation.ts'),
    'utf8',
  );
  assert.match(navigation, /'\/ui-lab'/);
});
test('all product controls use the shared HeroUI source and own their runtime imports', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.ok(pkg.dependencies['@heroui/react']);
  assert.ok(!Object.keys(pkg.dependencies).some((name) => name.startsWith('@radix-ui/')));
  for (const file of walk(path.join(root, 'src')).filter((file) =>
    /\.(tsx?|css)$/.test(file),
  )) {
    const relative = path.relative(root, file).replaceAll('\\', '/');
    const source = fs.readFileSync(file, 'utf8');
    if (file.endsWith('.css')) {
      continue;
    }
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node) => {
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
        const specifier = node.moduleSpecifier.text;
        const resolved = path
          .resolve(path.dirname(file), specifier)
          .replaceAll('\\', '/');
        if (specifier.startsWith('.')) {
          assert.ok(
            resolved
              .toLowerCase()
              .startsWith(root.replaceAll('\\', '/').toLowerCase() + '/'),
            relative,
          );
        }
        if (relative.startsWith('src/shared/')) {
          assert.doesNotMatch(resolved, /\/features\//);
        }
        assert.doesNotMatch(specifier, /@radix-ui|OpenCharts\/src|OpenCharts\\src/);
        if (specifier.startsWith('@heroui/')) {
          assert.ok(relative.startsWith('src/shared/ui/'), relative);
        }
        if (relative.endsWith('/calculations.ts')) {
          assert.doesNotMatch(specifier, /react|lightweight-charts/);
        }
      }
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        assert.ok(
          !['button', 'input', 'select', 'textarea'].includes(node.tagName.getText(ast)),
          `Raw interactive control in ${relative}`,
        );
      }
      ts.forEachChild(node, visit);
    };
    visit(ast);
  }
});
