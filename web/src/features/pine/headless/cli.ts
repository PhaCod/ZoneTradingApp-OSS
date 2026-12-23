import {
  computeMarketFactsHeadless,
  runHeadlessBacktest,
  type BacktestRequest,
  type HeadlessResponse,
  type MarketFactsRequest,
} from './index.ts';

interface NodeStreamLike {
  write(chunk: string): void;
}

interface NodeStdinLike extends AsyncIterable<string | Uint8Array> {
  setEncoding?(encoding: string): void;
}

interface NodeProcessLike {
  stdin: NodeStdinLike;
  stdout: NodeStreamLike;
  stderr: NodeStreamLike;
  exitCode?: number;
}

function getNodeProcess(): NodeProcessLike {
  const proc = (globalThis as { process?: NodeProcessLike }).process;
  if (!proc) {
    throw new Error('Headless CLI must be executed in a Node.js runtime.');
  }

  return proc;
}

async function readStdinUtf8(proc: NodeProcessLike): Promise<string> {
  proc.stdin.setEncoding?.('utf8');
  const chunks: string[] = [];
  const decoder = new TextDecoder('utf-8');
  for await (const chunk of proc.stdin) {
    if (typeof chunk === 'string') {
      chunks.push(chunk);
    } else {
      chunks.push(decoder.decode(chunk, { stream: true }));
    }
  }
  const tail = decoder.decode();
  if (tail) {
    chunks.push(tail);
  }

  return chunks.join('').replace(/^\uFEFF/, '');
}

function dispatch(payload: unknown): HeadlessResponse {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Request payload must be a JSON object.');
  }
  const record = payload as Record<string, unknown>;
  const mode = record.mode ?? 'backtest';
  if (mode === 'market-facts') {
    return computeMarketFactsHeadless(record as unknown as MarketFactsRequest);
  }
  if (mode === 'backtest' || mode === 'validate') {
    return runHeadlessBacktest(record as unknown as BacktestRequest);
  }
  throw new Error(`Unsupported mode: ${String(mode)}`);
}

async function main(): Promise<void> {
  const proc = getNodeProcess();
  const raw = await readStdinUtf8(proc);
  if (!raw.trim()) {
    proc.stderr.write('Malformed stdin: expected a JSON object.\n');
    proc.exitCode = 1;

    return;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    proc.stderr.write(
      `Malformed stdin JSON: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    proc.exitCode = 1;

    return;
  }

  try {
    const response = dispatch(parsed);
    proc.stdout.write(`${JSON.stringify(response)}\n`);
    proc.exitCode = 0;
  } catch (error) {
    proc.stderr.write(
      `Headless runner error: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    proc.exitCode = 1;
  }
}

void main();
