import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentConsolePage } from './AgentConsolePage.tsx';
import * as api from './api.ts';
import * as chatApi from './chatApi.ts';
import type { LlmConfig } from './chatApi.ts';
import type { AgentTokenRecord, Proposal, RiskPolicy } from './types.ts';

vi.mock('./api.ts', () => ({
  listAgentTokens: vi.fn(),
  createAgentToken: vi.fn(),
  revokeAgentToken: vi.fn(),
  listAgentProposals: vi.fn(),
  approveAgentProposal: vi.fn(),
  rejectAgentProposal: vi.fn(),
  getAgentRiskPolicy: vi.fn(),
  updateAgentRiskPolicy: vi.fn(),
  getExecutionAutonomy: vi.fn(),
  updateExecutionAutonomy: vi.fn(),
  triggerExecutionKillSwitch: vi.fn(),
}));

vi.mock('./chatApi.ts', () => ({
  getLlmConfig: vi.fn(),
  saveLlmConfig: vi.fn(),
  listChatSessions: vi.fn(),
  getChatSession: vi.fn(),
  deleteChatSession: vi.fn(),
  fixPineWithAi: vi.fn(),
  streamAgentChat: vi.fn(),
}));

const mockedApi = vi.mocked(api);
const mockedChatApi = vi.mocked(chatApi);

const EXISTING_TOKEN: AgentTokenRecord = {
  id: 'tok_existing_01',
  name: 'Existing Paper Bot',
  scopes: ['read:market', 'trade:paper'],
  prefix: 'zt_pat_tok_existing',
  createdAt: '2026-12-10T08:00:00+00:00',
  expiresAt: '2027-01-10T08:00:00+00:00',
  lastUsedAt: '2026-12-14T02:00:00+00:00',
  revokedAt: null,
};

const LIVE_ORDER_PROPOSAL: Proposal = {
  id: 'prop_live_01',
  ownerId: 'user-1',
  tokenId: 'tok_existing_01',
  kind: 'live_order',
  status: 'pending',
  title: 'Buy 0.20 XAUUSD on H1 OB retest',
  rationale: 'H4 bullish BOS + H1 unmitigated OB at 2642.50 (fact_ob_12)',
  payload: {
    targetInstanceId: 'default',
    symbol: 'XAUUSD',
    side: 'BUY',
    orderKind: 'LIMIT',
    quantity: 0.2,
    price: 2642.5,
    stopLoss: 2634.0,
    takeProfit: 2665.0,
  },
  riskCheck: {
    passed: true,
    violations: [],
    warnings: ['Order size is 20% of daily risk budget'],
  },
  expiresAt: '2027-12-14T05:00:00+00:00',
  createdAt: '2026-12-14T04:45:00+00:00',
  decidedAt: null,
  decidedBy: null,
  decisionNote: null,
  executionResult: null,
};

const COPY_ROUTE_PROPOSAL: Proposal = {
  id: 'prop_port_02',
  ownerId: 'user-1',
  tokenId: 'tok_existing_01',
  kind: 'portfolio_adjustment',
  status: 'pending',
  title: 'Reduce copy sizing on secondary accounts',
  rationale: 'High CPI volatility expected in 30 minutes',
  payload: {
    targetAccount: 'paper',
    changes: [
      {
        action: 'update_copy_route',
        sourceInstanceId: 'default',
        targetInstanceIds: ['acc1', 'acc2'],
        lotMultiplier: 0.5,
        enabled: true,
        note: 'Reduce copy sizing to 0.5x on secondary accounts',
      },
    ],
  },
  riskCheck: {
    passed: true,
    violations: [],
    warnings: [
      {
        code: 'copy_route_change',
        message: 'Affects 2 downstream copy targets',
      },
    ],
  },
  expiresAt: '2027-12-14T05:30:00+00:00',
  createdAt: '2026-12-14T04:50:00+00:00',
  decidedAt: null,
  decidedBy: null,
  decisionNote: null,
  executionResult: null,
};

const DEFAULT_RISK_POLICY: RiskPolicy = {
  max_lot: 1.0,
  max_daily_drawdown_pct: 3.0,
  max_open_positions: 5,
  allowed_symbols: ['XAUUSD'],
  require_sl: true,
  allow_live_execution: false,
};

