import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ENTRYPOINT = path.resolve(__dirname, '../src/index.mjs');

const FULL_TOKEN = 'zt_pat_tokfull00001_SUPERSECRETVALUE_FULL_9999';
const LIMITED_TOKEN = 'zt_pat_toklim000002_SUPERSECRETVALUE_LIM_8888';
const REVOKED_TOKEN = 'zt_pat_tokrev000003_SUPERSECRETVALUE_REV_7777';

const EXPECTED_TOOLS = [
  'whoami',
  'get_candles',
  'get_verified_market_facts',
  'validate_pine',
  'run_backtest',
  'save_strategy_to_workspace',
  'place_paper_order',
  'get_portfolio_summary',
  'propose_portfolio_adjustment',
  'propose_live_order',
  'get_proposal_status',
  'run_walk_forward',
  'get_symbol_spec_and_quote',
  'get_trade_history_and_daily_stats',
  'get_economic_calendar',
  'get_orderflow_snapshot',
  'write_trade_journal',
  'run_backtest_async',
  'get_backtest_job_status',
  'list_strategies',
  'get_strategy_orders',
  'run_multi_asset_backtest',
  'get_portfolio_holdings',
  'run_monte_carlo',
  'run_param_sweep',
  'get_portfolio_history',
];

function createMockAgentBackend() {
  const tokens = new Map([
    [
      FULL_TOKEN,
      {
        tokenId: 'tokfull00001',
        tokenName: 'Full E2E Agent',
        revoked: false,
        scopes: [
          'read:market',
          'read:portfolio',
          'run:backtest',
          'write:workspace',
          'trade:paper',
          'propose:live',
        ],
      },
    ],
    [
      LIMITED_TOKEN,
      {
        tokenId: 'toklim000002',
        tokenName: 'Read-Only Agent',
        revoked: false,
        scopes: ['read:market'],
      },
    ],
    [
      REVOKED_TOKEN,
      {
        tokenId: 'tokrev000003',
        tokenName: 'Revoked Agent',
        revoked: true,
        scopes: ['read:market', 'trade:paper'],
      },
    ],
  ]);

  const riskPolicy = {
    max_lot: 1.0,
    max_daily_drawdown_pct: 3.0,
    max_open_positions: 5,
    allowed_symbols: ['XAUUSD', 'BTCUSDT'],
    require_sl: true,
    allow_live_execution: false,
  };

  const paperState = {
    balance: 100000.0,
    equity: 100000.0,
    positions: [],
    orders: [],
    nextTicket: 100,
  };

  const proposals = new Map();
  let proposalSeq = 1;

  function sendJson(res, status, data) {
    const body = JSON.stringify(data);
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
    });
    res.end(body);
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        if (!raw) return resolve({});
        try {
          resolve(JSON.parse(raw));
        } catch (err) {
          reject(err);
        }
      });
      req.on('error', reject);
    });
  }

  const server = http.createServer(async (req, res) => {
    const authHeader = req.headers.authorization || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const tokenRecord = tokens.get(bearer);

    if (!tokenRecord) {
      return sendJson(res, 401, {
        detail: {
          code: 'agent_token_invalid',
          // Deliberately include token text to verify client-side redaction never leaks it
          message: `Invalid bearer token ${bearer}`,
        },
      });
    }

    if (tokenRecord.revoked) {
      return sendJson(res, 401, {
        detail: {
          code: 'agent_token_revoked',
          tokenId: tokenRecord.tokenId,
          // Deliberately include raw token to prove MCP redacts it
          message: `Token ${bearer} was revoked by user.`,
        },
      });
    }

    const requireScope = (scope) => {
      if (!tokenRecord.scopes.includes(scope)) {
        sendJson(res, 403, {
          detail: {
            code: 'agent_scope_required',
            message: `Missing required scope ${scope} for ${bearer}`,
            requiredScope: scope,
            grantedScopes: tokenRecord.scopes,
          },
        });
        return false;
      }
      return true;
    };

    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = url.pathname;
    const method = req.method || 'GET';

    // 1. whoami
    if (method === 'GET' && pathname === '/api/agent/whoami') {
      return sendJson(res, 200, {
        userId: 'user-e2e-1',
        displayName: 'E2E Trader',
        tokenId: tokenRecord.tokenId,
        tokenName: tokenRecord.tokenName,
        scopes: tokenRecord.scopes,
        expiresAt: '2027-01-01T00:00:00+00:00',
        mode: 'paper',
        liveAllowed: false,
        tradeInstances: [{ id: 'default', label: 'Primary MT5' }],
      });
    }

    // 2. get_candles
    if (method === 'GET' && pathname === '/api/agent/candles') {
      if (!requireScope('read:market')) return;
      const symbol = url.searchParams.get('symbol');
      const timeframe = url.searchParams.get('timeframe');
      const limit = Number(url.searchParams.get('limit') || 2);
      return sendJson(res, 200, {
        symbol,
        timeframe,
        source: 'mock-feed',
        bars: {
          t: [1704067200, 1704070800].slice(0, limit),
          o: [2060.1, 2062.0].slice(0, limit),
          h: [2065.0, 2068.5].slice(0, limit),
          l: [2058.5, 2061.0].slice(0, limit),
          c: [2062.0, 2067.2].slice(0, limit),
          v: [1250, 1480].slice(0, limit),
        },
        count: Math.min(2, limit),
      });
    }

    // 3. get_verified_market_facts
    if (method === 'POST' && pathname === '/api/agent/market-facts') {
      if (!requireScope('read:market')) return;
      const body = await readBody(req);
      return sendJson(res, 200, {
        symbol: body.symbol,
        timeframe: body.timeframe,
        verifiedFacts: [
          {
            id: 'fact_ob_12',
            kind: 'order_block',
            direction: 'bullish',
            priceLow: 2640.0,
            priceHigh: 2644.0,
            verified: true,
          },
        ],
        droppedCount: 0,
        candleCount: body.limit ?? 100,
      });
    }

    // 4. validate_pine
    if (method === 'POST' && pathname === '/api/agent/pine/validate') {
      if (!requireScope('run:backtest')) return;
      const body = await readBody(req);
      return sendJson(res, 200, {
        ok: body.source.includes('//@version=6'),
        decl: { kind: 'strategy', title: 'EMA Cross', overlay: true },
        diagnostics: { errors: [], warnings: [] },
        durationMs: 12,
      });
    }

    // 5. run_backtest
    if (method === 'POST' && pathname === '/api/agent/backtest') {
      if (!requireScope('run:backtest')) return;
      const body = await readBody(req);
      return sendJson(res, 200, {
        ok: true,
        timedOut: false,
        durationMs: 35,
        decl: { kind: 'strategy', title: 'EMA Cross', shorttitle: 'EMAX', overlay: true },
        diagnostics: { errors: [], warnings: [] },
        trades: [
          {
            entryId: 'Long',
            exitId: 'Close',
            side: 'LONG',
            dir: 1,
            qty: 1,
            entryPrice: 2062.0,
            exitPrice: 2075.5,
            entryBar: 10,
            exitBar: 24,
            entryTime: 1704103200,
            exitTime: 1704153600,
            profit: 11.43,
            commission: 2.07,
            maxRunup: 15.2,
            maxDrawdown: 3.1,
            comment: '',
            exitComment: '',
          },
        ],
        openTrades: [],
        equityCurve: [
          { bar: 0, time: 1704067200, equity: body.capital ?? 100000, drawdown: 0, drawdownPct: 0 },
        ],
        metrics: {
          initialCapital: body.capital ?? 100000,
          finalEquity: (body.capital ?? 100000) + 11.43,
          netProfit: 11.43,
          netProfitPct: 0.01143,
          grossProfit: 13.5,
          grossLoss: 2.07,
          openProfit: 0,
          totalTrades: 1,
          winTrades: 1,
          lossTrades: 0,
          winRate: 1.0,
          profitFactor: 6.52,
          maxDrawdown: 3.1,
          maxDrawdownPct: 0.0031,
          sharpe: 1.84,
        },
      });
    }

    // 6. save_strategy_to_workspace
    if (method === 'POST' && pathname === '/api/agent/workspace/strategies') {
      if (!requireScope('write:workspace')) return;
      const body = await readBody(req);
      return sendJson(res, 200, {
        workspaceId: body.workspaceId ?? 'ws-default',
        strategyId: 'strat_01',
        revision: 1,
        savedAt: '2026-12-14T04:50:00+00:00',
      });
    }

    // 7. place_paper_order
    if (method === 'POST' && pathname === '/api/agent/paper/orders') {
      if (!requireScope('trade:paper')) return;
      const body = await readBody(req);
      const violations = [];
      if (typeof body.quantity === 'number' && body.quantity > riskPolicy.max_lot) {
        violations.push({
          code: 'max_lot_exceeded',
          message: `Requested lot ${body.quantity} exceeds max_lot ${riskPolicy.max_lot}`,
        });
      }
      if (riskPolicy.require_sl && body.action === 'place' && body.stopLoss === undefined) {
        violations.push({
          code: 'stop_loss_required',
          message: 'Stop loss is required by Risk Policy.',
        });
      }
      if (violations.length > 0) {
        return sendJson(res, 422, {
          detail: {
            code: 'agent_risk_rejected',
            message: `Paper order rejected by Risk Gate for ${bearer}`,
            violations,
          },
        });
      }

      const ticket = String(paperState.nextTicket++);
      const position = {
        ticket,
        symbol: body.symbol,
        side: body.side,
        quantity: body.quantity,
        entryPrice: body.price ?? 2642.5,
        stopLoss: body.stopLoss ?? null,
        takeProfit: body.takeProfit ?? null,
      };
      paperState.positions.push(position);
      return sendJson(res, 200, {
        requestId: body.requestId,
        status: 'filled',
        ticket,
        position,
      });
    }

    // 8. get_portfolio_summary
    if (method === 'GET' && pathname === '/api/agent/portfolio/summary') {
      if (!requireScope('read:portfolio')) return;
      return sendJson(res, 200, {
        mode: 'paper',
        paper: {
          balance: paperState.balance,
          equity: paperState.equity,
          positions: paperState.positions,
          orders: paperState.orders,
        },
        liveAccounts: [{ id: 'default', balance: 50000, equity: 50250 }],
        riskPolicy,
        pendingProposalsCount: Array.from(proposals.values()).filter((p) => p.status === 'pending')
          .length,
      });
    }

    // 9 & 10. create proposal
    if (method === 'POST' && pathname === '/api/agent/proposals') {
      if (!requireScope('propose:live')) return;
      const body = await readBody(req);
      const payload = body.payload || {};
      const violations = [];

      if (body.kind === 'live_order') {
        if (typeof payload.quantity === 'number' && payload.quantity > riskPolicy.max_lot) {
          violations.push({
            code: 'max_lot_exceeded',
            message: `Quantity ${payload.quantity} exceeds policy max_lot ${riskPolicy.max_lot}`,
          });
        }
        if (riskPolicy.require_sl && payload.stopLoss === undefined) {
          violations.push({
            code: 'stop_loss_required',
            message: 'stopLoss is required for live orders.',
          });
        }
      }

      if (violations.length > 0) {
        return sendJson(res, 422, {
          detail: {
            code: 'agent_risk_rejected',
            message: `Proposal rejected by Risk Gate (${bearer})`,
            violations,
          },
        });
      }

      const id = `prop_test_${proposalSeq++}`;
      const record = {
        id,
        ownerId: 'user-e2e-1',
        tokenId: tokenRecord.tokenId,
        kind: body.kind,
        status: 'pending',
        title: body.title,
        rationale: body.rationale,
        payload,
        riskCheck: { passed: true, violations: [], warnings: [] },
        expiresAt: '2026-12-14T05:15:00+00:00',
        createdAt: '2026-12-14T05:00:00+00:00',
        decidedAt: null,
        decidedBy: null,
        decisionNote: null,
        executionResult: null,
      };
      proposals.set(id, record);
      return sendJson(res, 200, record);
    }

    // 11. get_proposal_status
    if (method === 'GET' && pathname.startsWith('/api/agent/proposals/')) {
      const hasRead = tokenRecord.scopes.includes('read:portfolio');
      const hasPropose = tokenRecord.scopes.includes('propose:live');
      if (!hasRead && !hasPropose) {
        return requireScope('read:portfolio');
      }
      const proposalId = decodeURIComponent(pathname.slice('/api/agent/proposals/'.length));
      const record = proposals.get(proposalId);
      if (!record) {
        return sendJson(res, 404, {
          detail: { code: 'proposal_not_found', message: `Proposal ${proposalId} not found.` },
        });
      }
      return sendJson(res, 200, record);
    }

    // 12. run_walk_forward
    if (method === 'POST' && pathname === '/api/agent/quant/walk-forward') {
      if (!requireScope('run:backtest')) return;
      const body = await readBody(req);
      const numWindows = body.numWindows ?? 4;
      return sendJson(res, 200, {
        symbol: body.symbol ?? null,
        timeframe: body.timeframe ?? '1h',
        totalBars: body.limit ?? 120,
        numWindows,
        trainRatio: body.trainRatio ?? 0.7,
        windows: Array.from({ length: numWindows }, (_, i) => ({
          windowIndex: i,
          trainCount: 21,
          testCount: 9,
        })),
        inSampleMetrics: { totalTrades: 42, sharpe: 1.65, profitFactor: 1.8 },
        outOfSampleMetrics: { totalTrades: 35, sharpe: 1.32, profitFactor: 1.55 },
        overfitRisk: { level: 'LOW', score: 0, reasons: [] },
      });
    }

    // 13. run_monte_carlo
    if (method === 'POST' && pathname === '/api/agent/quant/monte-carlo') {
      if (!requireScope('run:backtest')) return;
      const body = await readBody(req);
      return sendJson(res, 200, {
        medianDrawdownPct: 3.25,
        p95DrawdownPct: 7.1,
        p99DrawdownPct: 9.4,
        worstDrawdownPct: 11.2,
        simulations: body.simulations ?? 1000,
        tradeCount: Array.isArray(body.tradePnls) ? body.tradePnls.length : 0,
        initialCapital: body.initialCapital ?? 100000,
        seed: body.seed ?? 42,
      });
    }

    // 14. run_param_sweep
    if (method === 'POST' && pathname === '/api/agent/quant/param-sweep') {
      if (!requireScope('run:backtest')) return;
      const body = await readBody(req);
      return sendJson(res, 200, {
        strategy: body.strategy ?? 'ema_crossover',
        symbol: body.symbol ?? null,
        timeframe: body.timeframe ?? '1h',
        barCount: body.limit ?? 120,
        scoreKey: body.scoreKey ?? 'sharpe',
        evaluatedCount: 4,
        evaluated: 4,
        truncated: false,
        timedOut: false,
        bestParams: { fast: 5, slow: 15 },
        bestScore: 1.72,
        stabilityPlateau: { centerParams: { fast: 5, slow: 15 }, stabilityScore: 1.5 },
        results: [{ params: { fast: 5, slow: 15 }, metrics: { sharpe: 1.72 }, score: 1.72 }],
      });
    }

    // 15. get_portfolio_history
    if (method === 'GET' && pathname === '/api/agent/portfolio/history') {
      if (!requireScope('read:portfolio')) return;
      const accountKey = url.searchParams.get('accountKey') || '__ALL__';
      const limit = Number(url.searchParams.get('limit') || 100);
      const snapshots = [
        {
          id: 1,
          ownerId: 'user:user-e2e-1',
          accountKey,
          reportingCurrency: 'USD',
          realNetWorth: 50250.0,
          virtualNetWorth: paperState.equity,
          asOfMs: 1704067200000,
          createdAt: '2026-12-14T05:00:00+00:00',
          summary: { reportingCurrency: 'USD' },
        },
      ].slice(0, limit);
      return sendJson(res, 200, { snapshots, count: snapshots.length });
    }

    // 12. list_strategies
    if (method === 'GET' && pathname === '/api/strategies') {
      return sendJson(res, 200, {
        strategies: [{ id: 'str_demo01', name: 'EMA Cross', symbol: 'XAUUSD', timeframe: '1h' }],
        count: 1,
      });
    }

    // 13. get_strategy_orders
    if (method === 'GET' && pathname.startsWith('/api/strategies/') && pathname.endsWith('/orders')) {
      return sendJson(res, 200, {
        strategyId: 'str_demo01',
        orders: [{ id: 'so_1', strategyId: 'str_demo01', clientOrderId: 'zt:str_demo01:01' }],
        count: 1,
      });
    }

    // 14. run_multi_asset_backtest
    if (method === 'POST' && pathname === '/api/agent/backtest/multi-asset') {
      return sendJson(res, 200, {
        ok: true,
        symbols: Object.keys(body.barsBySymbol || {}),
        metrics: { totalReturnPct: 4.2 },
      });
    }

    // 15.5 get_economic_calendar (supports kind & symbol filtering)
    if (method === 'GET' && pathname === '/api/agent/economic-calendar') {
      if (!requireScope('read:market')) return;
      const impact = url.searchParams.get('impact') || 'High';
      const currency = url.searchParams.get('currency');
      const kind = url.searchParams.get('kind');
      const symbol = url.searchParams.get('symbol');
      const allEvents = [
        {
          eventId: 'ev_cpi_usd',
          kind: 'macro',
          title: 'US CPI YoY',
          impact: 'HIGH',
          currencyOrSymbol: 'USD',
          country: 'USD',
          scheduledAtSec: 1704114000,
          source: 'forex_factory',
        },
        {
          eventId: 'ev_aapl_earn',
          kind: 'corporate',
          title: 'AAPL Q1 Earnings',
          impact: 'HIGH',
          currencyOrSymbol: 'AAPL',
          country: 'AAPL',
          scheduledAtSec: 1704124800,
          source: 'events_feed',
        },
      ];
      const filtered = allEvents.filter((ev) => {
        if (kind && kind !== 'all' && ev.kind !== kind) return false;
        if (currency && ev.currencyOrSymbol !== currency.toUpperCase()) return false;
        if (symbol) {
          const symUpper = symbol.toUpperCase();
          if (symUpper === 'XAUUSD' && !['XAU', 'USD', 'XAUUSD'].includes(ev.currencyOrSymbol)) {
            return false;
          }
          if (symUpper === 'ALPACA:STOCK:AAPL' && !['AAPL', 'USD'].includes(ev.currencyOrSymbol)) {
            return false;
          }
        }
        return true;
      });
      return sendJson(res, 200, {
        fromMs: 1704067200000,
        toMs: 1704153600000,
        impact,
        kind: kind || null,
        symbol: symbol || null,
        status: 'ok',
        count: filtered.length,
        events: filtered,
      });
    }

    // 15. get_portfolio_holdings
    if (method === 'GET' && pathname === '/api/portfolio/holdings') {
      if (!requireScope('read:portfolio')) return;
      return sendJson(res, 200, {
        reportingCurrency: url.searchParams.get('currency') || 'USD',
        holdings: [
          {
            providerId: 'binance_spot',
            accountId: 'spot-1',
            tradeMode: 'REAL',
            assetClass: 'crypto_spot',
            symbol: 'BTCUSDT',
            underlying: 'BTC',
            quantity: 0.5,
            marketPrice: 90000,
            marketValue: 45000,
          },
        ],
        count: 1,
        degradedAccounts: [],
      });
    }

    return sendJson(res, 404, {
      detail: { code: 'not_found', message: `Unhandled route ${method} ${pathname}` },
    });
  });

  return server;
}

