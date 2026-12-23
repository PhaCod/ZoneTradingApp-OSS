import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import process from 'node:process';
import {
  MARKET_SYMBOLS,
  CAPTURE_TIMEFRAMES,
  readMarketFixtures,
  readMarketHistory,
  withDerivedTimeframes,
} from './history.ts';
import { STRUCTURE_CASES, validateStructure } from './validate.ts';

const args = process.argv.slice(2);
const option = (name: string) => {
  const index = args.indexOf(name);

  return index < 0 ? undefined : args[index + 1];
};
const live = option('--live');
const symbols =
  option('--symbols')
    ?.split(',')
    .map((symbol) => symbol.trim())
    .filter(Boolean) ?? MARKET_SYMBOLS;
let directory = option('--history');
if (live) {
  const origin = new URL(live).origin;
  directory = resolve(directory ?? '.cache/structure-history-live');
  await mkdir(directory, { recursive: true });
  // Sequential, read-only downloads avoid flooding the active MT5 terminal.
  for (const symbol of symbols) {
    for (const timeframe of CAPTURE_TIMEFRAMES) {
      const url = new URL(`/api/mt5/candles/${symbol}`, origin);
      url.search = new URLSearchParams({
        timeframe,
        limit: '2000',
        strict: 'true',
      }).toString();
      const response = await fetch(url, { signal: AbortSignal.timeout(90_000) });
      if (!response.ok) {
        throw new Error(`${symbol}/${timeframe}: HTTP ${response.status}`);
      }
      const payload = { ...(await response.json()), fetchedAt: new Date().toISOString() };
      await writeFile(
        join(directory, `${symbol}-${timeframe}.json`),
        JSON.stringify(payload),
      );
      console.log(`Downloaded ${symbol}/${timeframe}: ${payload.candles.length} candles`);
    }
  }
}
const source = directory
  ? await readMarketHistory(resolve(directory), symbols)
  : await readMarketFixtures();
const samples = withDerivedTimeframes(source);
const results = [];
for (const sample of samples) {
  for (const inputs of STRUCTURE_CASES) {
    const analysis = validateStructure(sample.bars, inputs);
    results.push({
      symbol: sample.symbol,
      timeframe: sample.timeframe,
      source: sample.source,
      capturedAt: sample.capturedAt,
      inputs,
      bars: sample.bars.length,
      from: new Date(sample.bars[0]!.time * 1000).toISOString(),
      to: new Date(sample.bars.at(-1)!.time * 1000).toISOString(),
      mss: analysis.events.filter((event) => event.kind === 'MSS').length,
      msb: analysis.events.filter((event) => event.kind === 'MSB').length,
      filtered: analysis.transitions.filter((event) => !event.qualified).length,
      passed: true,
    });
  }
  console.log(
    `PASS ${sample.symbol}/${sample.timeframe}: ${sample.bars.length} closed candles, ${STRUCTURE_CASES.length} configurations`,
  );
}
await mkdir('.cache', { recursive: true });
const path = resolve(option('--report') ?? '.cache/structure-market-report.json');
await writeFile(
  path,
  JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      note: 'Rule consistency/causality checks, not discretionary accuracy or profitability.',
      datasets: samples.length,
      cases: results.length,
      results,
    },
    null,
    2,
  ),
);
console.log(
  `Passed ${results.length} cases across ${samples.length} datasets. Report: ${path}`,
);
