/**
 * MCP Tool definitions and REST dispatchers for all 15 ZoneTradingApp tools
 * (11 core tools + 4 quant & portfolio history tools).
 */

const PINE_BARS_SCHEMA = {
  type: 'object',
  description: 'OHLCV arrays in PineBars format (all timestamps in UTC epoch seconds).',
  properties: {
    t: {
      type: 'array',
      items: { type: 'integer' },
      description: 'Strictly ascending UTC epoch timestamps in seconds.',
    },
    o: { type: 'array', items: { type: 'number' }, description: 'Open prices.' },
    h: { type: 'array', items: { type: 'number' }, description: 'High prices.' },
    l: { type: 'array', items: { type: 'number' }, description: 'Low prices.' },
    c: { type: 'array', items: { type: 'number' }, description: 'Close prices.' },
    v: { type: 'array', items: { type: 'number' }, description: 'Volumes.' },
  },
  required: ['t', 'o', 'h', 'l', 'c', 'v'],
  additionalProperties: false,
};

function requireNonEmptyString(args, fieldName) {
  const value = args?.[fieldName];
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`Invalid arguments: '${fieldName}' must be a non-empty string.`);
  }
  return value.trim();
}

function requirePositiveNumber(args, fieldName) {
  const value = args?.[fieldName];
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`Invalid arguments: '${fieldName}' must be a finite positive number.`);
  }
  return value;
}

function pickDefined(source, keys) {
  const out = {};
  if (!source || typeof source !== 'object') {
    return out;
  }
  for (const key of keys) {
    if (source[key] !== undefined) {
      out[key] = source[key];
    }
  }
  return out;
}

/**
 * All 15 ZoneTradingApp MCP tools.
 * Each entry has `{ name, description, inputSchema, execute(client, args) }`.
 */
