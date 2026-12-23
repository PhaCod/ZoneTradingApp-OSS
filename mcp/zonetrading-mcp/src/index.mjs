#!/usr/bin/env node
/**
 * ZoneTradingApp MCP Server (JSON-RPC 2.0 over stdio).
 *
 * Zero external dependencies — runs directly on Node >= 20 / v24:
 *   node mcp/zonetrading-mcp/src/index.mjs
 *
 * Supports both newline-delimited JSON and Content-Length framed JSON-RPC 2.0.
 */

import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { createZoneTradingClient } from './client.mjs';
import { TOOL_MAP, listMcpTools } from './tools.mjs';

export const MCP_RESOURCES = [
  {
    uri: 'zonetrading://portfolio/summary',
    name: 'Portfolio Summary',
    description: 'Unified paper/live portfolio summary & open positions.',
    mimeType: 'application/json',
  },
  {
    uri: 'zonetrading://risk-policy',
    name: 'Agent Risk Policy',
    description: 'Active risk gate limits (max lot, max daily drawdown, stop-loss requirement).',
    mimeType: 'application/json',
  },
  {
    uri: 'zonetrading://proposals/pending',
    name: 'Pending Live Proposals',
    description: 'Live order proposals awaiting human approval.',
    mimeType: 'application/json',
  },
];

export const MCP_PROMPTS = [
  {
    name: 'smc-multi-tf-analysis',
    description: 'Multi-timeframe SMC/ICT structure, liquidity & order-flow analysis workflow.',
    arguments: [
      { name: 'symbol', description: 'Instrument symbol (e.g. XAUUSD, binance:BTCUSDT)', required: true },
    ],
  },
  {
    name: 'pine-strategy-backtest-loop',
    description: 'Iterative Pine Script v6 design, validation, async backtest & refinement loop.',
    arguments: [
      { name: 'symbol', description: 'Target symbol', required: true },
      { name: 'timeframe', description: 'Target timeframe (default 1h)', required: false },
    ],
  },
  {
    name: 'pre-trade-risk-review',
    description: 'Pre-trade risk checklist verifying symbol spec, calendar, daily drawdown & SL/TP.',
    arguments: [
      { name: 'symbol', description: 'Instrument symbol', required: true },
    ],
  },
];

export const PROTOCOL_VERSION = '2024-11-05';
export const SERVER_INFO = {
  name: 'zonetrading-mcp',
  version: '1.0.0',
};

const JSONRPC_PARSE_ERROR = -32700;
const JSONRPC_INVALID_REQUEST = -32600;
const JSONRPC_METHOD_NOT_FOUND = -32601;
const JSONRPC_INVALID_PARAMS = -32602;
const JSONRPC_INTERNAL_ERROR = -32603;

function makeResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function makeError(id, code, message, data) {
  const error = data !== undefined ? { code, message, data } : { code, message };
  return { jsonrpc: '2.0', id: id ?? null, error };
}

/**
 * Encodes a JSON-RPC message in either `newline` or `content-length` framing.
 *
 * @param {object} message
 * @param {'newline'|'content-length'} mode
 * @returns {string}
 */
export function encodeFrame(message, mode = 'newline') {
  const json = JSON.stringify(message);
  if (mode === 'content-length') {
    const byteLength = Buffer.byteLength(json, 'utf8');
    return `Content-Length: ${byteLength}\r\n\r\n${json}`;
  }
  return `${json}\n`;
}

/**
 * Creates a stateful MCP JSON-RPC 2.0 request handler bound to a ZoneTrading client.
 *
 * @param {{ client?: ReturnType<typeof createZoneTradingClient> }} [options]
 */
