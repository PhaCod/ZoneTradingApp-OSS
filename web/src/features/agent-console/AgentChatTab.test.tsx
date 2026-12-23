import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '../../shared/api/http.ts';
import * as navigation from '../../shared/navigation/navigation.ts';
import { sessionStore, type Session } from '../auth/session.ts';
import { AgentChatTab } from '../chart-assistant/components/agent-chat-tab/AgentChatTab.tsx';
import { PineEditor } from '../pine/components/pine-editor/PineEditor.tsx';
import * as chatApi from './chatApi.ts';
import type { LlmConfig } from './chatApi.ts';

const pineCompileMock = vi.fn();

vi.mock('../pine/runtime/client.ts', () => ({
  PineClient: class MockPineClient {
    request = pineCompileMock;
    dispose = vi.fn();
  },
}));

vi.mock('../pine/components/pine-code-input/PineCodeInput.tsx', () => ({
  PineCodeInput: ({ source }: { source: string }) => (
    <pre data-testid="mock-pine-source">{source}</pre>
  ),
}));

vi.mock('./chatApi.ts', () => ({
  getLlmConfig: vi.fn(),
  saveLlmConfig: vi.fn(),
  listChatSessions: vi.fn(),
  getChatSession: vi.fn(),
  deleteChatSession: vi.fn(),
  fixPineWithAi: vi.fn(),
  fixPineScript: vi.fn(),
  compileStrategySpec: vi.fn(),
  saveStrategyFromChat: vi.fn(),
  streamAgentChat: vi.fn(),
}));

const mockedChatApi = vi.mocked(chatApi);

const TEST_SESSION: Session = {
  accessToken: 'jwt-test-token',
  refreshToken: 'refresh-test-token',
  user: { id: 'user-1', email: 'trader@example.com' },
};

