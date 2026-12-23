import {
  AlertCircle,
  ArrowUp,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cpu,
  Inbox,
  Loader2,
  Lock,
  Plus,
  RotateCcw,
  Settings2,
  Sparkles,
  Square,
  Trash2,
  Wrench,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

import { ApiError } from '../../../../shared/api/http.ts';
import { navigate } from '../../../../shared/navigation/navigation.ts';
import {
  Button,
  ScrollArea,
  Select,
  TextArea,
  type SelectOption,
} from '../../../../shared/ui/index.ts';
import {
  compileStrategySpec,
  deleteChatSession,
  getChatSession,
  getLlmConfig,
  listChatSessions,
  saveStrategyFromChat,
  streamAgentChat,
  type AgentQuestionEventData,
  type AgentStatusEventData,
  type AgentTraceEventData,
  type ChatMessageRecord,
  type ChatSessionSummary,
  type LlmConfig,
  type StrategySpec,
} from '../../../agent-console/chatApi.ts';
import { LlmSettingsPanel } from '../../../agent-console/LlmSettingsPanel.tsx';
import { useSession } from '../../../auth/session.ts';
import { ChatMarkdown } from './ChatMarkdown.tsx';
import { ClarificationCard } from './ClarificationCard.tsx';

const PROPOSAL_TOOLS = new Set([
  'propose_live_order',
  'propose_portfolio_adjustment',
]);

const QUICK_PROMPTS = [
  'Analyze current chart',
  'Build Pine v6 strategy',
  'Check portfolio risk',
  'Explain last backtest trade',
] as const;

const PROVIDER_LABELS: Record<string, string> = {
  openai: 'OpenAI',
  openrouter: 'OpenRouter',
  anthropic: 'Anthropic',
  gemini: 'Gemini',
  groq: 'Groq',
  ollama: 'Ollama',
};

function formatProviderName(provider: string | null | undefined): string {
  if (!provider) {
    return '';
  }
  const key = provider.trim().toLowerCase();

  return PROVIDER_LABELS[key] ?? provider;
}

function extractPineStrategyName(code: string, symbol?: string): string {
  const titleMatch = /(?:strategy|indicator)\s*\(\s*["']([^"']+)["']/.exec(code);
  if (titleMatch?.[1]?.trim()) {
    return titleMatch[1].trim().slice(0, 120);
  }

  return symbol ? `${symbol} AI Strategy` : 'AI Pine Strategy';
}

interface UiMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  traces: AgentTraceEventData[];
  toolsExecuted: string[];
  streaming?: boolean;
  failed?: boolean;
  rounds?: number;
  totalTokens?: number;
}

export interface AgentChatTabProps {
  symbol?: string;
  timeframe?: string;
  workspaceId?: string;
  onApplyPineCode?: (code: string) => void;
  onSavePineStrategy?: (code: string) => Promise<void> | void;
}

function summarizePersistedTool(record: ChatMessageRecord): AgentTraceEventData {
  const tool = record.toolName || 'tool';
  let status: 'completed' | 'error' = 'completed';
  let summary = `Completed ${tool}`;
  try {
    const parsed = JSON.parse(record.content) as {
      ok?: boolean;
      error?: string;
      data?: Record<string, unknown>;
    };
    if (parsed && typeof parsed === 'object') {
      if (parsed.ok === false) {
        status = 'error';
        summary = `${tool} failed: ${parsed.error || 'unknown error'}`;
      } else if (PROPOSAL_TOOLS.has(tool)) {
        const id = parsed.data?.id ?? '?';
        summary = `Created pending proposal ${String(id)}`;
      }
    }
  } catch {
    // Non-JSON tool output falls back to default summary.
  }

  return {
    status,
    tool,
    toolCallId: record.toolCallId || record.id,
    durationMs: 0,
    summary,
  };
}

function recordsToUiMessages(records: ChatMessageRecord[]): UiMessage[] {
  const result: UiMessage[] = [];
  let pendingTraces: AgentTraceEventData[] = [];

  for (const record of records) {
    if (record.role === 'user') {
      pendingTraces = [];
      result.push({
        id: record.id,
        role: 'user',
        content: record.content,
        traces: [],
        toolsExecuted: [],
      });
    } else if (record.role === 'tool') {
      pendingTraces.push(summarizePersistedTool(record));
    } else if (record.role === 'assistant') {
      const hasToolCalls =
        Array.isArray(record.toolCalls) && record.toolCalls.length > 0;
      if (hasToolCalls && !record.content.trim()) {
        continue;
      }
      const metaTools = Array.isArray(record.metadata?.toolsExecuted)
        ? record.metadata.toolsExecuted.filter(
            (item): item is string => typeof item === 'string',
          )
        : [];
      const traceTools = pendingTraces.map((trace) => trace.tool);
      const totalTokens =
        typeof record.metadata?.usage?.total_tokens === 'number'
          ? record.metadata.usage.total_tokens
          : undefined;
      const rounds =
        typeof record.metadata?.rounds === 'number'
          ? record.metadata.rounds
          : undefined;
      result.push({
        id: record.id,
        role: 'assistant',
        content: record.content,
        traces: pendingTraces,
        toolsExecuted: Array.from(new Set([...metaTools, ...traceTools])),
        ...(rounds !== undefined ? { rounds } : {}),
        ...(totalTokens !== undefined ? { totalTokens } : {}),
      });
      pendingTraces = [];
    }
  }

  if (pendingTraces.length > 0) {
    result.push({
      id: `traces-${pendingTraces[0]!.toolCallId}`,
      role: 'assistant',
      content: '',
      traces: pendingTraces,
      toolsExecuted: pendingTraces.map((trace) => trace.tool),
    });
  }

  return result;
}

function hasProposalTool(message: UiMessage): boolean {
  return (
    message.toolsExecuted.some((tool) => PROPOSAL_TOOLS.has(tool)) ||
    message.traces.some((trace) => PROPOSAL_TOOLS.has(trace.tool))
  );
}

function formatStatusLabel(status: AgentStatusEventData): string {
  if (status.phase === 'resolving_llm') {
    return 'Connecting to LLM…';
  }
  if (status.phase === 'synthesizing') {
    return 'Synthesizing final answer…';
  }
  if (status.round > 0) {
    return `Thinking (round ${status.round}/${status.maxRounds})…`;
  }

  return `${status.phase}…`;
}

export function AgentChatTab(props: AgentChatTabProps) {
  const session = useSession();

  if (!session) {
    return (
      <div
        data-testid="agent-chat-signin-notice"
        className="flex h-full flex-col items-center justify-center gap-3 p-5 text-center"
      >
        <span className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--background)] text-[var(--accent)]">
          <Lock
            size={18}
            aria-hidden="true"
          />
        </span>
        <div className="space-y-1">
          <h3 className="text-xs font-semibold text-[var(--foreground)]">
            Sign in required for AI Agent
          </h3>
          <p className="max-w-xs text-[11px] text-[var(--muted)]">
            Persistent AI Agent conversations, tool execution, and server-side LLM
            provider settings require signing in to your account.
          </p>
        </div>
      </div>
    );
  }

  return (
    <SignedInAgentChatTab
      key={session.user.id}
      {...props}
    />
  );
}