export const TOOL_DEFINITIONS = [
  {
    name: 'whoami',
    description:
      'Inspect the authenticated Agent Token identity, granted scopes, expiration, trading mode, live execution permission, and available MT5 trade instances. Requires any valid Agent Token.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    async execute(client) {
      return client.request('GET', '/api/agent/whoami');
    },
  },
  {
    name: 'get_candles',
    description:
      'Fetch historical OHLCV candles for a symbol and timeframe in PineBars format (UTC epoch seconds). Requires scope: read:market.',
    inputSchema: {
      type: 'object',
      properties: {
        symbol: {
          type: 'string',
          description: 'Trading symbol (e.g. XAUUSD, BTCUSDT, EURUSD).',
        },
        timeframe: {
          type: 'string',
          description: 'Chart timeframe (e.g. 1m, 5m, 15m, 1h, 4h, 1d).',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50000,
          description: 'Optional maximum number of candles to return.',
        },
        before: {
          type: 'integer',
          description: 'Optional UTC epoch seconds cursor; return candles before this timestamp.',
        },
      },
      required: ['symbol', 'timeframe'],
      additionalProperties: false,
    },
    async execute(client, args) {
      const symbol = requireNonEmptyString(args, 'symbol');
      const timeframe = requireNonEmptyString(args, 'timeframe');
      return client.request('GET', '/api/agent/candles', {
        query: {
          symbol,
          timeframe,
          ...pickDefined(args, ['limit', 'before']),
        },
      });
    },
  },
  {
    name: 'get_verified_market_facts',
    description:
      'Compute deterministic market structure facts (BOS/CHoCH, Order Blocks, FVGs, liquidity) via the headless analyzer and verify them server-side against candle data. Requires scope: read:market.',
    inputSchema: {
      type: 'object',
      properties: {
        symbol: {
          type: 'string',
          description: 'Trading symbol (e.g. XAUUSD, BTCUSDT).',
        },
        timeframe: {
          type: 'string',
          description: 'Chart timeframe (e.g. 15m, 1h, 4h).',
        },
        limit: {
          type: 'integer',
          minimum: 10,
          maximum: 5000,
          description: 'Optional number of historical candles to analyze.',
        },
        paneId: {
          type: 'string',
          description: 'Optional logical chart pane identifier (default: pane-1).',
        },
      },
      required: ['symbol', 'timeframe'],
      additionalProperties: false,
    },
    async execute(client, args) {
      const symbol = requireNonEmptyString(args, 'symbol');
      const timeframe = requireNonEmptyString(args, 'timeframe');
      return client.request('POST', '/api/agent/market-facts', {
        body: {
          symbol,
          timeframe,
          ...pickDefined(args, ['limit', 'paneId']),
        },
      });
    },
  },
  {
    name: 'validate_pine',
    description:
      'Compile and run a bounded validation pass on a Pine Script v6 indicator or strategy without full backtest metrics. Requires scope: run:backtest.',
    inputSchema: {
      type: 'object',
      properties: {
        source: {
          type: 'string',
          description: 'Full Pine Script source code.',
        },
        symbol: {
          type: 'string',
          description: 'Optional symbol used to fetch sample bars if bars are omitted.',
        },
        timeframe: {
          type: 'string',
          description: 'Optional timeframe used to fetch sample bars if bars are omitted.',
        },
        bars: PINE_BARS_SCHEMA,
      },
      required: ['source'],
      additionalProperties: false,
    },
    async execute(client, args) {
      const source = requireNonEmptyString(args, 'source');
      return client.request('POST', '/api/agent/pine/validate', {
        body: {
          source,
          ...pickDefined(args, ['symbol', 'timeframe', 'bars']),
        },
      });
    },
  },
  {
    name: 'run_backtest',
    description:
      'Execute a headless Pine Script strategy backtest with zero numeric drift vs the browser engine and return trades, openTrades, equityCurve (UTC epoch seconds), and performance metrics. Requires scope: run:backtest.',
    inputSchema: {
      type: 'object',
      properties: {
        source: {
          type: 'string',
          description: 'Full Pine Script strategy source code.',
        },
        symbol: {
          type: 'string',
          description: 'Optional symbol to fetch historical candles for (when bars are omitted).',
        },
        timeframe: {
          type: 'string',
          description: 'Optional timeframe to fetch historical candles for (when bars are omitted).',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50000,
          description: 'Optional candle count limit when fetching bars by symbol/timeframe.',
        },
        bars: PINE_BARS_SCHEMA,
        inputs: {
          type: 'object',
          description: 'Optional map of Pine input overrides.',
          additionalProperties: true,
        },
        capital: {
          type: 'number',
          exclusiveMinimum: 0,
          description: 'Optional initial capital override.',
        },
        commission: {
          type: 'object',
          description: 'Optional commission override.',
          properties: {
            type: {
              type: 'string',
              enum: ['percent', 'cash_per_contract', 'cash_per_order'],
            },
            value: { type: 'number', minimum: 0 },
          },
          required: ['type', 'value'],
          additionalProperties: false,
        },
        slippage: {
          type: 'number',
          minimum: 0,
          description: 'Optional slippage in ticks.',
        },
        timeoutMs: {
          type: 'integer',
          minimum: 500,
          maximum: 30000,
          description: 'Optional wall-clock timeout in milliseconds (default 10000, clamped 500..30000).',
        },
      },
      required: ['source'],
      additionalProperties: false,
    },
    async execute(client, args) {
      const source = requireNonEmptyString(args, 'source');
      return client.request('POST', '/api/agent/backtest', {
        body: {
          source,
          ...pickDefined(args, [
            'symbol',
            'timeframe',
            'limit',
            'bars',
            'inputs',
            'capital',
            'commission',
            'slippage',
            'timeoutMs',
          ]),
        },
      });
    },
  },
  {
    name: 'save_strategy_to_workspace',
    description:
      'Save or update a Pine Script strategy inside the authenticated user workspace. Requires scope: write:workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        workspaceId: {
          type: 'string',
          description: 'Optional target workspace ID (uses active/default workspace if omitted).',
        },
        name: {
          type: 'string',
          description: 'Strategy display name.',
        },
        source: {
          type: 'string',
          description: 'Pine Script source code to persist.',
        },
        inputs: {
          type: 'object',
          description: 'Optional saved default strategy inputs.',
          additionalProperties: true,
        },
        description: {
          type: 'string',
          description: 'Optional human-readable strategy summary or notes.',
        },
      },
      required: ['name', 'source'],
      additionalProperties: false,
    },
    async execute(client, args) {
      const name = requireNonEmptyString(args, 'name');
      const source = requireNonEmptyString(args, 'source');
      return client.request('POST', '/api/agent/workspace/strategies', {
        body: {
          name,
          source,
          ...pickDefined(args, ['workspaceId', 'inputs', 'description']),
        },
      });
    },
  },
  {
    name: 'place_paper_order',
    description:
      'Place, modify, close, or cancel an order in the user Paper Broker book (never touches live MT5). Subject to server-side Risk Policy enforcement. Requires scope: trade:paper.',
    inputSchema: {
      type: 'object',
      properties: {
        requestId: {
          type: 'string',
          minLength: 8,
          maxLength: 80,
          description: 'Client-generated idempotency key for this paper order request.',
        },
        action: {
          type: 'string',
          enum: ['place', 'modify', 'close', 'cancel'],
          description: 'Paper broker action to execute.',
        },
        symbol: {
          type: 'string',
          description: 'Trading symbol (required for place).',
        },
        side: {
          type: 'string',
          enum: ['BUY', 'SELL'],
          description: 'Order direction (required for place).',
        },
        kind: {
          type: 'string',
          enum: ['MARKET', 'LIMIT', 'STOP'],
          description: 'Order type (default MARKET for place).',
        },
        quantity: {
          type: 'number',
          exclusiveMinimum: 0,
          description: 'Order volume/lots (required for place or partial close).',
        },
        price: {
          type: 'number',
          description: 'Limit/stop entry price (optional for MARKET orders).',
        },
        stopLoss: {
          type: 'number',
          description: 'Stop-loss price level.',
        },
        takeProfit: {
          type: 'number',
          description: 'Take-profit price level.',
        },
        ticket: {
          type: 'string',
          description: 'Existing position or order ticket ID (required for modify, close, cancel).',
        },
      },
      required: ['requestId', 'action'],
      additionalProperties: false,
    },
    async execute(client, args) {
      const requestId = requireNonEmptyString(args, 'requestId');
      const action = requireNonEmptyString(args, 'action');
      return client.request('POST', '/api/agent/paper/orders', {
        body: {
          requestId,
          action,
          ...pickDefined(args, [
            'symbol',
            'side',
            'kind',
            'quantity',
            'price',
            'stopLoss',
            'takeProfit',
            'ticket',
          ]),
        },
      });
    },
  },
  {
    name: 'get_portfolio_summary',
    description:
      'Retrieve current paper broker balance/equity/positions/orders, connected live account summaries, active Risk Policy, and pending proposals count. Requires scope: read:portfolio.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    async execute(client) {
      return client.request('GET', '/api/agent/portfolio/summary');
    },
  },
  {
    name: 'propose_portfolio_adjustment',
    description:
      'Submit a pending portfolio adjustment proposal for human approval (supports close_partial, close_full, modify_sl_tp, cancel_order, update_copy_route). Evaluated against Risk Policy before creation. Requires scope: propose:live.',
    inputSchema: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: 'Short human-readable title for the proposal.',
        },
        rationale: {
          type: 'string',
          description: 'Clear justification citing market facts, risk, or portfolio state.',
        },
        targetAccount: {
          type: 'string',
          description: 'Target account identifier (e.g. paper, default, or MT5 instance ID).',
        },
        changes: {
          type: 'array',
          minItems: 1,
          description: 'Ordered list of portfolio adjustment operations to propose.',
          items: {
            type: 'object',
            properties: {
              action: {
                type: 'string',
                enum: [
                  'close_partial',
                  'close_full',
                  'modify_sl_tp',
                  'cancel_order',
                  'update_copy_route',
                ],
                description: 'Adjustment operation type.',
              },
              symbol: { type: 'string', description: 'Trading symbol (for position/order changes).' },
              ticket: { type: 'string', description: 'Position or order ticket ID.' },
              quantity: {
                type: 'number',
                exclusiveMinimum: 0,
                description: 'Lot quantity for close_partial.',
              },
              stopLoss: { type: 'number', description: 'Updated stop-loss price.' },
              takeProfit: { type: 'number', description: 'Updated take-profit price.' },
              sourceInstanceId: {
                type: 'string',
                description: 'Source instance ID (for update_copy_route).',
              },
              targetInstanceIds: {
                type: 'array',
                items: { type: 'string' },
                description: 'Target instance IDs (for update_copy_route).',
              },
              lotMultiplier: {
                type: 'number',
                exclusiveMinimum: 0,
                description: 'Copy-trading lot multiplier (for update_copy_route).',
              },
              enabled: {
                type: 'boolean',
                description: 'Enable/disable copy route (for update_copy_route).',
              },
              note: { type: 'string', description: 'Optional per-change explanation.' },
            },
            required: ['action'],
            additionalProperties: false,
          },
        },
        expiresInMinutes: {
          type: 'integer',
          minimum: 1,
          maximum: 1440,
          description: 'Optional proposal expiry in minutes (default 15, max 1440).',
        },
      },
      required: ['title', 'rationale', 'changes'],
      additionalProperties: false,
    },
    async execute(client, args) {
      const title = requireNonEmptyString(args, 'title');
      const rationale = requireNonEmptyString(args, 'rationale');
      if (!Array.isArray(args?.changes) || args.changes.length === 0) {
        throw new Error("Invalid arguments: 'changes' must be a non-empty array.");
      }
      const payload = {
        targetAccount:
          typeof args.targetAccount === 'string' && args.targetAccount.trim()
            ? args.targetAccount.trim()
            : 'paper',
        changes: args.changes,
      };
      return client.request('POST', '/api/agent/proposals', {
        body: {
          kind: 'portfolio_adjustment',
          title,
          rationale,
          payload,
          ...pickDefined(args, ['expiresInMinutes']),
        },
      });
    },
  },
  {
    name: 'propose_live_order',
    description:
      'Submit a pending live order proposal for explicit human approval (agents never execute live MT5 orders directly). Evaluated against Risk Policy before creation. Requires scope: propose:live.',
    inputSchema: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: 'Short human-readable title for the live order proposal.',
        },
        rationale: {
          type: 'string',
          description: 'Trading thesis citing verified market facts or backtest evidence.',
        },
        targetInstanceId: {
          type: 'string',
          description: 'Target MT5 instance ID (default: "default").',
        },
        symbol: {
          type: 'string',
          description: 'Trading symbol (e.g. XAUUSD).',
        },
        side: {
          type: 'string',
          enum: ['BUY', 'SELL'],
          description: 'Order direction.',
        },
        orderKind: {
          type: 'string',
          enum: ['MARKET', 'LIMIT', 'STOP'],
          description: 'Order type.',
        },
        quantity: {
          type: 'number',
          exclusiveMinimum: 0,
          description: 'Order volume/lots.',
        },
        price: {
          type: 'number',
          description: 'Entry price for LIMIT or STOP orders.',
        },
        stopLoss: {
          type: 'number',
          description: 'Stop-loss price (required when Risk Policy require_sl is true).',
        },
        takeProfit: {
          type: 'number',
          description: 'Optional take-profit price.',
        },
        expiresInMinutes: {
          type: 'integer',
          minimum: 1,
          maximum: 1440,
          description: 'Optional proposal expiry in minutes (default 15, max 1440).',
        },
      },
      required: ['title', 'rationale', 'symbol', 'side', 'orderKind', 'quantity'],
      additionalProperties: false,
    },
    async execute(client, args) {
      const title = requireNonEmptyString(args, 'title');
      const rationale = requireNonEmptyString(args, 'rationale');
      const symbol = requireNonEmptyString(args, 'symbol');
      const side = requireNonEmptyString(args, 'side');
      const orderKind = requireNonEmptyString(args, 'orderKind');
      const quantity = requirePositiveNumber(args, 'quantity');
      const targetInstanceId =
        typeof args.targetInstanceId === 'string' && args.targetInstanceId.trim()
          ? args.targetInstanceId.trim()
          : 'default';

      const payload = {
        targetInstanceId,
        symbol,
        side,
        orderKind,
        quantity,
        ...pickDefined(args, ['price', 'stopLoss', 'takeProfit']),
      };

      return client.request('POST', '/api/agent/proposals', {
        body: {
          kind: 'live_order',
          title,
          rationale,
          payload,
          ...pickDefined(args, ['expiresInMinutes']),
        },
      });
    },
  },
  {
    name: 'get_proposal_status',
    description:
      'Fetch the current status (pending, approved, rejected, expired), Risk Gate results, decision metadata, and execution result of a Proposal. Requires scope: read:portfolio or propose:live.',
    inputSchema: {
      type: 'object',
      properties: {
        proposalId: {
          type: 'string',
          description: 'Proposal identifier (e.g. prop_0194f...).',
        },
      },
      required: ['proposalId'],
      additionalProperties: false,
    },
    async execute(client, args) {
      const proposalId = requireNonEmptyString(args, 'proposalId');
      return client.request('GET', `/api/agent/proposals/${encodeURIComponent(proposalId)}`);
    },
  },
  {
    name: 'run_walk_forward',
    description:
      'Run rolling walk-forward validation windows and assess overfitting risk (LOW/MEDIUM/HIGH) on provided bars or fetched symbol/timeframe candles. Requires scope: run:backtest.',
    inputSchema: {
      type: 'object',
      properties: {
        symbol: {
          type: 'string',
          description: 'Optional trading symbol to fetch historical candles for (when bars are omitted).',
        },
        timeframe: {
          type: 'string',
          description: 'Optional timeframe (default: 1h).',
        },
        limit: {
          type: 'integer',
          minimum: 10,
          maximum: 50000,
          description: 'Optional candle count limit when fetching by symbol/timeframe.',
        },
        bars: PINE_BARS_SCHEMA,
        numWindows: {
          type: 'integer',
          minimum: 1,
          maximum: 20,
          description: 'Number of rolling walk-forward windows (default: 4).',
        },
        trainRatio: {
          type: 'number',
          exclusiveMinimum: 0,
          exclusiveMaximum: 1,
          description: 'In-sample training fraction per window (default: 0.7).',
        },
        minTrades: {
          type: 'integer',
          minimum: 1,
          maximum: 10000,
          description: 'Minimum trades threshold for overfit assessment (default: 30).',
        },
        strategy: {
          type: 'string',
          enum: ['ema_crossover', 'rsi_reversion'],
          description: 'Built-in deterministic strategy evaluator when explicit metrics/PnLs are omitted.',
        },
        strategyParams: {
          type: 'object',
          description: 'Optional parameters for the built-in strategy evaluator.',
          additionalProperties: true,
        },
        inSampleMetrics: {
          type: 'object',
          description: 'Optional pre-computed in-sample metrics for overfit risk assessment.',
          additionalProperties: true,
        },
        outOfSampleMetrics: {
          type: 'object',
          description: 'Optional pre-computed out-of-sample metrics for overfit risk assessment.',
          additionalProperties: true,
        },
        windowTradePnls: {
          type: 'array',
          description: 'Optional per-window trade PnL arrays ({ trainPnls, testPnls }).',
          items: {
            type: 'object',
            additionalProperties: true,
          },
        },
        initialCapital: {
          type: 'number',
          exclusiveMinimum: 0,
          description: 'Initial capital for performance metrics (default: 100000).',
        },
      },
      additionalProperties: false,
    },
    async execute(client, args) {
      return client.request('POST', '/api/agent/quant/walk-forward', {
        body: pickDefined(args, [
          'symbol',
          'timeframe',
          'limit',
          'bars',
          'numWindows',
          'trainRatio',
          'minTrades',
          'strategy',
          'strategyParams',
          'inSampleMetrics',
          'outOfSampleMetrics',
          'windowTradePnls',
          'initialCapital',
        ]),
      });
    },
  },
  {
    name: 'get_symbol_spec_and_quote',
    description:
      'Fetch live/paper symbol quote (bid/ask/spread) and contract specification (tickSize, contractSize, minLot, lotStep, stopsLevel). Requires scope: read:market.',
    inputSchema: {
      type: 'object',
      properties: {
        symbol: { type: 'string', description: 'Canonical symbol (e.g. XAUUSD, binance:BTCUSDT).' },
      },
      required: ['symbol'],
      additionalProperties: false,
    },
    async execute(client, args) {
      const symbol = requireNonEmptyString(args, 'symbol');
      return client.request('GET', '/api/agent/symbol-spec', { query: { symbol } });
    },
  },
  {
    name: 'get_trade_history_and_daily_stats',
    description:
      'Fetch recent closed trade history, daily realized PnL, dailyDrawdownPct, and recent winrate. Requires scope: read:portfolio.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Max trades to return (default 50).' },
      },
      additionalProperties: false,
    },
    async execute(client, args) {
      return client.request('GET', '/api/agent/trade-history', { query: pickDefined(args, ['limit']) });
    },
  },
  {
    name: 'get_economic_calendar',
    description:
      'Fetch upcoming macro, corporate, and news economic calendar events. Requires scope: read:market.',
    inputSchema: {
      type: 'object',
      properties: {
        hoursAhead: { type: 'integer', minimum: 1, maximum: 168, description: 'Lookahead window in hours (default 24).' },
        impact: { type: 'string', description: 'Impact filter (High, Medium, Low, all).' },
        currency: { type: 'string', description: 'Optional currency filter (e.g. USD, EUR).' },
        kind: {
          type: 'string',
          enum: ['macro', 'corporate', 'news', 'all'],
          description: 'Optional event kind filter (macro, corporate, news, all).',
        },
        symbol: {
          type: 'string',
          description: 'Optional trading symbol filter (e.g. XAUUSD, dnse:stock:VNM, alpaca:stock:AAPL).',
        },
      },
      additionalProperties: false,
    },
    async execute(client, args) {
      return client.request('GET', '/api/agent/economic-calendar', {
        query: pickDefined(args, ['hoursAhead', 'impact', 'currency', 'kind', 'symbol']),
      });
    },
  },
  {
    name: 'get_orderflow_snapshot',
    description:
      'Fetch order-flow footprint delta and liquidity heatmap summary for a symbol. Requires scope: read:market.',
    inputSchema: {
      type: 'object',
      properties: {
        symbol: { type: 'string', description: 'Canonical symbol (e.g. XAUUSD, binance:BTCUSDT).' },
        timeframe: { type: 'string', description: 'Timeframe (default 15m).' },
      },
      required: ['symbol'],
      additionalProperties: false,
    },
    async execute(client, args) {
      const symbol = requireNonEmptyString(args, 'symbol');
      return client.request('GET', '/api/agent/orderflow-snapshot', {
        query: { symbol, ...pickDefined(args, ['timeframe']) },
      });
    },
  },
  {
    name: 'write_trade_journal',
    description:
      'Append a structured trade rationale entry to the user trade journal tagged with actor_type=agent. Requires scope: write:workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        symbol: { type: 'string', description: 'Instrument symbol.' },
        side: { type: 'string', enum: ['BUY', 'SELL'], description: 'Trade direction.' },
        rationale: { type: 'string', description: 'Structured trade rationale and setup notes.' },
        accountId: { type: 'string', description: 'Account ID (default paper).' },
        timeframe: { type: 'string', description: 'Chart timeframe.' },
        entryPrice: { type: 'number', description: 'Optional entry price.' },
        exitPrice: { type: 'number', description: 'Optional exit price.' },
        pnl: { type: 'number', description: 'Optional realized PnL.' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Optional tags.' },
      },
      required: ['symbol', 'side', 'rationale'],
      additionalProperties: false,
    },
    async execute(client, args) {
      const symbol = requireNonEmptyString(args, 'symbol');
      const side = requireNonEmptyString(args, 'side');
      const rationale = requireNonEmptyString(args, 'rationale');
      return client.request('POST', '/api/agent/journal', {
        body: {
          symbol,
          side,
          rationale,
          ...pickDefined(args, ['accountId', 'timeframe', 'entryPrice', 'exitPrice', 'pnl', 'tags']),
        },
      });
    },
  },
  {
    name: 'run_backtest_async',
    description:
      'Submit a Pine Script backtest to the bounded async worker pool with SHA-256 content-hash caching. Returns jobId immediately (<50ms). Requires scope: run:backtest.',
    inputSchema: {
      type: 'object',
      properties: {
        source: { type: 'string', description: 'Pine Script v6 strategy source.' },
        symbol: { type: 'string', description: 'Optional symbol to fetch bars for.' },
        timeframe: { type: 'string', description: 'Timeframe (default 1h).' },
        limit: { type: 'integer', minimum: 10, maximum: 50000 },
        bars: { type: 'object', additionalProperties: true },
        inputs: { type: 'object', additionalProperties: true },
        capital: { type: 'number', minimum: 1 },
        timeoutMs: { type: 'integer', minimum: 500, maximum: 30000 },
      },
      required: ['source'],
      additionalProperties: false,
    },
    async execute(client, args) {
      const source = requireNonEmptyString(args, 'source');
      return client.request('POST', '/api/agent/jobs/backtest', {
        body: {
          source,
          ...pickDefined(args, ['symbol', 'timeframe', 'limit', 'bars', 'inputs', 'capital', 'timeoutMs']),
        },
      });
    },
  },
  {
    name: 'get_backtest_job_status',
    description:
      'Poll the status and result of an async backtest job by jobId. Requires scope: run:backtest.',
    inputSchema: {
      type: 'object',
      properties: {
        jobId: { type: 'string', description: 'Job ID returned by run_backtest_async.' },
      },
      required: ['jobId'],
      additionalProperties: false,
    },
    async execute(client, args) {
      const jobId = requireNonEmptyString(args, 'jobId');
      return client.request('GET', `/api/agent/jobs/${encodeURIComponent(jobId)}`);
    },
  },

  // 19. list_strategies
  {
    name: 'list_strategies',
    description: 'List registered strategies from the Strategy Registry with optional status/symbol/engine filters.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', description: 'Optional lifecycle status filter.' },
        symbol: { type: 'string', description: 'Optional symbol filter.' },
        engine: { type: 'string', description: 'Optional engine filter (pine | python_sdk).' },
        limit: { type: 'integer', minimum: 1, maximum: 200, default: 50 },
      },
      additionalProperties: false,
    },
    async execute(client, args) {
      const params = new URLSearchParams();
      if (args?.status) params.set('status', String(args.status));
      if (args?.symbol) params.set('symbol', String(args.symbol));
      if (args?.engine) params.set('engine', String(args.engine));
      if (args?.limit) params.set('limit', String(args.limit));
      const qs = params.toString();
      return client.request('GET', `/api/strategies${qs ? `?${qs}` : ''}`);
    },
  },

  // 13. get_strategy_orders
  {
    name: 'get_strategy_orders',
    description: 'Fetch strategy-attributed order history for a given strategyId.',
    inputSchema: {
      type: 'object',
      properties: {
        strategyId: { type: 'string', description: 'Strategy identifier (str_...).' },
        tradeMode: { type: 'string', enum: ['REAL', 'DEMO', 'PAPER'] },
        status: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 500, default: 100 },
      },
      required: ['strategyId'],
      additionalProperties: false,
    },
    async execute(client, args) {
      const strategyId = requireNonEmptyString(args, 'strategyId');
      const params = new URLSearchParams();
      if (args?.tradeMode) params.set('tradeMode', String(args.tradeMode));
      if (args?.status) params.set('status', String(args.status));
      if (args?.limit) params.set('limit', String(args.limit));
      const qs = params.toString();
      return client.request(
        'GET',
        `/api/strategies/${encodeURIComponent(strategyId)}/orders${qs ? `?${qs}` : ''}`,
      );
    },
  },

  // 14. run_multi_asset_backtest
  {
    name: 'run_multi_asset_backtest',
    description: 'Run a multi-asset portfolio backtest via zonetrading_sdk MultiAssetBacktester and optionally persist to backtest_runs.',
    inputSchema: {
      type: 'object',
      properties: {
        barsBySymbol: { type: 'object', description: 'Map of symbol -> array of OHLCV bar objects.' },
        initialCapital: { type: 'number', default: 100000 },
        timeframe: { type: 'string', default: '1d' },
        strategyId: { type: 'string' },
        strategyVersionId: { type: 'string' },
      },
      required: ['barsBySymbol'],
      additionalProperties: false,
    },
    async execute(client, args) {
      return client.request('POST', '/api/agent/backtest/multi-asset', { body: args });
    },
  },

  // 15. get_portfolio_holdings
  {
    name: 'get_portfolio_holdings',
    description:
      'Fetch mark-to-market canonical holdings across connected brokers (Crypto Spot/Futures, VN-Stock, Forex/CFD, Cash) with optional filters. Requires scope: read:portfolio.',
    inputSchema: {
      type: 'object',
      properties: {
        providerId: {
          type: 'string',
          description: 'Optional broker provider ID filter (e.g. binance_spot, mt5, dnse).',
        },
        accountId: {
          type: 'string',
          description: 'Optional account ID filter.',
        },
        assetClass: {
          type: 'string',
          enum: ['crypto_spot', 'crypto_futures', 'vn_stock', 'forex_cfd', 'cash'],
          description: 'Optional asset class filter.',
        },
        tradeMode: {
          type: 'string',
          enum: ['REAL', 'DEMO', 'PAPER'],
          description: 'Optional trade mode filter.',
        },
        currency: {
          type: 'string',
          enum: ['USD', 'VND'],
          description: 'Reporting currency (default USD).',
        },
      },
      additionalProperties: false,
    },
    async execute(client, args) {
      return client.request('GET', '/api/portfolio/holdings', {
        query: pickDefined(args, [
          'providerId',
          'accountId',
          'assetClass',
          'tradeMode',
          'currency',
        ]),
      });
    },
  },
  {
    name: 'run_monte_carlo',
    description:
      'Run deterministic bootstrap Monte Carlo drawdown simulations on a list of realized trade PnLs (median, p95, p99, worst drawdown %). Requires scope: run:backtest.',
    inputSchema: {
      type: 'object',
      properties: {
        tradePnls: {
          type: 'array',
          minItems: 1,
          items: { type: 'number' },
          description: 'List of realized per-trade PnL values.',
        },
        initialCapital: {
          type: 'number',
          exclusiveMinimum: 0,
          description: 'Starting equity for drawdown computation (default: 100000).',
        },
        simulations: {
          type: 'integer',
          minimum: 1,
          maximum: 20000,
          description: 'Number of bootstrap permutations to run (default: 1000).',
        },
        seed: {
          type: 'integer',
          description: 'Deterministic PRNG seed (default: 42).',
        },
      },
      required: ['tradePnls'],
      additionalProperties: false,
    },
    async execute(client, args) {
      if (!Array.isArray(args?.tradePnls) || args.tradePnls.length === 0) {
        throw new Error("Invalid arguments: 'tradePnls' must be a non-empty array of numbers.");
      }
      return client.request('POST', '/api/agent/quant/monte-carlo', {
        body: {
          tradePnls: args.tradePnls,
          ...pickDefined(args, ['initialCapital', 'simulations', 'seed']),
        },
      });
    },
  },
  {
    name: 'run_param_sweep',
    description:
      'Run a bounded grid parameter sweep (maxCombinations <= 200, timeoutSec <= 15) with stability plateau detection over built-in deterministic strategies (ema_crossover, rsi_reversion). Requires scope: run:backtest.',
    inputSchema: {
      type: 'object',
      properties: {
        strategy: {
          type: 'string',
          enum: ['ema_crossover', 'rsi_reversion'],
          description: 'Built-in deterministic strategy to sweep (default: ema_crossover).',
        },
        paramGrid: {
          type: 'object',
          description: 'Map of parameter name to non-empty array of candidate values.',
          additionalProperties: {
            type: 'array',
            minItems: 1,
          },
        },
        symbol: {
          type: 'string',
          description: 'Optional symbol to fetch candles for (when bars are omitted).',
        },
        timeframe: {
          type: 'string',
          description: 'Optional timeframe (default: 1h).',
        },
        limit: {
          type: 'integer',
          minimum: 10,
          maximum: 50000,
          description: 'Optional candle count limit when fetching by symbol/timeframe.',
        },
        bars: PINE_BARS_SCHEMA,
        scoreKey: {
          type: 'string',
          description: 'Metric key to rank combinations by (default: sharpe).',
        },
        initialCapital: {
          type: 'number',
          exclusiveMinimum: 0,
          description: 'Initial capital for strategy evaluation (default: 100000).',
        },
        maxCombinations: {
          type: 'integer',
          minimum: 1,
          maximum: 200,
          description: 'Hard cap on evaluated parameter combinations (<= 200, default: 100).',
        },
        timeoutSec: {
          type: 'number',
          exclusiveMinimum: 0,
          maximum: 15,
          description: 'Hard wall-clock budget in seconds (<= 15.0, default: 10.0).',
        },
      },
      required: ['paramGrid'],
      additionalProperties: false,
    },
    async execute(client, args) {
      if (!args?.paramGrid || typeof args.paramGrid !== 'object' || Array.isArray(args.paramGrid)) {
        throw new Error("Invalid arguments: 'paramGrid' must be a non-empty object.");
      }
      return client.request('POST', '/api/agent/quant/param-sweep', {
        body: {
          paramGrid: args.paramGrid,
          ...pickDefined(args, [
            'strategy',
            'symbol',
            'timeframe',
            'limit',
            'bars',
            'scoreKey',
            'initialCapital',
            'maxCombinations',
            'timeoutSec',
          ]),
        },
      });
    },
  },
  {
    name: 'get_portfolio_history',
    description:
      'Retrieve historical persisted multi-broker portfolio NAV snapshots ordered newest-first, optionally filtered by accountKey. Requires scope: read:portfolio.',
    inputSchema: {
      type: 'object',
      properties: {
        accountKey: {
          type: 'string',
          description: 'Optional account key filter (e.g. "__ALL__", "paper:default", "binance:main").',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 1000,
          description: 'Optional maximum number of snapshots to return (default: 100).',
        },
      },
      additionalProperties: false,
    },
    async execute(client, args) {
      return client.request('GET', '/api/agent/portfolio/history', {
        query: pickDefined(args, ['accountKey', 'limit']),
      });
    },
  },
];

export const TOOL_MAP = new Map(TOOL_DEFINITIONS.map((tool) => [tool.name, tool]));

/**
 * Returns MCP `tools/list` metadata objects (without internal `execute` hooks).
 */
export function listMcpTools() {
  return TOOL_DEFINITIONS.map(({ name, description, inputSchema }) => ({
    name,
    description,
    inputSchema,
  }));
}