export function createMcpServer(options = {}) {
  const client = options.client ?? createZoneTradingClient();

  /**
   * Handles a single parsed JSON-RPC 2.0 message.
   * Returns `null` for notifications (no response should be sent).
   *
   * @param {unknown} message
   * @returns {Promise<object | null>}
   */
  async function handleMessage(message) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      return makeError(null, JSONRPC_INVALID_REQUEST, 'Invalid Request: expected JSON object.');
    }

    const req = /** @type {Record<string, unknown>} */ (message);
    const hasId = Object.prototype.hasOwnProperty.call(req, 'id');
    const id = hasId ? req.id : undefined;
    const method = req.method;

    if (req.jsonrpc !== '2.0' || typeof method !== 'string') {
      return hasId
        ? makeError(id, JSONRPC_INVALID_REQUEST, 'Invalid Request: missing jsonrpc "2.0" or method.')
        : makeError(null, JSONRPC_INVALID_REQUEST, 'Invalid Request: missing jsonrpc "2.0" or method.');
    }

    // Notifications (no `id`) receive no response.
    if (!hasId) {
      return null;
    }

    try {
      switch (method) {
        case 'initialize': {
          return makeResult(id, {
            protocolVersion: PROTOCOL_VERSION,
            capabilities: {
              tools: {},
              resources: {},
              prompts: {},
            },
            serverInfo: SERVER_INFO,
          });
        }

        case 'ping': {
          return makeResult(id, {});
        }

        case 'tools/list': {
          return makeResult(id, {
            tools: listMcpTools(),
          });
        }

        case 'resources/list': {
          return makeResult(id, {
            resources: MCP_RESOURCES,
          });
        }

        case 'resources/read': {
          const params = req.params;
          if (!params || typeof params !== 'object' || Array.isArray(params)) {
            return makeError(id, JSONRPC_INVALID_PARAMS, 'Invalid params: expected object with uri.');
          }
          const uri = String(/** @type {Record<string, unknown>} */ (params).uri || '').trim();
          let data;
          if (uri === 'zonetrading://portfolio/summary') {
            data = await client.request('GET', '/api/agent/portfolio/summary');
          } else if (uri === 'zonetrading://risk-policy') {
            data = await client.request('GET', '/api/agent/risk-policy');
          } else if (uri === 'zonetrading://proposals/pending') {
            data = await client.request('GET', '/api/agent/proposals', { query: { status: 'pending' } });
          } else {
            return makeError(id, JSONRPC_INVALID_PARAMS, `Unknown resource URI: ${uri}`);
          }
          return makeResult(id, {
            contents: [
              {
                uri,
                mimeType: 'application/json',
                text: JSON.stringify(data, null, 2),
              },
            ],
          });
        }

        case 'prompts/list': {
          return makeResult(id, {
            prompts: MCP_PROMPTS,
          });
        }

        case 'prompts/get': {
          const params = req.params;
          if (!params || typeof params !== 'object' || Array.isArray(params)) {
            return makeError(id, JSONRPC_INVALID_PARAMS, 'Invalid params: expected object with name.');
          }
          const pName = String(/** @type {Record<string, unknown>} */ (params).name || '').trim();
          const pArgs = /** @type {Record<string, unknown>} */ (
            /** @type {Record<string, unknown>} */ (params).arguments || {}
          );
          const sym = String(pArgs.symbol || 'XAUUSD');
          const tf = String(pArgs.timeframe || '1h');

          const templates = {
            'smc-multi-tf-analysis':
              `Perform a multi-timeframe SMC/ICT analysis on ${sym}: call get_candles (4h, 1h, 15m), get_market_facts, get_orderflow_snapshot, and get_economic_calendar before forming any bias.`,
            'pine-strategy-backtest-loop':
              `Design a Pine Script v6 strategy for ${sym} (${tf}): validate_pine -> run_backtest_async -> get_backtest_job_status -> iterate until drawdown and Sharpe meet risk targets.`,
            'pre-trade-risk-review':
              `Run pre-trade risk review for ${sym}: inspect get_symbol_spec_and_quote, get_trade_history_and_daily_stats, get_economic_calendar, and verify stopLoss complies with risk-policy.`,
          };
          const promptText = templates[/** @type {keyof typeof templates} */ (pName)];
          if (!promptText) {
            return makeError(id, JSONRPC_INVALID_PARAMS, `Unknown prompt: ${pName}`);
          }
          return makeResult(id, {
            description: MCP_PROMPTS.find((p) => p.name === pName)?.description ?? pName,
            messages: [
              {
                role: 'user',
                content: { type: 'text', text: promptText },
              },
            ],
          });
        }

        case 'tools/call': {
          const params = req.params;
          if (!params || typeof params !== 'object' || Array.isArray(params)) {
            return makeError(id, JSONRPC_INVALID_PARAMS, 'Invalid params: expected object.');
          }
          const toolName = /** @type {Record<string, unknown>} */ (params).name;
          const toolArgs = /** @type {Record<string, unknown>} */ (params).arguments ?? {};

          if (typeof toolName !== 'string' || !toolName.trim()) {
            return makeError(id, JSONRPC_INVALID_PARAMS, 'Invalid params: tool "name" must be a non-empty string.');
          }
          if (typeof toolArgs !== 'object' || toolArgs === null || Array.isArray(toolArgs)) {
            return makeError(id, JSONRPC_INVALID_PARAMS, 'Invalid params: tool "arguments" must be an object.');
          }

          const tool = TOOL_MAP.get(toolName);
          if (!tool) {
            return makeResult(id, {
              content: [{ type: 'text', text: `Unknown tool: ${toolName}` }],
              isError: true,
            });
          }

          try {
            const output = await tool.execute(client, toolArgs);
            return makeResult(id, {
              content: [
                {
                  type: 'text',
                  text: typeof output === 'string' ? output : JSON.stringify(output, null, 2),
                },
              ],
            });
          } catch (toolErr) {
            const rawMsg = toolErr instanceof Error ? toolErr.message : String(toolErr);
            const safeMsg = client.redact(rawMsg);
            return makeResult(id, {
              content: [{ type: 'text', text: safeMsg }],
              isError: true,
            });
          }
        }

        default: {
          return makeError(id, JSONRPC_METHOD_NOT_FOUND, `Method not found: ${method}`);
        }
      }
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      return makeError(id, JSONRPC_INTERNAL_ERROR, client.redact(rawMsg));
    }
  }

  return {
    client,
    handleMessage,
  };
}