function SignedInAgentChatTab({
  symbol,
  timeframe,
  workspaceId,
  onApplyPineCode,
  onSavePineStrategy,
}: AgentChatTabProps) {
  const [config, setConfig] = useState<LlmConfig | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [sessions, setSessions] = useState<ChatSessionSummary[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [prompt, setPrompt] = useState('');
  const [status, setStatus] = useState<AgentStatusEventData | null>(null);
  const [streaming, setStreaming] = useState(false);
  const [loadingSession, setLoadingSession] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [failedPrompt, setFailedPrompt] = useState<string | null>(null);
  const [pendingQuestion, setPendingQuestion] =
    useState<AgentQuestionEventData | null>(null);
  const [collapsedTraces, setCollapsedTraces] = useState<Record<string, boolean>>({});

  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const msgSeqRef = useRef(0);

  useEffect(
    () => () => {
      abortRef.current?.abort();
    },
    [],
  );

  useEffect(() => {
    let active = true;
    void Promise.all([
      getLlmConfig().catch(() => null),
      listChatSessions().catch(() => [] as ChatSessionSummary[]),
    ]).then(async ([loadedConfig, loadedSessions]) => {
      if (!active) {
        return;
      }
      if (loadedConfig) {
        setConfig(loadedConfig);
        if (!loadedConfig.configured) {
          setShowSettings(true);
        }
      }
      setSessions(loadedSessions);

      const latest = loadedSessions[0];
      if (latest) {
        setLoadingSession(true);
        try {
          const detail = await getChatSession(latest.id);
          if (!active) {
            return;
          }
          setActiveSessionId(detail.session.id);
          setMessages(recordsToUiMessages(detail.messages));
          setPendingQuestion(
            detail.session.status === 'waiting_for_user' &&
              detail.session.pendingQuestion
              ? detail.session.pendingQuestion
              : null,
          );
        } catch {
          // Non-fatal auto-restore failure; user can still select a session manually.
        } finally {
          if (active) {
            setLoadingSession(false);
          }
        }
      }
    });

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (messages.length > 0 || status || pendingQuestion) {
      endRef.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [messages, status, pendingQuestion]);

  const sessionOptions = useMemo<SelectOption[]>(
    () =>
      sessions.map((item) => ({
        value: item.id,
        label: item.title || 'New Chat',
      })),
    [sessions],
  );

  const refreshSessions = async () => {
    try {
      const updated = await listChatSessions();
      setSessions(updated);
    } catch {
      // Non-fatal refresh error.
    }
  };

  const handleSelectSession = async (nextId: string) => {
    if (!nextId || streaming) {
      return;
    }
    setLoadingSession(true);
    setError(null);
    setFailedPrompt(null);
    try {
      const detail = await getChatSession(nextId);
      setActiveSessionId(detail.session.id);
      setMessages(recordsToUiMessages(detail.messages));
      setPendingQuestion(
        detail.session.status === 'waiting_for_user' &&
          detail.session.pendingQuestion
          ? detail.session.pendingQuestion
          : null,
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to load chat session.',
      );
    } finally {
      setLoadingSession(false);
    }
  };

  const handleNewSession = () => {
    if (streaming) {
      return;
    }
    setActiveSessionId(null);
    setMessages([]);
    setError(null);
    setFailedPrompt(null);
    setPendingQuestion(null);
    setStatus(null);
  };

  const handleDeleteSession = async () => {
    if (!activeSessionId || streaming) {
      return;
    }
    setError(null);
    try {
      await deleteChatSession(activeSessionId);
      setSessions((prev) => prev.filter((item) => item.id !== activeSessionId));
      setActiveSessionId(null);
      setMessages([]);
      setFailedPrompt(null);
      setPendingQuestion(null);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to delete chat session.',
      );
    }
  };

  const handleStop = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setStreaming(false);
    setStatus(null);
    setMessages((prev) =>
      prev.map((item) => (item.streaming ? { ...item, streaming: false } : item)),
    );
  };

  const handleDefaultSavePineStrategy = async (code: string) => {
    if (onSavePineStrategy) {
      await onSavePineStrategy(code);

      return;
    }
    await saveStrategyFromChat({
      name: extractPineStrategyName(code, symbol),
      symbol: symbol || 'BTCUSDT',
      timeframe: timeframe || '1h',
      sourceCode: code,
      notes: 'Saved from ZoneTrading AI Agent chat.',
    });
  };

  const handleCompileSpec = async (spec: StrategySpec) => {
    return compileStrategySpec(spec);
  };

  const handleToolCallMismatch = async (message?: string) => {
    setPendingQuestion(null);
    setFailedPrompt(null);
    setError(
      message ||
        'This clarification prompt is out of date (session state changed). Refreshed conversation state.',
    );
    if (activeSessionId) {
      try {
        const detail = await getChatSession(activeSessionId);
        setMessages(recordsToUiMessages(detail.messages));
        setPendingQuestion(
          detail.session.status === 'waiting_for_user' &&
            detail.session.pendingQuestion
            ? detail.session.pendingQuestion
            : null,
        );
      } catch {
        // Keep mismatch notice visible if session refresh fails.
      }
    }
  };

  const sendMessage = async (
    rawText: string,
    options?: { toolCallId?: string; isRetry?: boolean },
  ) => {
    const trimmed = rawText.trim();
    if (!trimmed || streaming) {
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setStreaming(true);
    setError(null);
    setFailedPrompt(null);
    if (!options?.toolCallId && !options?.isRetry) {
      setPrompt('');
    }
    if (options?.toolCallId) {
      setPendingQuestion(null);
    }
    setStatus({ phase: 'resolving_llm', round: 0, maxRounds: 40 });

    msgSeqRef.current += 1;
    const seq = msgSeqRef.current;
    const userMsgId = `user-${seq}`;
    const assistantMsgId = `assistant-${seq}`;

    setMessages((prev) => {
      const base = options?.isRetry
        ? prev.filter((item) => !item.failed)
        : [
            ...prev,
            {
              id: userMsgId,
              role: 'user' as const,
              content: trimmed,
              traces: [],
              toolsExecuted: [],
            },
          ];

      return [
        ...base,
        {
          id: assistantMsgId,
          role: 'assistant' as const,
          content: '',
          traces: [],
          toolsExecuted: [],
          streaming: true,
        },
      ];
    });

    const chartContext =
      symbol || timeframe || workspaceId
        ? {
            ...(symbol ? { symbol } : {}),
            ...(timeframe ? { timeframe } : {}),
            ...(workspaceId ? { workspaceId } : {}),
          }
        : undefined;

    let completedSessionId: string | null = null;
    let receivedQuestion = false;

    try {
      await streamAgentChat(
        {
          message: trimmed,
          sessionId: activeSessionId,
          ...(options?.toolCallId ? { toolCallId: options.toolCallId } : {}),
          chartContext,
        },
        (event) => {
          if (controller.signal.aborted) {
            return;
          }
          if (event.event === 'status') {
            if (event.data.phase === 'waiting_for_user') {
              setStatus(null);
            } else {
              setStatus(event.data);
            }
          } else if (event.event === 'trace') {
            setMessages((prev) =>
              prev.map((msg) => {
                if (msg.id !== assistantMsgId) {
                  return msg;
                }
                const existingIdx = msg.traces.findIndex(
                  (t) =>
                    t.toolCallId &&
                    event.data.toolCallId &&
                    t.toolCallId === event.data.toolCallId,
                );
                const nextTraces =
                  existingIdx >= 0
                    ? msg.traces.map((t, i) =>
                        i === existingIdx ? event.data : t,
                      )
                    : [...msg.traces, event.data];
                const nextTools = msg.toolsExecuted.includes(event.data.tool)
                  ? msg.toolsExecuted
                  : [...msg.toolsExecuted, event.data.tool];

                return {
                  ...msg,
                  traces: nextTraces,
                  toolsExecuted: nextTools,
                };
              }),
            );
          } else if (event.event === 'chunk') {
            setMessages((prev) =>
              prev.map((msg) =>
                msg.id === assistantMsgId
                  ? { ...msg, content: msg.content + event.data.delta }
                  : msg,
              ),
            );
          } else if (event.event === 'question') {
            receivedQuestion = true;
            if (event.data.sessionId) {
              completedSessionId = event.data.sessionId;
              setActiveSessionId(event.data.sessionId);
            }
            setPendingQuestion(event.data);
            setStatus(null);
            setMessages((prev) =>
              prev.filter(
                (msg) =>
                  msg.id !== assistantMsgId ||
                  msg.content.trim().length > 0 ||
                  msg.traces.length > 0,
              ),
            );
          } else if (event.event === 'complete') {
            completedSessionId = event.data.sessionId;
            setActiveSessionId(event.data.sessionId);
            setPendingQuestion(null);
            setMessages((prev) =>
              prev.map((msg) =>
                msg.id === assistantMsgId
                  ? {
                      ...msg,
                      id: event.data.messageId || msg.id,
                      content: event.data.content || msg.content,
                      toolsExecuted: Array.from(
                        new Set([
                          ...msg.toolsExecuted,
                          ...(event.data.toolsExecuted ?? []),
                        ]),
                      ),
                      rounds: event.data.rounds,
                      totalTokens: event.data.usage?.total_tokens,
                      streaming: false,
                    }
                  : msg,
              ),
            );
            setStatus(null);
          } else if (event.event === 'error') {
            if (event.data.code === 'LLM_NOT_CONFIGURED') {
              setShowSettings(true);
            }
            if (event.data.code === 'TOOL_CALL_ID_MISMATCH') {
              void handleToolCallMismatch(event.data.message);
            } else {
              setError(event.data.message || 'AI Agent encountered an error.');
              setFailedPrompt(trimmed);
              setMessages((prev) =>
                prev.map((msg) =>
                  msg.id === assistantMsgId
                    ? { ...msg, streaming: false, failed: true }
                    : msg,
                ),
              );
            }
            setStatus(null);
          }
        },
        controller.signal,
      );

      if (completedSessionId || receivedQuestion) {
        await refreshSessions();
      }
    } catch (err) {
      if (controller.signal.aborted) {
        return;
      }
      if (
        err instanceof ApiError &&
        (err.code === 'TOOL_CALL_ID_MISMATCH' || err.status === 409)
      ) {
        setMessages((prev) =>
          prev.filter(
            (msg) =>
              msg.id !== assistantMsgId ||
              msg.content.trim().length > 0 ||
              msg.traces.length > 0,
          ),
        );
        await handleToolCallMismatch(err.message);
      } else if (err instanceof ApiError && err.code === 'LLM_NOT_CONFIGURED') {
        setShowSettings(true);
        setError(
          err.message ||
            'LLM provider is not configured. Configure a provider below to start chatting.',
        );
        setFailedPrompt(trimmed);
        // Remove empty placeholder assistant turn when pre-flight fails.
        setMessages((prev) =>
          prev.filter(
            (msg) =>
              msg.id !== assistantMsgId ||
              msg.content.trim().length > 0 ||
              msg.traces.length > 0,
          ),
        );
      } else {
        setError(
          err instanceof Error ? err.message : 'Failed to stream AI Agent reply.',
        );
        setFailedPrompt(trimmed);
        setMessages((prev) =>
          prev.map((msg) =>
            msg.id === assistantMsgId
              ? { ...msg, streaming: false, failed: true }
              : msg,
          ),
        );
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setStreaming(false);
      setStatus(null);
      setMessages((prev) =>
        prev.map((item) =>
          item.streaming ? { ...item, streaming: false } : item,
        ),
      );
    }
  };

  const handleSend = async () => {
    await sendMessage(prompt);
  };

  const handleRetry = () => {
    if (!failedPrompt || streaming) {
      return;
    }
    void sendMessage(failedPrompt, { isRetry: true });
  };

  return (
    <div
      data-testid="agent-chat-tab"
      className="flex h-full min-h-0 flex-col bg-[var(--surface,var(--background))] text-[var(--foreground)]"
    >
      {/* Session & Settings Toolbar */}
      <div className="flex flex-none items-center gap-1.5 border-b border-[var(--border)] px-2 py-1.5">
        <div className="min-w-0 flex-1">
          {sessions.length > 0 ? (
            <Select
              label="Chat Session"
              labelHidden
              value={activeSessionId ?? ''}
              options={sessionOptions}
              onChange={(next) => {
                void handleSelectSession(next);
              }}
              isDisabled={streaming || loadingSession}
            />
          ) : (
            <span className="block truncate px-1 text-[11px] text-[var(--muted)]">
              New AI Agent session
            </span>
          )}
        </div>

        <Button
          type="button"
          variant="ghost"
          aria-label="New session"
          isDisabled={streaming}
          onPress={handleNewSession}
          className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded border border-[var(--border)] px-2 text-[11px]"
        >
          <Plus size={12} />
          <span>New</span>
        </Button>

        <Button
          type="button"
          variant="ghost"
          isIconOnly
          aria-label="Delete session"
          isDisabled={!activeSessionId || streaming}
          onPress={() => {
            void handleDeleteSession();
          }}
          className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded border border-[var(--border)] text-[var(--muted)] hover:text-red-400 disabled:opacity-40"
        >
          <Trash2 size={12} />
        </Button>

        <Button
          type="button"
          variant="ghost"
          isIconOnly
          aria-label="LLM Settings"
          aria-expanded={showSettings}
          onPress={() => setShowSettings((prev) => !prev)}
          className={`inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded border ${
            showSettings || (config && !config.configured)
              ? 'border-[var(--accent)] text-[var(--accent)]'
              : 'border-[var(--border)] text-[var(--muted)]'
          }`}
        >
          <Settings2 size={13} />
        </Button>
      </div>

      {/* Scrollable Conversation Area */}
      <ScrollArea
        label="AI Agent conversation"
        className="min-h-0 flex-1 px-2.5 py-2"
        autoPadding
        scrollbarGap={2}
      >
        <div className="space-y-2.5">
          {showSettings && (
            <LlmSettingsPanel
              key={config?.updatedAt ?? 'unconfigured'}
              compact
              initialConfig={config}
              onSaved={(updated) => {
                setConfig(updated);
                setError(null);
                setShowSettings(false);
              }}
            />
          )}

          {loadingSession && (
            <p className="text-center text-[11px] text-[var(--muted)]">
              Loading conversation…
            </p>
          )}

          {!loadingSession && messages.length === 0 && (
            <div className="rounded-lg border border-dashed border-[var(--border)] p-4 text-center">
              <Bot
                size={20}
                className="mx-auto text-[var(--accent)]"
                aria-hidden="true"
              />
              <p className="mt-1.5 text-xs font-semibold">ZoneTrading AI Agent</p>
              <p className="mt-0.5 text-[11px] text-[var(--muted)]">
                Inspect market facts, validate or backtest Pine v6 strategies, check
                portfolio risk, or draft live order proposals for approval.
              </p>

              <div
                data-testid="quick-prompts-container"
                className="mt-3 flex flex-wrap justify-center gap-1.5"
              >
                {QUICK_PROMPTS.map((starter) => (
                  <Button
                    key={starter}
                    type="button"
                    variant="secondary"
                    size="sm"
                    data-testid="quick-prompt-chip"
                    isDisabled={streaming}
                    onPress={() => {
                      void sendMessage(starter);
                    }}
                    className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--background)] px-2.5 text-[11px] font-medium text-[var(--foreground)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
                  >
                    <Sparkles
                      size={10}
                      className="text-[var(--accent)]"
                      aria-hidden="true"
                    />
                    <span>{starter}</span>
                  </Button>
                ))}
              </div>
            </div>
          )}

          {messages.map((msg) => {
            const showProposalLink =
              msg.role === 'assistant' && hasProposalTool(msg);
            const tracesCollapsed = Boolean(collapsedTraces[msg.id]);

            return (
              <div
                key={msg.id}
                data-testid={`agent-message-${msg.role}`}
                className={`rounded-lg px-2.5 py-2 text-xs ${
                  msg.role === 'user'
                    ? 'ml-6 border border-[var(--accent)]/30 bg-[var(--accent)]/10'
                    : 'mr-2 border border-[var(--border)] bg-[var(--background)]'
                }`}
              >
                <div className="mb-1 flex items-center justify-between gap-2 text-[10px] font-semibold uppercase tracking-wide text-[var(--muted)]">
                  <span>{msg.role === 'user' ? 'You' : 'AI Agent'}</span>
                  {msg.role === 'assistant' &&
                    !msg.streaming &&
                    (msg.rounds || msg.totalTokens) && (
                      <span
                        data-testid="agent-message-meta"
                        className="font-normal normal-case tracking-normal text-[10px] text-[var(--muted)]"
                      >
                        {[
                          msg.rounds ? `${msg.rounds}r` : null,
                          msg.totalTokens ? `${msg.totalTokens} tok` : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    )}
                </div>

                {msg.traces.length > 0 && (
                  <div className="mb-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      data-testid="toggle-traces-btn"
                      aria-expanded={!tracesCollapsed}
                      onPress={() =>
                        setCollapsedTraces((prev) => ({
                          ...prev,
                          [msg.id]: !prev[msg.id],
                        }))
                      }
                      className="mb-1 inline-flex h-6 cursor-pointer items-center gap-1 rounded px-1.5 text-[10px] font-medium text-[var(--muted)] hover:text-[var(--foreground)]"
                    >
                      {tracesCollapsed ? (
                        <ChevronRight size={11} />
                      ) : (
                        <ChevronDown size={11} />
                      )}
                      <Wrench size={10} />
                      <span>
                        Tool calls ({msg.traces.length})
                      </span>
                    </Button>

                    {!tracesCollapsed && (
                      <div className="space-y-1">
                        {msg.traces.map((trace) => (
                          <div
                            key={`${trace.toolCallId}-${trace.tool}`}
                            data-testid={`tool-trace-${trace.tool}`}
                            className="flex items-start gap-1.5 rounded border border-[var(--border)] bg-[var(--surface,var(--background))] px-2 py-1 text-[11px]"
                          >
                            {trace.status === 'running' ? (
                              <Loader2
                                size={12}
                                className="mt-0.5 shrink-0 animate-spin text-[var(--accent)]"
                                aria-hidden="true"
                              />
                            ) : trace.status === 'error' ? (
                              <AlertCircle
                                size={12}
                                className="mt-0.5 shrink-0 text-red-400"
                                aria-hidden="true"
                              />
                            ) : (
                              <CheckCircle2
                                size={12}
                                className="mt-0.5 shrink-0 text-emerald-400"
                                aria-hidden="true"
                              />
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <Wrench
                                  size={10}
                                  className="text-[var(--muted)]"
                                  aria-hidden="true"
                                />
                                <span className="font-mono text-[10px] font-semibold">
                                  {trace.tool}
                                </span>
                                <span className="rounded bg-[var(--border)]/50 px-1 text-[9px] uppercase">
                                  {trace.status}
                                </span>
                                {trace.status !== 'running' && trace.durationMs > 0 && (
                                  <span className="text-[10px] text-[var(--muted)]">
                                    {trace.durationMs}ms
                                  </span>
                                )}
                              </div>
                              {trace.summary && (
                                <p className="mt-0.5 text-[11px] text-[var(--muted)]">
                                  {trace.summary}
                                </p>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {msg.content &&
                  (msg.role === 'assistant' ? (
                    <ChatMarkdown
                      content={msg.content}
                      onApplyPineCode={onApplyPineCode}
                      onSavePineStrategy={handleDefaultSavePineStrategy}
                      onCompileStrategySpec={handleCompileSpec}
                    />
                  ) : (
                    <div className="whitespace-pre-wrap break-words leading-relaxed">
                      {msg.content}
                    </div>
                  ))}

                {msg.failed && failedPrompt && !streaming && (
                  <div className="mt-2 flex items-center justify-between gap-2 border-t border-red-500/30 pt-2">
                    <span className="text-[11px] text-red-400">
                      Turn failed. You can retry the last message.
                    </span>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      data-testid="agent-retry-btn"
                      onPress={handleRetry}
                      className="inline-flex h-6 cursor-pointer items-center gap-1 rounded border border-[var(--border)] px-2 text-[10px] font-medium text-[var(--foreground)] hover:border-[var(--accent)]"
                    >
                      <RotateCcw size={10} />
                      <span>Retry</span>
                    </Button>
                  </div>
                )}

                {showProposalLink && (
                  <div className="mt-2 border-t border-[var(--border)] pt-2">
                    <Button
                      type="button"
                      variant="secondary"
                      data-testid="open-proposal-inbox-btn"
                      onPress={() => navigate('/agent-console')}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[var(--accent)]/50 bg-[var(--accent)]/10 px-2.5 py-1 text-[11px] font-medium text-[var(--accent)] transition hover:bg-[var(--accent)]/20"
                    >
                      <Inbox size={12} />
                      <span>Open Proposal Inbox</span>
                    </Button>
                  </div>
                )}
              </div>
            );
          })}

          {pendingQuestion && (
            <ClarificationCard
              question={pendingQuestion}
              disabled={streaming}
              onAnswer={(answer, toolCallId) => {
                void sendMessage(answer, { toolCallId });
              }}
            />
          )}

          {status && (
            <div
              role="status"
              data-testid="agent-stream-status"
              className="inline-flex items-center gap-2 rounded-full border border-[var(--accent)]/40 bg-[var(--accent)]/10 px-3 py-1 text-[11px] font-medium text-[var(--foreground)]"
            >
              <Loader2
                size={12}
                className="shrink-0 animate-spin text-[var(--accent)]"
                aria-hidden="true"
              />
              <span>{formatStatusLabel(status)}</span>
            </div>
          )}

          <div ref={endRef} />
        </div>
      </ScrollArea>

      {error && (
        <div
          role="alert"
          data-testid="agent-chat-error"
          className="mx-2 mb-1.5 flex items-center justify-between gap-2 rounded-md border border-red-500/40 bg-red-500/10 px-2.5 py-1.5 text-[11px] text-red-400"
        >
          <span className="min-w-0 flex-1">{error}</span>
          {failedPrompt &&
            !streaming &&
            !messages.some((msg) => msg.failed) && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                data-testid="agent-retry-btn"
                onPress={handleRetry}
                className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded border border-red-500/40 bg-red-500/10 px-2 text-[10px] font-medium text-red-300 hover:bg-red-500/20"
              >
                <RotateCcw size={10} />
                <span>Retry</span>
              </Button>
            )}
        </div>
      )}

      {/* Composer */}
      <footer className="flex-none border-t border-[var(--border)] p-2">
        <div
          data-testid="agent-context-model-pill"
          className="mb-1.5 flex items-center justify-between gap-2 rounded-full border border-[var(--border)] bg-[var(--background)] px-2.5 py-0.5 text-[10px] text-[var(--muted)]"
        >
          <span
            data-testid="agent-chart-context"
            className="inline-flex min-w-0 items-center gap-1 truncate font-mono text-[var(--foreground)]"
          >
            <span className="truncate">{symbol || 'Chart'}</span>
            {timeframe && <span className="shrink-0">· {timeframe}</span>}
          </span>
          <span className="text-[var(--border)]" aria-hidden="true">
            |
          </span>
          <span
            data-testid="agent-active-model"
            className="inline-flex min-w-0 items-center gap-1 truncate"
          >
            <Cpu
              size={10}
              className="shrink-0 text-[var(--accent)]"
              aria-hidden="true"
            />
            <span className="truncate">
              {config?.configured
                ? [formatProviderName(config.provider), config.model]
                    .filter(Boolean)
                    .join(' · ')
                : 'No LLM configured'}
            </span>
          </span>
        </div>

        <div className="flex items-end gap-1.5">
          <div className="min-w-0 flex-1">
            <TextArea
              label="Message AI Agent"
              labelHidden
              value={prompt}
              onChange={setPrompt}
              placeholder="Ask the AI Agent to analyze the chart, backtest Pine, or propose a trade…"
              inputProps={{
                onKeyDown: (event) => {
                  if (
                    event.key === 'Enter' &&
                    !event.shiftKey &&
                    !event.nativeEvent.isComposing
                  ) {
                    event.preventDefault();
                    void handleSend();
                  }
                },
              }}
            />
          </div>

          {streaming ? (
            <Button
              type="button"
              variant="secondary"
              isIconOnly
              aria-label="Stop streaming"
              onPress={handleStop}
              className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md border border-red-500/40 bg-red-500/10 text-red-400"
            >
              <Square size={12} />
            </Button>
          ) : (
            <Button
              type="button"
              variant="primary"
              isIconOnly
              aria-label="Send message"
              isDisabled={!prompt.trim()}
              onPress={() => {
                void handleSend();
              }}
              className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md bg-[var(--accent)] text-white disabled:opacity-40"
            >
              <ArrowUp size={14} />
            </Button>
          )}
        </div>
      </footer>
    </div>
  );
}