const CONFIGURED_LLM: LlmConfig = {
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

describe('AgentChatTab', () => {
  beforeAll(() => {
    if (typeof Element !== 'undefined' && !Element.prototype.getAnimations) {
      Element.prototype.getAnimations = () => [];
    }
    if (typeof Element !== 'undefined' && !Element.prototype.scrollIntoView) {
      Element.prototype.scrollIntoView = () => {};
    }
  });

  beforeEach(() => {
    vi.clearAllMocks();
    sessionStore.set(TEST_SESSION);
    mockedChatApi.getLlmConfig.mockResolvedValue(CONFIGURED_LLM);
    mockedChatApi.listChatSessions.mockResolvedValue([]);
  });

  afterEach(() => {
    cleanup();
    sessionStore.set(null);
  });

  it('shows a sign-in notice when no human session is active', () => {
    sessionStore.set(null);
    render(<AgentChatTab symbol="XAUUSD" timeframe="1h" />);

    expect(screen.getByTestId('agent-chat-signin-notice')).toBeInTheDocument();
    expect(screen.getByText(/sign in required for ai agent/i)).toBeInTheDocument();
  });

  it('streams status -> trace -> chunk -> complete and shows Open Proposal Inbox shortcut for propose_live_order', async () => {
    const user = userEvent.setup();
    const navigateSpy = vi.spyOn(navigation, 'navigate').mockImplementation(() => {});

    mockedChatApi.streamAgentChat.mockImplementation(async (_req, onEvent) => {
      onEvent({
        event: 'status',
        data: { phase: 'thinking', round: 1, maxRounds: 40 },
      });
      onEvent({
        event: 'trace',
        data: {
          status: 'running',
          tool: 'propose_live_order',
          toolCallId: 'call_1',
          durationMs: 0,
          summary: 'Running propose_live_order',
        },
      });
      onEvent({
        event: 'trace',
        data: {
          status: 'completed',
          tool: 'propose_live_order',
          toolCallId: 'call_1',
          durationMs: 42,
          summary: 'Created pending proposal prop_99 (pending)',
        },
      });
      onEvent({
        event: 'chunk',
        data: { delta: 'Drafted a pending BUY proposal for XAUUSD.' },
      });
      onEvent({
        event: 'complete',
        data: {
          sessionId: 'conv_abc',
          messageId: 'msg_1',
          content: 'Drafted a pending BUY proposal for XAUUSD.',
          toolsExecuted: ['propose_live_order'],
          rounds: 1,
          usage: { prompt_tokens: 100, completion_tokens: 25, total_tokens: 125 },
        },
      });
    });

    render(<AgentChatTab symbol="XAUUSD" timeframe="1h" />);

    expect(await screen.findByTestId('agent-chart-context')).toHaveTextContent(
      'XAUUSD',
    );

    const textarea = screen.getByLabelText(/message ai agent/i);
    await user.type(textarea, 'Propose a 0.10 lot BUY on XAUUSD');
    await user.click(screen.getByRole('button', { name: /send message/i }));

    await waitFor(() => {
      expect(mockedChatApi.streamAgentChat).toHaveBeenCalledWith(
        {
          message: 'Propose a 0.10 lot BUY on XAUUSD',
          sessionId: null,
          chartContext: { symbol: 'XAUUSD', timeframe: '1h' },
        },
        expect.any(Function),
        expect.any(AbortSignal),
      );
    });

    const traceCard = await screen.findByTestId('tool-trace-propose_live_order');
    expect(traceCard).toHaveTextContent('propose_live_order');
    expect(traceCard).toHaveTextContent('completed');
    expect(traceCard).toHaveTextContent('42ms');
    expect(traceCard).toHaveTextContent(
      'Created pending proposal prop_99 (pending)',
    );

    expect(
      screen.getByText('Drafted a pending BUY proposal for XAUUSD.'),
    ).toBeInTheDocument();

    const inboxBtn = screen.getByTestId('open-proposal-inbox-btn');
    await user.click(inboxBtn);
    expect(navigateSpy).toHaveBeenCalledWith('/agent-console');
    navigateSpy.mockRestore();
  });

  it('auto-expands inline LLM setup when backend returns LLM_NOT_CONFIGURED', async () => {
    const user = userEvent.setup();
    mockedChatApi.streamAgentChat.mockRejectedValue(
      new ApiError(400, 'No LLM provider configured for this account.', {
        code: 'LLM_NOT_CONFIGURED',
      }),
    );

    render(<AgentChatTab symbol="BTCUSDT" timeframe="15m" />);

    await waitFor(() => {
      expect(mockedChatApi.getLlmConfig).toHaveBeenCalled();
    });
    expect(screen.queryByTestId('llm-settings-panel')).not.toBeInTheDocument();

    const textarea = screen.getByLabelText(/message ai agent/i);
    await user.type(textarea, 'Analyze BTCUSDT');
    await user.click(screen.getByRole('button', { name: /send message/i }));

    expect(await screen.findByTestId('llm-settings-panel')).toBeInTheDocument();
    expect(screen.getByTestId('agent-chat-error')).toHaveTextContent(
      /no llm provider configured/i,
    );
  });

  it('shows live status pill during stream, collapses/expands tool traces, and shows completion metadata', async () => {
    const user = userEvent.setup();
    let emitEvent: Parameters<typeof chatApi.streamAgentChat>[1] | null = null;
    let finishStream: (() => void) | null = null;

    mockedChatApi.streamAgentChat.mockImplementation(
      async (_req, onEvent) =>
        new Promise<void>((resolve) => {
          emitEvent = onEvent;
          finishStream = resolve;
          onEvent({
            event: 'status',
            data: { phase: 'thinking', round: 1, maxRounds: 40 },
          });
        }),
    );

    render(<AgentChatTab symbol="ETHUSDT" timeframe="4h" />);

    const textarea = await screen.findByLabelText(/message ai agent/i);
    await user.type(textarea, 'Check ETHUSDT trend');
    await user.click(screen.getByRole('button', { name: /send message/i }));

    // Live status pill is visible while streaming
    const statusPill = await screen.findByTestId('agent-stream-status');
    expect(statusPill).toHaveTextContent(/Thinking \(round 1\/40\)/i);

    // Emit trace, chunk, complete
    emitEvent!({
      event: 'trace',
      data: {
        status: 'completed',
        tool: 'get_market_facts',
        toolCallId: 'call_facts_1',
        durationMs: 18,
        summary: 'Fetched 200 bars for ETHUSDT 4h',
      },
    });
    emitEvent!({
      event: 'chunk',
      data: { delta: 'ETHUSDT is in an uptrend.' },
    });
    emitEvent!({
      event: 'complete',
      data: {
        sessionId: 'conv_eth_1',
        messageId: 'msg_eth_1',
        content: 'ETHUSDT is in an uptrend.',
        toolsExecuted: ['get_market_facts'],
        rounds: 1,
        usage: { prompt_tokens: 90, completion_tokens: 35, total_tokens: 125 },
      },
    });
    finishStream!();

    expect(await screen.findByText('ETHUSDT is in an uptrend.')).toBeInTheDocument();
    expect(screen.getByTestId('agent-message-meta')).toHaveTextContent('1r · 125 tok');
    expect(screen.getByTestId('tool-trace-get_market_facts')).toBeInTheDocument();

    // Collapse tool traces
    const toggleBtn = screen.getByTestId('toggle-traces-btn');
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'true');
    await user.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'false');
    expect(
      screen.queryByTestId('tool-trace-get_market_facts'),
    ).not.toBeInTheDocument();

    // Re-expand tool traces
    await user.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('tool-trace-get_market_facts')).toBeInTheDocument();
  });

  it('auto-reloads the latest persisted SQLite conversation on mount across page refresh', async () => {
    mockedChatApi.listChatSessions.mockResolvedValue([
      {
        id: 'conv_persisted_1',
        ownerId: 'user-1',
        title: 'XAUUSD Backtest Review',
        createdAt: '2026-12-16T04:00:00+00:00',
        updatedAt: '2026-12-16T04:05:00+00:00',
      },
    ]);
    mockedChatApi.getChatSession.mockResolvedValue({
      session: {
        id: 'conv_persisted_1',
        ownerId: 'user-1',
        title: 'XAUUSD Backtest Review',
        createdAt: '2026-12-16T04:00:00+00:00',
        updatedAt: '2026-12-16T04:05:00+00:00',
      },
      messages: [
        {
          id: 'm1',
          conversationId: 'conv_persisted_1',
          ownerId: 'user-1',
          role: 'user',
          content: 'Summarize my XAUUSD backtest',
          createdAt: '2026-12-16T04:00:00+00:00',
        },
        {
          id: 'm2',
          conversationId: 'conv_persisted_1',
          ownerId: 'user-1',
          role: 'tool',
          toolCallId: 'tc_1',
          toolName: 'run_backtest',
          content: JSON.stringify({ ok: true, data: { netProfitPct: 14.2 } }),
          createdAt: '2026-12-16T04:00:01+00:00',
        },
        {
          id: 'm3',
          conversationId: 'conv_persisted_1',
          ownerId: 'user-1',
          role: 'assistant',
          content: 'Your XAUUSD strategy returned +14.2% net profit.',
          metadata: {
            toolsExecuted: ['run_backtest'],
            rounds: 1,
            usage: { prompt_tokens: 80, completion_tokens: 20, total_tokens: 100 },
          },
          createdAt: '2026-12-16T04:00:02+00:00',
        },
      ],
    });

    render(<AgentChatTab symbol="XAUUSD" timeframe="1h" />);

    await waitFor(() => {
      expect(mockedChatApi.getChatSession).toHaveBeenCalledWith('conv_persisted_1');
    });

    expect(
      await screen.findByText('Summarize my XAUUSD backtest'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Your XAUUSD strategy returned +14.2% net profit.'),
    ).toBeInTheDocument();
    expect(screen.getByTestId('tool-trace-run_backtest')).toBeInTheDocument();
  });

  it('renders ClarificationCard on SSE event: question and sends exact toolCallId when an option is clicked', async () => {
    const user = userEvent.setup();
    let callCount = 0;

    mockedChatApi.streamAgentChat.mockImplementation(async (_req, onEvent) => {
      callCount += 1;
      if (callCount === 1) {
        onEvent({
          event: 'question',
          data: {
            sessionId: 'conv_clarify_1',
            toolCallId: 'tc_ask_timeframe_42',
            question: 'Which timeframe should the strategy target?',
            field: 'timeframe',
            options: ['15m', '1h', '4h'],
            allowCustom: true,
          },
        });
        onEvent({
          event: 'status',
          data: {
            phase: 'waiting_for_user',
            round: 1,
            maxRounds: 40,
            sessionId: 'conv_clarify_1',
            toolCallId: 'tc_ask_timeframe_42',
          },
        });

        return;
      }

      onEvent({
        event: 'complete',
        data: {
          sessionId: 'conv_clarify_1',
          messageId: 'msg_resumed_1',
          content: 'Locked timeframe to 1h.',
          toolsExecuted: [],
          rounds: 2,
          usage: { prompt_tokens: 50, completion_tokens: 15, total_tokens: 65 },
        },
      });
    });

    render(<AgentChatTab symbol="binance:BTCUSDT" timeframe="1h" />);

    const textarea = await screen.findByLabelText(/message ai agent/i);
    await user.type(textarea, 'Build an EMA strategy');
    await user.click(screen.getByRole('button', { name: /send message/i }));

    const card = await screen.findByTestId('clarification-card');
    expect(card).toHaveTextContent('Which timeframe should the strategy target?');

    const optionButtons = screen.getAllByTestId('clarification-option-btn');
    expect(optionButtons).toHaveLength(3);

    await user.click(screen.getByRole('button', { name: '1h' }));

    await waitFor(() => {
      expect(mockedChatApi.streamAgentChat).toHaveBeenNthCalledWith(
        2,
        {
          message: '1h',
          sessionId: 'conv_clarify_1',
          toolCallId: 'tc_ask_timeframe_42',
          chartContext: { symbol: 'binance:BTCUSDT', timeframe: '1h' },
        },
        expect.any(Function),
        expect.any(AbortSignal),
      );
    });

    expect(await screen.findByText('Locked timeframe to 1h.')).toBeInTheDocument();
    expect(screen.queryByTestId('clarification-card')).not.toBeInTheDocument();
  });

  it('handles 409 TOOL_CALL_ID_MISMATCH by clearing the stale card, showing a clear message, and refreshing session', async () => {
    const user = userEvent.setup();
    let callCount = 0;

    mockedChatApi.streamAgentChat.mockImplementation(async (_req, onEvent) => {
      callCount += 1;
      if (callCount === 1) {
        onEvent({
          event: 'question',
          data: {
            sessionId: 'conv_stale_1',
            toolCallId: 'tc_stale_99',
            question: 'Confirm risk per trade?',
            options: ['1%', '2%'],
          },
        });

        return;
      }

      throw new ApiError(
        409,
        "Session 'conv_stale_1' is waiting for toolCallId 'tc_new_100', not 'tc_stale_99'.",
        { code: 'TOOL_CALL_ID_MISMATCH' },
      );
    });

    mockedChatApi.getChatSession.mockResolvedValue({
      session: {
        id: 'conv_stale_1',
        ownerId: 'user-1',
        title: 'Risk Strategy',
        status: 'active',
        pendingQuestion: null,
        createdAt: '2026-12-16T04:00:00+00:00',
        updatedAt: '2026-12-16T04:05:00+00:00',
      },
      messages: [
        {
          id: 'm_refreshed',
          conversationId: 'conv_stale_1',
          ownerId: 'user-1',
          role: 'assistant',
          content: 'Session refreshed after mismatch.',
          createdAt: '2026-12-16T04:05:00+00:00',
        },
      ],
    });

    render(<AgentChatTab symbol="XAUUSD" timeframe="1h" />);

    const textarea = await screen.findByLabelText(/message ai agent/i);
    await user.type(textarea, 'Draft strategy');
    await user.click(screen.getByRole('button', { name: /send message/i }));

    await screen.findByTestId('clarification-card');
    await user.click(screen.getByRole('button', { name: '1%' }));

    await waitFor(() => {
      expect(mockedChatApi.getChatSession).toHaveBeenCalledWith('conv_stale_1');
    });

    expect(screen.queryByTestId('clarification-card')).not.toBeInTheDocument();
    expect(await screen.findByTestId('agent-chat-error')).toHaveTextContent(
      /waiting for toolCallId/i,
    );
    expect(
      await screen.findByText('Session refreshed after mismatch.'),
    ).toBeInTheDocument();
  });

  it('renders Markdown with fenced pine Copy, Apply to Pine Editor, and Save to Strategies actions', async () => {
    const user = userEvent.setup();
    const onApplyPineCode = vi.fn();
    const dispatchedCodes: string[] = [];
    const listener = (event: Event) => {
      const detail = (event as CustomEvent<{ code: string }>).detail;
      if (detail?.code) {
        dispatchedCodes.push(detail.code);
      }
    };
    window.addEventListener('zonetrading:apply-pine-code', listener);

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const pineCode = '//@version=6\nstrategy("EMA Cross", overlay=true)\nplot(close)';
    const markdownReply = `### Strategy Summary\n\nHere is your **Pine v6** script:\n\n\`\`\`pine\n${pineCode}\n\`\`\``;

    mockedChatApi.streamAgentChat.mockImplementation(async (_req, onEvent) => {
      onEvent({
        event: 'complete',
        data: {
          sessionId: 'conv_pine_1',
          messageId: 'msg_pine_1',
          content: markdownReply,
          toolsExecuted: [],
          rounds: 1,
          usage: { prompt_tokens: 40, completion_tokens: 60, total_tokens: 100 },
        },
      });
    });
    mockedChatApi.saveStrategyFromChat.mockResolvedValue({ id: 'strat_1' });

    render(
      <AgentChatTab
        symbol="binance:BTCUSDT"
        timeframe="1h"
        onApplyPineCode={onApplyPineCode}
      />,
    );

    const textarea = await screen.findByLabelText(/message ai agent/i);
    await user.type(textarea, 'Write EMA Cross pine');
    await user.click(screen.getByRole('button', { name: /send message/i }));

    expect(await screen.findByTestId('chat-markdown')).toBeInTheDocument();
    expect(screen.getByText('Strategy Summary')).toBeInTheDocument();

    await user.click(screen.getByTestId('code-copy-btn'));
    expect(writeText).toHaveBeenCalledWith(pineCode);

    await user.click(screen.getByTestId('pine-apply-btn'));
    expect(onApplyPineCode).toHaveBeenCalledWith(pineCode);
    expect(dispatchedCodes).toEqual([pineCode]);

    await user.click(screen.getByTestId('pine-save-strategy-btn'));
    await waitFor(() => {
      expect(mockedChatApi.saveStrategyFromChat).toHaveBeenCalledWith({
        name: 'EMA Cross',
        symbol: 'binance:BTCUSDT',
        timeframe: '1h',
        sourceCode: pineCode,
        notes: 'Saved from ZoneTrading AI Agent chat.',
      });
    });
    expect(await screen.findByTestId('pine-save-feedback')).toHaveTextContent(
      /saved to strategies/i,
    );

    window.removeEventListener('zonetrading:apply-pine-code', listener);
  });

  it('shows 1-click Compile to Pine v6 button for StrategySpec JSON and displays compiled code', async () => {
    const user = userEvent.setup();
    const spec = {
      name: 'BTC Breakout',
      symbols: ['binance:BTCUSDT'],
      timeframe: '1h',
      indicators: ['EMA 20', 'RSI 14'],
      entryLongRules: ['Close crosses above EMA 20'],
      exitRules: ['ATR stop 2x', 'Take profit 4x'],
      riskPerTradePct: 1.0,
    };

    mockedChatApi.streamAgentChat.mockImplementation(async (_req, onEvent) => {
      onEvent({
        event: 'complete',
        data: {
          sessionId: 'conv_spec_1',
          messageId: 'msg_spec_1',
          content: `Confirmed StrategySpec:\n\n\`\`\`json\n${JSON.stringify(spec, null, 2)}\n\`\`\``,
          toolsExecuted: [],
          rounds: 1,
          usage: { prompt_tokens: 50, completion_tokens: 80, total_tokens: 130 },
        },
      });
    });

    mockedChatApi.compileStrategySpec.mockResolvedValue({
      ok: true,
      spec,
      source: '//@version=6\nstrategy("BTC Breakout", overlay=true)\nplot(close)',
      explanation: 'Compiled BTC Breakout to valid Pine v6.',
      compileAttempts: 1,
      autofixAttempts: 0,
      validation: { ok: true },
    });

    render(<AgentChatTab symbol="binance:BTCUSDT" timeframe="1h" />);

    const textarea = await screen.findByLabelText(/message ai agent/i);
    await user.type(textarea, 'Generate StrategySpec');
    await user.click(screen.getByRole('button', { name: /send message/i }));

    const compileBtn = await screen.findByTestId('compile-strategy-spec-btn');
    await user.click(compileBtn);

    await waitFor(() => {
      expect(mockedChatApi.compileStrategySpec).toHaveBeenCalledWith(spec);
    });

    const compiledBox = await screen.findByTestId('compiled-strategy-result');
    expect(compiledBox).toHaveTextContent('Compiled BTC Breakout to valid Pine v6.');
    expect(compiledBox).toHaveTextContent('strategy("BTC Breakout", overlay=true)');
    expect(screen.getByTestId('pine-apply-btn')).toBeInTheDocument();
  });

  it('renders 4 Quick Prompt starter chips on empty chat state and sends prompt on click', async () => {
    const user = userEvent.setup();
    mockedChatApi.streamAgentChat.mockImplementation(async (_req, onEvent) => {
      onEvent({
        event: 'complete',
        data: {
          sessionId: 'conv_quick_1',
          messageId: 'msg_quick_1',
          content: 'Chart analysis complete.',
          toolsExecuted: [],
          rounds: 1,
          usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
        },
      });
    });

    render(<AgentChatTab symbol="binance:BTCUSDT" timeframe="1h" />);

    const chips = await screen.findAllByTestId('quick-prompt-chip');
    expect(chips).toHaveLength(4);
    expect(chips.map((c) => c.textContent)).toEqual([
      'Analyze current chart',
      'Build Pine v6 strategy',
      'Check portfolio risk',
      'Explain last backtest trade',
    ]);

    await user.click(chips[0]!);

    await waitFor(() => {
      expect(mockedChatApi.streamAgentChat).toHaveBeenCalledWith(
        {
          message: 'Analyze current chart',
          sessionId: null,
          chartContext: { symbol: 'binance:BTCUSDT', timeframe: '1h' },
        },
        expect.any(Function),
        expect.any(AbortSignal),
      );
    });
  });

  it('shows Retry button on failed assistant turn and resends the last user message cleanly', async () => {
    const user = userEvent.setup();
    let attempt = 0;
    mockedChatApi.streamAgentChat.mockImplementation(async (_req, onEvent) => {
      attempt += 1;
      if (attempt === 1) {
        onEvent({
          event: 'error',
          data: {
            code: 'LLM_PROVIDER_ERROR',
            message: 'Upstream provider timeout.',
          },
        });

        return;
      }
      onEvent({
        event: 'complete',
        data: {
          sessionId: 'conv_retry_1',
          messageId: 'msg_retry_1',
          content: 'Recovered response on retry.',
          toolsExecuted: [],
          rounds: 1,
          usage: { prompt_tokens: 30, completion_tokens: 20, total_tokens: 50 },
        },
      });
    });

    render(<AgentChatTab symbol="XAUUSD" timeframe="1h" />);

    const textarea = await screen.findByLabelText(/message ai agent/i);
    await user.type(textarea, 'Check portfolio risk');
    await user.click(screen.getByRole('button', { name: /send message/i }));

    expect(await screen.findByTestId('agent-chat-error')).toHaveTextContent(
      'Upstream provider timeout.',
    );

    const retryBtn = screen.getByTestId('agent-retry-btn');
    await user.click(retryBtn);

    await waitFor(() => {
      expect(mockedChatApi.streamAgentChat).toHaveBeenCalledTimes(2);
    });
    expect(
      await screen.findByText('Recovered response on retry.'),
    ).toBeInTheDocument();
  });

  it('displays active Context & Model status pill above the composer', async () => {
    mockedChatApi.getLlmConfig.mockResolvedValue({
      ...CONFIGURED_LLM,
      provider: 'openrouter',
      model: 'anthropic/claude-3.5-sonnet',
    });

    render(<AgentChatTab symbol="binance:BTCUSDT" timeframe="1h" />);

    const pill = await screen.findByTestId('agent-context-model-pill');
    await waitFor(() => {
      expect(pill).toHaveTextContent('binance:BTCUSDT');
      expect(pill).toHaveTextContent('1h');
      expect(pill).toHaveTextContent('OpenRouter');
      expect(pill).toHaveTextContent('anthropic/claude-3.5-sonnet');
    });
  });
});