/**
 * Spawns `node src/index.mjs` and provides typed JSON-RPC helpers over stdio.
 */
function spawnMcpClient({ apiUrl, token, framing = 'newline' }) {
  const child = spawn(process.execPath, [SERVER_ENTRYPOINT], {
    env: {
      ...process.env,
      ZONETRADING_API_URL: apiUrl,
      ZONETRADING_AGENT_TOKEN: token,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let stdoutBuf = Buffer.alloc(0);
  let stderrText = '';
  let rawStdoutLog = '';
  const pending = new Map();
  let nextId = 1;

  child.stderr.on('data', (chunk) => {
    stderrText += chunk.toString('utf8');
  });

  function dispatchMessage(msg) {
    const key = msg.id ?? '__null__';
    const resolver = pending.get(key);
    if (resolver) {
      pending.delete(key);
      resolver.resolve(msg);
    }
  }

  child.stdout.on('data', (chunk) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
    rawStdoutLog += buf.toString('utf8');
    stdoutBuf = Buffer.concat([stdoutBuf, buf]);

    while (stdoutBuf.length > 0) {
      if (framing === 'content-length') {
        const sepIdx = stdoutBuf.indexOf('\r\n\r\n', 0, 'ascii');
        if (sepIdx === -1) break;
        const header = stdoutBuf.subarray(0, sepIdx).toString('ascii');
        const match = header.match(/content-length\s*:\s*(\d+)/i);
        assert.ok(match, `Expected Content-Length header, got: ${header}`);
        const len = Number.parseInt(match[1], 10);
        const bodyStart = sepIdx + 4;
        const bodyEnd = bodyStart + len;
        if (stdoutBuf.length < bodyEnd) break;
        const payload = stdoutBuf.subarray(bodyStart, bodyEnd).toString('utf8');
        stdoutBuf = stdoutBuf.subarray(bodyEnd);
        dispatchMessage(JSON.parse(payload));
      } else {
        const nlIdx = stdoutBuf.indexOf(0x0a);
        if (nlIdx === -1) break;
        const line = stdoutBuf.subarray(0, nlIdx).toString('utf8').trim();
        stdoutBuf = stdoutBuf.subarray(nlIdx + 1);
        if (line) {
          dispatchMessage(JSON.parse(line));
        }
      }
    }
  });

  function writeRaw(str) {
    if (framing === 'content-length') {
      const len = Buffer.byteLength(str, 'utf8');
      child.stdin.write(`Content-Length: ${len}\r\n\r\n${str}`);
    } else {
      child.stdin.write(`${str}\n`);
    }
  }

  function request(method, params) {
    const id = nextId++;
    const payload =
      params !== undefined
        ? { jsonrpc: '2.0', id, method, params }
        : { jsonrpc: '2.0', id, method };

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timed out waiting for response to ${method} (id=${id})`));
      }, 5000);

      pending.set(id, {
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
      });
      writeRaw(JSON.stringify(payload));
    });
  }

  function notify(method, params) {
    const payload =
      params !== undefined ? { jsonrpc: '2.0', method, params } : { jsonrpc: '2.0', method };
    writeRaw(JSON.stringify(payload));
  }

  function sendMalformedJson(rawText) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete('__null__');
        reject(new Error('Timed out waiting for parse error response'));
      }, 5000);
      pending.set('__null__', {
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
      });
      writeRaw(rawText);
    });
  }

  async function close() {
    child.stdin.end();
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', resolve);
      setTimeout(() => {
        child.kill();
        resolve();
      }, 1500);
    });
  }

  return {
    request,
    notify,
    sendMalformedJson,
    close,
    getStderr: () => stderrText,
    getRawStdout: () => rawStdoutLog,
  };
}

function parseToolJson(rpcResponse) {
  assert.equal(rpcResponse.error, undefined, `Unexpected JSON-RPC error: ${JSON.stringify(rpcResponse.error)}`);
  assert.ok(rpcResponse.result, 'Expected result object');
  assert.notEqual(rpcResponse.result.isError, true, `Unexpected tool error: ${rpcResponse.result.content?.[0]?.text}`);
  const text = rpcResponse.result.content?.[0]?.text;
  assert.equal(typeof text, 'string');
  return JSON.parse(text);
}

describe('zonetrading-mcp E2E over stdio', () => {
  let mockServer;
  let apiUrl;

  before(async () => {
    mockServer = createMockAgentBackend();
    await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
    const addr = mockServer.address();
    apiUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise((resolve) => mockServer.close(resolve));
  });

  it('handles initialize, notifications/initialized, ping, tools/list, and all 15 tools over newline-delimited stdio', async () => {
    const mcp = spawnMcpClient({ apiUrl, token: FULL_TOKEN, framing: 'newline' });
    try {
      // initialize
      const initRes = await mcp.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'e2e-test', version: '1.0.0' },
      });
      assert.equal(initRes.result.protocolVersion, '2024-11-05');
      assert.deepEqual(initRes.result.serverInfo, { name: 'zonetrading-mcp', version: '1.0.0' });
      assert.deepEqual(initRes.result.capabilities, {
        tools: {},
        resources: {},
        prompts: {},
      });

      // notifications/initialized + ping
      mcp.notify('notifications/initialized');
      const pingRes = await mcp.request('ping');
      assert.deepEqual(pingRes.result, {});

      // tools/list — verify all 26 tools with JSON schemas
      const listRes = await mcp.request('tools/list');
      const tools = listRes.result.tools;
      assert.equal(tools.length, 26);
      assert.deepEqual(
        tools.map((t) => t.name),
        EXPECTED_TOOLS,
      );
      for (const tool of tools) {
        assert.equal(typeof tool.description, 'string');
        assert.ok(tool.description.length > 10);
        assert.equal(tool.inputSchema.type, 'object');
        assert.equal(typeof tool.inputSchema.properties, 'object');
      }

      // 1. whoami
      const whoami = parseToolJson(await mcp.request('tools/call', { name: 'whoami', arguments: {} }));
      assert.equal(whoami.userId, 'user-e2e-1');
      assert.equal(whoami.tokenId, 'tokfull00001');

      // 2. get_candles
      const candles = parseToolJson(
        await mcp.request('tools/call', {
          name: 'get_candles',
          arguments: { symbol: 'XAUUSD', timeframe: '1h', limit: 2 },
        }),
      );
      assert.equal(candles.symbol, 'XAUUSD');
      assert.equal(candles.count, 2);
      assert.deepEqual(candles.bars.t, [1704067200, 1704070800]);

      // 3. get_verified_market_facts
      const facts = parseToolJson(
        await mcp.request('tools/call', {
          name: 'get_verified_market_facts',
          arguments: { symbol: 'XAUUSD', timeframe: '1h', limit: 200, paneId: 'pane-1' },
        }),
      );
      assert.equal(facts.verifiedFacts[0].id, 'fact_ob_12');
      assert.equal(facts.droppedCount, 0);

      // 4. validate_pine
      const validation = parseToolJson(
        await mcp.request('tools/call', {
          name: 'validate_pine',
          arguments: {
            source: '//@version=6\nstrategy("EMA Cross", overlay=true)',
            symbol: 'XAUUSD',
            timeframe: '1h',
          },
        }),
      );
      assert.equal(validation.ok, true);
      assert.deepEqual(validation.diagnostics.errors, []);

      // 5. run_backtest
      const backtest = parseToolJson(
        await mcp.request('tools/call', {
          name: 'run_backtest',
          arguments: {
            source: '//@version=6\nstrategy("EMA Cross", overlay=true)',
            symbol: 'XAUUSD',
            timeframe: '1h',
            capital: 50000,
            commission: { type: 'percent', value: 0.05 },
            slippage: 1,
            timeoutMs: 5000,
          },
        }),
      );
      assert.equal(backtest.ok, true);
      assert.equal(backtest.metrics.initialCapital, 50000);
      assert.equal(backtest.trades[0].entryTime, 1704103200);

      // 6. save_strategy_to_workspace
      const saved = parseToolJson(
        await mcp.request('tools/call', {
          name: 'save_strategy_to_workspace',
          arguments: {
            name: 'EMA Cross v1',
            source: '//@version=6\nstrategy("EMA Cross", overlay=true)',
            description: 'Validated on XAUUSD H1',
          },
        }),
      );
      assert.equal(saved.strategyId, 'strat_01');
      assert.equal(saved.revision, 1);

      // 7. place_paper_order
      const paperOrder = parseToolJson(
        await mcp.request('tools/call', {
          name: 'place_paper_order',
          arguments: {
            requestId: 'req-paper-001',
            action: 'place',
            symbol: 'XAUUSD',
            side: 'BUY',
            kind: 'MARKET',
            quantity: 0.25,
            stopLoss: 2630.0,
            takeProfit: 2665.0,
          },
        }),
      );
      assert.equal(paperOrder.status, 'filled');
      assert.equal(paperOrder.position.symbol, 'XAUUSD');

      // 8. get_portfolio_summary (verifies paper order persisted in mock broker)
      const portfolio = parseToolJson(
        await mcp.request('tools/call', { name: 'get_portfolio_summary', arguments: {} }),
      );
      assert.equal(portfolio.mode, 'paper');
      assert.equal(portfolio.paper.positions.length, 1);
      assert.equal(portfolio.paper.positions[0].ticket, paperOrder.ticket);

      // 9. propose_portfolio_adjustment (close_partial + update_copy_route)
      const adjProposal = parseToolJson(
        await mcp.request('tools/call', {
          name: 'propose_portfolio_adjustment',
          arguments: {
            title: 'Trim XAUUSD and reduce copy sizing',
            rationale: '1R reached; reduce risk exposure',
            targetAccount: 'paper',
            changes: [
              {
                action: 'close_partial',
                symbol: 'XAUUSD',
                ticket: paperOrder.ticket,
                quantity: 0.1,
                stopLoss: 2642.5,
                note: 'Trim 40% and move SL to BE',
              },
              {
                action: 'update_copy_route',
                sourceInstanceId: 'default',
                targetInstanceIds: ['acc1', 'acc2'],
                lotMultiplier: 0.5,
                enabled: true,
                note: 'Reduce copy sizing to 0.5x',
              },
            ],
          },
        }),
      );
      assert.equal(adjProposal.kind, 'portfolio_adjustment');
      assert.equal(adjProposal.status, 'pending');
      assert.equal(adjProposal.payload.changes.length, 2);

      // 10. propose_live_order
      const liveProposal = parseToolJson(
        await mcp.request('tools/call', {
          name: 'propose_live_order',
          arguments: {
            title: 'Buy 0.20 XAUUSD on H1 OB retest',
            rationale: 'Verified bullish OB fact_ob_12',
            targetInstanceId: 'default',
            symbol: 'XAUUSD',
            side: 'BUY',
            orderKind: 'LIMIT',
            quantity: 0.2,
            price: 2642.5,
            stopLoss: 2634.0,
            takeProfit: 2665.0,
          },
        }),
      );
      assert.equal(liveProposal.kind, 'live_order');
      assert.equal(liveProposal.status, 'pending');
      assert.equal(liveProposal.payload.symbol, 'XAUUSD');

      // 11. get_proposal_status
      const statusCheck = parseToolJson(
        await mcp.request('tools/call', {
          name: 'get_proposal_status',
          arguments: { proposalId: liveProposal.id },
        }),
      );
      assert.equal(statusCheck.id, liveProposal.id);
      assert.equal(statusCheck.status, 'pending');
      assert.equal(statusCheck.riskCheck.passed, true);

      // 12. run_walk_forward
      const wf = parseToolJson(
        await mcp.request('tools/call', {
          name: 'run_walk_forward',
          arguments: {
            symbol: 'XAUUSD',
            timeframe: '1h',
            limit: 120,
            numWindows: 4,
            trainRatio: 0.7,
            strategy: 'ema_crossover',
          },
        }),
      );
      assert.equal(wf.numWindows, 4);
      assert.equal(wf.overfitRisk.level, 'LOW');

      // 13. run_monte_carlo
      const mc = parseToolJson(
        await mcp.request('tools/call', {
          name: 'run_monte_carlo',
          arguments: {
            tradePnls: [250, -120, 310, -80, 190],
            initialCapital: 50000,
            simulations: 500,
            seed: 42,
          },
        }),
      );
      assert.equal(mc.simulations, 500);
      assert.equal(mc.tradeCount, 5);
      assert.equal(mc.p95DrawdownPct, 7.1);

      // 14. run_param_sweep
      const sweep = parseToolJson(
        await mcp.request('tools/call', {
          name: 'run_param_sweep',
          arguments: {
            strategy: 'ema_crossover',
            symbol: 'XAUUSD',
            timeframe: '1h',
            paramGrid: { fast: [5, 8], slow: [15, 20] },
            maxCombinations: 20,
            timeoutSec: 5,
          },
        }),
      );
      assert.equal(sweep.evaluatedCount, 4);
      assert.deepEqual(sweep.bestParams, { fast: 5, slow: 15 });
      assert.equal(sweep.timedOut, false);

      // 15. get_portfolio_history
      const pfHist = parseToolJson(
        await mcp.request('tools/call', {
          name: 'get_portfolio_history',
          arguments: { accountKey: 'binance:main', limit: 25 },
        }),
      );
      assert.equal(pfHist.count, 1);
      assert.equal(pfHist.snapshots[0].accountKey, 'binance:main');

      // 16. get_economic_calendar with optional kind & symbol
      const calTool = tools.find((t) => t.name === 'get_economic_calendar');
      assert.ok(calTool.inputSchema.properties.kind, 'get_economic_calendar should expose kind');
      assert.ok(calTool.inputSchema.properties.symbol, 'get_economic_calendar should expose symbol');

      const macroCal = parseToolJson(
        await mcp.request('tools/call', {
          name: 'get_economic_calendar',
          arguments: { hoursAhead: 24, impact: 'HIGH', kind: 'macro', symbol: 'XAUUSD' },
        }),
      );
      assert.equal(macroCal.kind, 'macro');
      assert.equal(macroCal.symbol, 'XAUUSD');
      assert.equal(macroCal.count, 1);
      assert.equal(macroCal.events[0].eventId, 'ev_cpi_usd');

      const corpCal = parseToolJson(
        await mcp.request('tools/call', {
          name: 'get_economic_calendar',
          arguments: { hoursAhead: 48, impact: 'HIGH', kind: 'corporate', symbol: 'alpaca:stock:AAPL' },
        }),
      );
      assert.equal(corpCal.kind, 'corporate');
      assert.equal(corpCal.symbol, 'alpaca:stock:AAPL');
      assert.equal(corpCal.count, 1);
      assert.equal(corpCal.events[0].eventId, 'ev_aapl_earn');

      // Ensure FULL_TOKEN never appeared anywhere in stdout or stderr
      assert.equal(mcp.getRawStdout().includes(FULL_TOKEN), false);
      assert.equal(mcp.getStderr().includes(FULL_TOKEN), false);
    } finally {
      await mcp.close();
    }
  });

  it('supports Content-Length framing and returns JSON-RPC errors for unknown method and malformed JSON', async () => {
    const mcp = spawnMcpClient({ apiUrl, token: FULL_TOKEN, framing: 'content-length' });
    try {
      const initRes = await mcp.request('initialize', {});
      assert.equal(initRes.result.serverInfo.name, 'zonetrading-mcp');

      const unknownRes = await mcp.request('nonexistent/method', {});
      assert.equal(unknownRes.error.code, -32601);

      const parseErrRes = await mcp.sendMalformedJson('{bad json');
      assert.equal(parseErrRes.error.code, -32700);
    } finally {
      await mcp.close();
    }
  });

  it('formats 401 revoked token error cleanly and NEVER leaks the bearer token', async () => {
    const mcp = spawnMcpClient({ apiUrl, token: REVOKED_TOKEN, framing: 'newline' });
    try {
      await mcp.request('initialize', {});
      const res = await mcp.request('tools/call', { name: 'whoami', arguments: {} });
      assert.equal(res.result.isError, true);
      const text = res.result.content[0].text;
      assert.match(text, /401 agent_token_revoked/);
      assert.match(text, /tokrev000003/);
      assert.equal(text.includes(REVOKED_TOKEN), false, 'Full revoked token leaked in error');
      assert.equal(
        text.includes('SUPERSECRETVALUE_REV_7777'),
        false,
        'Secret suffix leaked in error',
      );
      assert.equal(mcp.getRawStdout().includes(REVOKED_TOKEN), false);
      assert.equal(mcp.getStderr().includes(REVOKED_TOKEN), false);
    } finally {
      await mcp.close();
    }
  });

  it('formats 403 missing scope error with required/granted scopes and NEVER leaks the bearer token', async () => {
    const mcp = spawnMcpClient({ apiUrl, token: LIMITED_TOKEN, framing: 'newline' });
    try {
      await mcp.request('initialize', {});
      const res = await mcp.request('tools/call', {
        name: 'place_paper_order',
        arguments: {
          requestId: 'req-unauth-1',
          action: 'place',
          symbol: 'XAUUSD',
          side: 'BUY',
          quantity: 0.1,
          stopLoss: 2600,
        },
      });
      assert.equal(res.result.isError, true);
      const text = res.result.content[0].text;
      assert.match(text, /403 agent_scope_required/);
      assert.match(text, /trade:paper/);
      assert.match(text, /read:market/);
      assert.equal(text.includes(LIMITED_TOKEN), false, 'Full limited token leaked in error');
      assert.equal(
        text.includes('SUPERSECRETVALUE_LIM_8888'),
        false,
        'Secret suffix leaked in error',
      );
    } finally {
      await mcp.close();
    }
  });

  it('formats 422 risk rejection with violation details and NEVER leaks the bearer token', async () => {
    const mcp = spawnMcpClient({ apiUrl, token: FULL_TOKEN, framing: 'newline' });
    try {
      await mcp.request('initialize', {});
      const res = await mcp.request('tools/call', {
        name: 'propose_live_order',
        arguments: {
          title: 'Oversized XAUUSD without SL',
          rationale: 'Testing risk gate rejection formatting',
          symbol: 'XAUUSD',
          side: 'BUY',
          orderKind: 'MARKET',
          quantity: 5.0,
        },
      });
      assert.equal(res.result.isError, true);
      const text = res.result.content[0].text;
      assert.match(text, /422 agent_risk_rejected/);
      assert.match(text, /max_lot_exceeded/);
      assert.match(text, /stop_loss_required/);
      assert.equal(text.includes(FULL_TOKEN), false, 'Full token leaked in risk error');
      assert.equal(
        text.includes('SUPERSECRETVALUE_FULL_9999'),
        false,
        'Secret suffix leaked in risk error',
      );
    } finally {
      await mcp.close();
    }
  });
});
