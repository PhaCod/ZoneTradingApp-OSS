import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rolldown } from 'rolldown';

const here = dirname(fileURLToPath(import.meta.url));
const distDir = resolve(here, 'dist');

await mkdir(distDir, { recursive: true });

async function buildBundle(inputName, outputName) {
  const entry = resolve(here, inputName);
  const outFile = resolve(distDir, outputName);
  const bundle = await rolldown({
    input: entry,
    platform: 'node',
    external: [/^node:/],
  });
  try {
    await bundle.write({
      file: outFile,
      format: 'esm',
      sourcemap: false,
      minify: false,
    });
  } finally {
    await bundle.close();
  }

  return outFile;
}

const cliOut = await buildBundle('cli.ts', 'cli.mjs');
const libOut = await buildBundle('index.ts', 'index.mjs');

// Type declaration re-export so TypeScript strict tests can import dist/index.mjs cleanly.
const dtsPath = resolve(distDir, 'index.d.mts');
await writeFile(dtsPath, "export * from '../index.ts';\n", 'utf8');

process.stdout.write(`Built headless CLI bundle: ${cliOut}\n`);
process.stdout.write(`Built headless lib bundle: ${libOut}\n`);