describe('PineEditor Auto-Fix Pine với AI', () => {
  beforeAll(() => {
    if (typeof Element !== 'undefined' && !Element.prototype.getAnimations) {
      Element.prototype.getAnimations = () => [];
    }
    if (typeof Element !== 'undefined' && !Element.prototype.scrollIntoView) {
      Element.prototype.scrollIntoView = () => {};
    }
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('shows Auto-Fix Pine với AI on compile error, replaces source with fixedSource, and supports Undo', async () => {
    const user = userEvent.setup();
    pineCompileMock.mockResolvedValue({
      ok: false,
      errors: [{ line: 3, message: 'Syntax error: unexpected token' }],
    });
    mockedChatApi.fixPineScript.mockResolvedValue({
      ok: true,
      fixedSource: '//@version=6\nindicator("Fixed")\nplot(close)',
      explanation: 'Fixed missing parenthesis on line 3.',
      changedLines: [3],
      attempts: 1,
      validation: { ok: true },
    });

    render(
      <PineEditor
        contextLabel="BTCUSDT · 15m"
        onApply={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const sourceEl = await screen.findByTestId('mock-pine-source');
    const initialSource = sourceEl.textContent ?? '';

    await user.click(screen.getByRole('button', { name: /check script/i }));

    const autoFixBtn = await screen.findByTestId('pine-autofix-btn');
    expect(autoFixBtn).toHaveTextContent('Auto-Fix Pine với AI');

    await user.click(autoFixBtn);

    await waitFor(() => {
      expect(mockedChatApi.fixPineScript).toHaveBeenCalledWith({
        source: initialSource,
        error: [{ line: 3, message: 'Syntax error: unexpected token' }],
        symbol: 'BTCUSDT',
        timeframe: '15m',
      });
    });

    expect(await screen.findByTestId('pine-autofix-success')).toHaveTextContent(
      'Fixed missing parenthesis on line 3.',
    );
    expect(screen.getByTestId('mock-pine-source')).toHaveTextContent(
      'indicator("Fixed")',
    );

    await user.click(screen.getByTestId('pine-autofix-undo-btn'));
    expect(screen.getByTestId('mock-pine-source').textContent).toBe(initialSource);
  });

  it('surfaces inline error alert when LLM_NOT_CONFIGURED is returned', async () => {
    const user = userEvent.setup();
    pineCompileMock.mockResolvedValue({
      ok: false,
      errors: [{ line: 2, message: 'Unknown identifier: foo' }],
    });
    mockedChatApi.fixPineScript.mockRejectedValue(
      new ApiError(
        400,
        'LLM provider is not configured. Open LLM Settings to sign in with OpenRouter or add an API key before using Auto-Fix Pine.',
        { code: 'LLM_NOT_CONFIGURED' },
      ),
    );

    render(
      <PineEditor
        symbol="XAUUSD"
        timeframe="1h"
        onApply={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    await screen.findByTestId('mock-pine-source');
    await user.click(screen.getByRole('button', { name: /check script/i }));

    const autoFixBtn = await screen.findByTestId('pine-autofix-btn');
    await user.click(autoFixBtn);

    const errBanner = await screen.findByTestId('pine-autofix-error');
    expect(errBanner).toHaveTextContent(/LLM provider is not configured/i);
  });
});