/**
 * Extracts complete frames (either Content-Length or newline-delimited) from a
 * byte buffer, returning `{ frames, remaining }`.
 *
 * @param {Buffer} buffer
 * @returns {{ frames: Array<{ payload: string, mode: 'newline'|'content-length' }>, remaining: Buffer }}
 */
export function extractFrames(buffer) {
  /** @type {Array<{ payload: string, mode: 'newline'|'content-length' }>} */
  const frames = [];
  let offset = 0;

  while (offset < buffer.length) {
    // Skip leading blank CR/LF lines between frames
    while (offset < buffer.length && (buffer[offset] === 0x0d || buffer[offset] === 0x0a)) {
      offset += 1;
    }
    if (offset >= buffer.length) {
      break;
    }

    // Check if the buffer starts with a Content-Length (or other HTTP-style) header
    const slicePreview = buffer.subarray(offset, Math.min(buffer.length, offset + 32)).toString('ascii');
    if (/^content-length\s*:/i.test(slicePreview) || /^content-type\s*:/i.test(slicePreview)) {
      let headerEnd = buffer.indexOf('\r\n\r\n', offset, 'ascii');
      let sepLen = 4;
      if (headerEnd === -1) {
        headerEnd = buffer.indexOf('\n\n', offset, 'ascii');
        sepLen = 2;
      }
      if (headerEnd === -1) {
        // Wait for full header block
        break;
      }

      const headerBlock = buffer.subarray(offset, headerEnd).toString('ascii');
      const match = headerBlock.match(/content-length\s*:\s*(\d+)/i);
      if (!match) {
        // Malformed header without Content-Length: skip past header separator
        offset = headerEnd + sepLen;
        continue;
      }

      const contentLength = Number.parseInt(match[1], 10);
      const bodyStart = headerEnd + sepLen;
      const bodyEnd = bodyStart + contentLength;
      if (buffer.length < bodyEnd) {
        // Wait for complete body bytes
        break;
      }

      const payload = buffer.subarray(bodyStart, bodyEnd).toString('utf8');
      frames.push({ payload, mode: 'content-length' });
      offset = bodyEnd;
      continue;
    }

    // Otherwise parse newline-delimited JSON
    const nlIndex = buffer.indexOf(0x0a, offset);
    if (nlIndex === -1) {
      // Wait for newline terminator
      break;
    }

    const line = buffer.subarray(offset, nlIndex).toString('utf8').replace(/\r$/, '').trim();
    offset = nlIndex + 1;
    if (line.length > 0) {
      frames.push({ payload: line, mode: 'newline' });
    }
  }

  return {
    frames,
    remaining: offset > 0 ? buffer.subarray(offset) : buffer,
  };
}

/**
 * Starts the MCP JSON-RPC 2.0 server over `stdin` / `stdout`.
 *
 * @param {{
 *   input?: NodeJS.ReadableStream,
 *   output?: NodeJS.WritableStream,
 *   client?: ReturnType<typeof createZoneTradingClient>
 * }} [options]
 */
export function startStdioServer(options = {}) {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const server = createMcpServer({ client: options.client });

  let buffer = Buffer.alloc(0);
  let writeChain = Promise.resolve();

  function enqueueFrame(payload, mode) {
    writeChain = writeChain.then(async () => {
      let parsed;
      try {
        parsed = JSON.parse(payload);
      } catch {
        output.write(
          encodeFrame(makeError(null, JSONRPC_PARSE_ERROR, 'Parse error: malformed JSON.'), mode),
        );
        return;
      }

      const response = await server.handleMessage(parsed);
      if (response !== null) {
        output.write(encodeFrame(response, mode));
      }
    });
  }

  input.on('data', (chunk) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
    buffer = buffer.length === 0 ? buf : Buffer.concat([buffer, buf]);
    const { frames, remaining } = extractFrames(buffer);
    buffer = remaining;
    for (const frame of frames) {
      enqueueFrame(frame.payload, frame.mode);
    }
  });

  input.on('end', () => {
    // Flush any trailing unterminated newline-delimited JSON payload on EOF
    const trailing = buffer.toString('utf8').trim();
    buffer = Buffer.alloc(0);
    if (trailing.length > 0 && !/^content-length\s*:/i.test(trailing)) {
      enqueueFrame(trailing, 'newline');
    }
  });

  return server;
}