const EXISTING_LLM_CONFIG: LlmConfig = {
  ownerId: 'user-1',
  provider: 'openai',
  model: 'gpt-4o-mini',
  baseUrl: '',
  contextWindow: 128_000,
  hasApiKey: true,
  apiKeyPreview: 'sk-a...9999',
  updatedAt: '2026-12-16T04:00:00+00:00',
  configured: true,
  supportedProviders: [
    'openai',
    'groq',
    'gemini',
    'anthropic',
    'openrouter',
    'ollama',
  ],
};

describe('AgentConsolePage', () => {
  beforeAll(() => {
    if (typeof Element !== 'undefined' && !Element.prototype.getAnimations) {
      Element.prototype.getAnimations = () => [];
    }
  });

  beforeEach(() => {
    vi.clearAllMocks();

    mockedApi.listAgentTokens.mockResolvedValue([EXISTING_TOKEN]);
    mockedApi.listAgentProposals.mockResolvedValue([
      LIVE_ORDER_PROPOSAL,
      COPY_ROUTE_PROPOSAL,
    ]);
    mockedApi.getAgentRiskPolicy.mockResolvedValue(DEFAULT_RISK_POLICY);
    mockedChatApi.getLlmConfig.mockResolvedValue(EXISTING_LLM_CONFIG);
  });

  afterEach(() => {
    cleanup();
  });

  it('creates a scoped token, reveals plaintext once, and revokes a token', async () => {
    const user = userEvent.setup();
    const mintedToken = 'zt_pat_newtok123456_secret999';
    const createdRecord: AgentTokenRecord = {
      id: 'newtok123456',
      name: 'Codex Strategy Runner',
      scopes: [
        'read:market',
        'read:portfolio',
        'run:backtest',
        'trade:paper',
        'propose:live',
      ],
      prefix: 'zt_pat_newtok123456',
      createdAt: '2026-12-14T04:55:00+00:00',
      expiresAt: '2027-01-13T04:55:00+00:00',
      lastUsedAt: null,
      revokedAt: null,
    };

    mockedApi.createAgentToken.mockResolvedValue({
      token: mintedToken,
      record: createdRecord,
    });
    mockedApi.revokeAgentToken.mockResolvedValue({
      revoked: true,
      id: EXISTING_TOKEN.id,
      revokedAt: '2026-12-14T05:00:00+00:00',
    });

    render(<AgentConsolePage />);

    expect(await screen.findByText('Existing Paper Bot')).toBeInTheDocument();

    await user.type(
      screen.getByLabelText(/token name/i),
      'Codex Strategy Runner',
    );
    await user.click(screen.getByLabelText(/propose:live/i));
    await user.click(screen.getByRole('button', { name: /create token/i }));

    await waitFor(() => {
      expect(mockedApi.createAgentToken).toHaveBeenCalledWith({
        name: 'Codex Strategy Runner',
        scopes: [
          'read:market',
          'read:portfolio',
          'run:backtest',
          'trade:paper',
          'propose:live',
        ],
        expiresInDays: 30,
      });
    });

    expect(screen.getByTestId('one-time-token-value')).toHaveTextContent(
      mintedToken,
    );
    expect(screen.getByText('Codex Strategy Runner')).toBeInTheDocument();

    // Dismiss one-time plaintext reveal banner
    await user.click(
      screen.getByRole('button', { name: /dismiss token banner/i }),
    );
    expect(screen.queryByTestId('one-time-token-banner')).not.toBeInTheDocument();

    // Revoke existing token
    await user.click(
      screen.getByRole('button', { name: /revoke existing paper bot/i }),
    );
    await waitFor(() => {
      expect(mockedApi.revokeAgentToken).toHaveBeenCalledWith(EXISTING_TOKEN.id);
    });
    expect(screen.getByText('revoked')).toBeInTheDocument();
  });

  it('copies Codex TOML and Claude Code / Desktop MCP configs', async () => {
    const user = userEvent.setup();
    const writeTextSpy = vi.spyOn(navigator.clipboard, 'writeText');
    render(<AgentConsolePage />);

    await screen.findByText('Existing Paper Bot');

    const snippetEl = screen.getByTestId('mcp-config-snippet');
    expect(snippetEl.textContent).toContain('[mcp_servers.zonetrading]');
    expect(snippetEl.textContent).toContain('command = "node"');
    expect(snippetEl.textContent).toContain(
      'args = ["mcp/zonetrading-mcp/src/index.mjs"]',
    );
    expect(snippetEl.textContent).toContain('ZONETRADING_API_URL');
    expect(snippetEl.textContent).toContain('ZONETRADING_AGENT_TOKEN');

    await user.click(screen.getByRole('button', { name: /copy config/i }));
    expect(writeTextSpy).toHaveBeenCalledWith(
      expect.stringContaining('[mcp_servers.zonetrading]'),
    );

    await user.click(screen.getByRole('tab', { name: /codex \(json\)/i }));
    expect(snippetEl.textContent).toContain('"mcp_servers"');
    expect(snippetEl.textContent).toContain('"command": "node"');
    expect(snippetEl.textContent).toContain(
      '"mcp/zonetrading-mcp/src/index.mjs"',
    );

    await user.click(
      screen.getByRole('tab', { name: /claude code \/ desktop/i }),
    );
    expect(snippetEl.textContent).toContain('"mcpServers"');
    expect(snippetEl.textContent).toContain('"command": "node"');
    expect(snippetEl.textContent).toContain(
      '"mcp/zonetrading-mcp/src/index.mjs"',
    );
    expect(snippetEl.textContent).toContain('"ZONETRADING_API_URL"');

    await user.click(screen.getByRole('button', { name: /copy config/i }));
    expect(writeTextSpy).toHaveBeenLastCalledWith(
      expect.stringContaining('"mcpServers"'),
    );
  });

  it('renders live_order and portfolio_adjustment (update_copy_route) proposals with risk warnings, and approves/rejects', async () => {
    const user = userEvent.setup();

    mockedApi.approveAgentProposal.mockResolvedValue({
      ...LIVE_ORDER_PROPOSAL,
      status: 'approved',
      decidedAt: '2026-12-14T04:56:00+00:00',
      decidedBy: 'user-1',
      decisionNote: 'Looks good on H1',
    });
    mockedApi.rejectAgentProposal.mockResolvedValue({
      ...COPY_ROUTE_PROPOSAL,
      status: 'rejected',
      decidedAt: '2026-12-14T04:57:00+00:00',
      decidedBy: 'user-1',
      decisionNote: 'Keep 1x sizing',
    });

    render(<AgentConsolePage initialTab="proposals" />);

    const liveCard = await screen.findByTestId('proposal-card-prop_live_01');
    expect(within(liveCard).getByText('XAUUSD')).toBeInTheDocument();
    expect(within(liveCard).getByText(/BUY · LIMIT/i)).toBeInTheDocument();
    expect(
      within(liveCard).getByText(/Order size is 20% of daily risk budget/i),
    ).toBeInTheDocument();

    const copyCard = screen.getByTestId('proposal-card-prop_port_02');
    expect(within(copyCard).getByText('update_copy_route')).toBeInTheDocument();
    expect(within(copyCard).getByText('acc1, acc2')).toBeInTheDocument();
    expect(within(copyCard).getByText('0.5x')).toBeInTheDocument();
    expect(
      within(copyCard).getByText(/Affects 2 downstream copy targets/i),
    ).toBeInTheDocument();

    // Approve live_order proposal with note
    await user.type(
      within(liveCard).getByLabelText(/decision note/i),
      'Looks good on H1',
    );
    await user.click(within(liveCard).getByRole('button', { name: /approve/i }));

    await waitFor(() => {
      expect(mockedApi.approveAgentProposal).toHaveBeenCalledWith(
        'prop_live_01',
        { note: 'Looks good on H1' },
      );
    });
    expect(
      screen.queryByTestId('proposal-card-prop_live_01'),
    ).not.toBeInTheDocument();

    // Reject portfolio_adjustment proposal with note
    await user.type(
      within(copyCard).getByLabelText(/decision note/i),
      'Keep 1x sizing',
    );
    await user.click(within(copyCard).getByRole('button', { name: /reject/i }));

    await waitFor(() => {
      expect(mockedApi.rejectAgentProposal).toHaveBeenCalledWith(
        'prop_port_02',
        { note: 'Keep 1x sizing' },
      );
    });
    expect(
      screen.queryByTestId('proposal-card-prop_port_02'),
    ).not.toBeInTheDocument();
  });

  it('warns explicitly when enabling allow_live_execution and saves risk policy', async () => {
    const user = userEvent.setup();
    const updatedPolicy: RiskPolicy = {
      ...DEFAULT_RISK_POLICY,
      allow_live_execution: true,
    };
    mockedApi.updateAgentRiskPolicy.mockResolvedValue(updatedPolicy);

    render(<AgentConsolePage initialTab="risk" />);

    expect(
      await screen.findByRole('textbox', { name: /max lot size/i }),
    ).toHaveValue('1');
    expect(
      screen.queryByTestId('live-execution-warning'),
    ).not.toBeInTheDocument();

    await user.click(screen.getByLabelText(/allow live mt5 execution/i));
    expect(screen.getByTestId('live-execution-warning')).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: /save risk policy/i }),
    );
    await waitFor(() => {
      expect(mockedApi.updateAgentRiskPolicy).toHaveBeenCalledWith(
        updatedPolicy,
      );
    });
    expect(screen.getByText(/risk policy saved/i)).toBeInTheDocument();
  });

  it('defaults Autonomous Bot Mode to OFF, requires live confirmation, and triggers Emergency Kill Switch', async () => {
    const user = userEvent.setup();
    mockedApi.getExecutionAutonomy.mockResolvedValue({
      autonomyMode: 'APPROVAL_REQUIRED',
      allowLiveExecution: false,
      maxOrdersPerMinute: 20,
      maxOrdersPerDay: 200,
      maxDailyLoss: 0,
      maxDailyDrawdownPct: 3.0,
      maxConsecutiveLosses: 3,
      maxConsecutiveRejects: 3,
      maxNotionalExposure: 0,
      killSwitchActive: false,
      killSwitchReason: '',
      killSwitchUpdatedAt: 0,
      bots: {},
    });
    mockedApi.triggerExecutionKillSwitch.mockResolvedValue({
      status: 'kill_switch_active',
      killSwitchActive: true,
      reason: 'Emergency kill switch clicked in Agent Console',
      updatedAt: 1700000000,
      elapsedMs: 1.2,
    });

    render(<AgentConsolePage initialTab="risk" />);

    expect(
      await screen.findByTestId('autonomy-status-summary'),
    ).toHaveTextContent('APPROVAL_REQUIRED');

    await user.click(screen.getByTestId('autonomy-mode-AUTONOMOUS_LIVE'));
    expect(screen.getByTestId('autonomous-live-confirm-box')).toBeInTheDocument();

    await user.click(screen.getByTestId('emergency-kill-switch-btn'));
    await waitFor(() => {
      expect(mockedApi.triggerExecutionKillSwitch).toHaveBeenCalledWith(
        expect.objectContaining({ active: true }),
      );
    });
    expect(screen.getByTestId('autonomy-status-summary')).toHaveTextContent('ACTIVE');
  });

  it('loads masked LLM API key preview and saves updated LLM config without touching localStorage', async () => {
    const user = userEvent.setup();
    const savedConfig: LlmConfig = {
      ...EXISTING_LLM_CONFIG,
      model: 'gpt-4.1-mini',
      apiKeyPreview: 'sk-n...8888',
    };
    mockedChatApi.saveLlmConfig.mockResolvedValue(savedConfig);
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');

    render(<AgentConsolePage initialTab="llm" />);

    expect(
      await screen.findByTestId('llm-api-key-preview'),
    ).toHaveTextContent('sk-a...9999');

    const modelInput = screen.getByLabelText(/^model$/i);
    await user.clear(modelInput);
    await user.type(modelInput, 'gpt-4.1-mini');

    const keyInput = screen.getByLabelText(/api key/i);
    await user.type(keyInput, 'sk-new-secret-key-8888');

    await user.click(screen.getByRole('button', { name: /save llm config/i }));

    await waitFor(() => {
      expect(mockedChatApi.saveLlmConfig).toHaveBeenCalledWith({
        provider: 'openai',
        model: 'gpt-4.1-mini',
        apiKey: 'sk-new-secret-key-8888',
        baseUrl: null,
        contextWindow: 128_000,
      });
    });

    expect(screen.getByText(/llm configuration saved/i)).toBeInTheDocument();
    expect(screen.getByTestId('llm-api-key-preview')).toHaveTextContent(
      'sk-n...8888',
    );
    expect(setItemSpy).not.toHaveBeenCalled();
    setItemSpy.mockRestore();
  });
});