/**
 * Validates HTTP Origin header against localhost / 127.0.0.1 / explicit allowlist
 * to prevent CSRF & DNS rebinding attacks.
 *
 * @param {string | undefined} origin
 * @param {string[]} [allowedOrigins]
 */
export function isAllowedHttpOrigin(origin, allowedOrigins = []) {
  if (!origin) {
    return true;
  }
  const normalized = origin.trim().toLowerCase();
  if (allowedOrigins.some((a) => a.trim().toLowerCase() === normalized)) {
    return true;
  }
  try {
    const parsed = new URL(origin);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (parsed.hostname === '127.0.0.1' ||
        parsed.hostname === 'localhost' ||
        parsed.hostname === '[::1]')
    );
  } catch {
    return false;
  }
}

/**
 * Starts a Streamable HTTP MCP JSON-RPC 2.0 server bound to `127.0.0.1` by default.
 * Rejects non-localhost/non-allowlisted `Origin` headers with HTTP 403.
 *
 * @param {{
 *   host?: string,
 *   port?: number,
 *   allowedOrigins?: string[],
 *   client?: ReturnType<typeof createZoneTradingClient>,
 *   exchangeSessionJwt?: boolean
 * }} [options]
 */
export async function startHttpServer(options = {}) {
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 3100;
  const allowedOrigins = options.allowedOrigins ?? [];
  let client = options.client ?? createZoneTradingClient();

  // Optional gateway-entry PAT -> short-lived internal session JWT exchange
  if (options.exchangeSessionJwt) {
    try {
      const exchanged = await client.request('POST', '/api/agent/session/exchange', {
        body: { ttlSeconds: 180 },
      });
      if (exchanged && typeof exchanged.sessionToken === 'string' && exchanged.sessionToken) {
        client = createZoneTradingClient({
          apiUrl: client.apiUrl,
          token: exchanged.sessionToken,
        });
      }
    } catch {
      // Fall back gracefully to PAT if backend does not support session exchange
    }
  }

  const mcpServer = createMcpServer({ client });

  const httpServer = http.createServer((req, res) => {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    if (!isAllowedHttpOrigin(origin, allowedOrigins)) {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          error: 'forbidden_origin',
          message: 'Origin header rejected by localhost/allowlist policy.',
        }),
      );
      return;
    }

    const urlPath = (req.url || '/').split('?')[0];
    if (req.method === 'GET' && urlPath === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, transport: 'streamable-http', server: SERVER_INFO }));
      return;
    }

    if (req.method !== 'POST' || (urlPath !== '/mcp' && urlPath !== '/')) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not_found' }));
      return;
    }

    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', async () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify(makeError(null, JSONRPC_PARSE_ERROR, 'Parse error: malformed JSON.')));
        return;
      }

      const response = await mcpServer.handleMessage(parsed);
      if (response === null) {
        res.writeHead(202);
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(response));
    });
  });

  await new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(port, host, () => resolve(undefined));
  });

  const addr = httpServer.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  return {
    httpServer,
    mcpServer,
    host,
    port: actualPort,
    url: `http://${host}:${actualPort}/mcp`,
    close: () => new Promise((resolve) => httpServer.close(() => resolve(undefined))),
  };
}

// Auto-start when executed directly as a CLI entrypoint.
const isDirectRun =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  const args = process.argv.slice(2);
  const transportIdx = args.indexOf('--transport');
  const transport =
    (transportIdx !== -1 ? args[transportIdx + 1] : null) ??
    process.env.ZONETRADING_MCP_TRANSPORT ??
    'stdio';
  if (transport === 'http') {
    const portIdx = args.indexOf('--port');
    const port = Number(
      (portIdx !== -1 ? args[portIdx + 1] : null) ?? process.env.ZONETRADING_MCP_PORT ?? 3100,
    );
    const hostIdx = args.indexOf('--host');
    const host =
      (hostIdx !== -1 ? args[hostIdx + 1] : null) ?? process.env.ZONETRADING_MCP_HOST ?? '127.0.0.1';
    void startHttpServer({
      host,
      port,
      exchangeSessionJwt: process.env.ZONETRADING_MCP_SESSION_JWT === '1',
    });
  } else {
    startStdioServer();
  }
}
