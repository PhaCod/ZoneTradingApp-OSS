import { ApiError } from '../../shared/api/http.ts';
import { accountRequest, refreshSession } from '../auth/api.ts';
import { sessionStore } from '../auth/session.ts';

export type LlmProvider =
  | 'openai'
  | 'gemini'
  | 'anthropic'
  | 'groq'
  | 'openrouter'
  | 'ollama';

export interface LlmConfig {
  ownerId: string;
  provider: string | null;
  model: string | null;
  baseUrl: string;
  contextWindow: number | null;
  hasApiKey: boolean;
  apiKeyPreview: string;
  updatedAt: string | null;
  configured: boolean;
  supportedProviders: string[];
}

export interface SaveLlmConfigRequest {
  provider: string;
  model?: string;
  apiKey?: string | null;
  baseUrl?: string | null;
  contextWindow?: number | null;
}

export interface ChatSessionSummary {
  id: string;
  ownerId: string;
  title: string;
  status?: string;
  pendingQuestion?: AgentQuestionEventData | null;
  createdAt: string;
  updatedAt: string;
}

export interface ChatTokenUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

export interface ChatMessageRecord {
  id: string;
  conversationId: string;
  ownerId: string;
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolCalls?: unknown[] | null;
  toolCallId?: string | null;
  toolName?: string | null;
  metadata?: {
    toolsExecuted?: string[];
    rounds?: number;
    usage?: ChatTokenUsage;
    provider?: string | null;
    model?: string | null;
    [key: string]: unknown;
  };
  createdAt: string;
}

export interface ChatSessionDetail {
  session: ChatSessionSummary;
  messages: ChatMessageRecord[];
}

export interface ChatChartContext {
  symbol?: string;
  timeframe?: string;
  workspaceId?: string;
  [key: string]: unknown;
}

export interface StreamChatRequest {
  message: string;
  sessionId?: string | null;
  toolCallId?: string | null;
  chartContext?: ChatChartContext | null;
  provider?: string | null;
  model?: string | null;
}

export interface AgentStatusEventData {
  phase: string;
  round: number;
  maxRounds: number;
  sessionId?: string;
  toolCallId?: string;
}

export interface AgentQuestionEventData {
  sessionId?: string;
  toolCallId: string;
  question: string;
  field?: string | null;
  options?: string[];
  reason?: string | null;
  allowCustom?: boolean;
}

export interface AgentTraceEventData {
  status: 'running' | 'completed' | 'error';
  tool: string;
  toolCallId: string;
  args?: Record<string, unknown>;
  durationMs: number;
  summary: string;
}

export interface AgentChunkEventData {
  delta: string;
}

export interface AgentCompleteEventData {
  sessionId: string;
  messageId: string;
  content: string;
  toolsExecuted: string[];
  rounds: number;
  usage: ChatTokenUsage;
}

export interface AgentErrorEventData {
  code: string;
  message: string;
  provider?: string;
  statusCode?: number;
}

export type AgentChatStreamEvent =
  | { event: 'status'; data: AgentStatusEventData }
  | { event: 'trace'; data: AgentTraceEventData }
  | { event: 'chunk'; data: AgentChunkEventData }
  | { event: 'question'; data: AgentQuestionEventData }
  | { event: 'complete'; data: AgentCompleteEventData }
  | { event: 'error'; data: AgentErrorEventData };

export interface StrategySpec {
  name?: string;
  symbols: string[];
  timeframe: string;
  sessionFilter?: string | null;
  indicators?: string[];
  entryLongRules?: string[];
  entryShortRules?: string[];
  exitRules: string[];
  riskPerTradePct?: number;
  pyramiding?: number;
  notes?: string;
  [key: string]: unknown;
}

export interface CompileStrategyOptions {
  maxAutofixRetries?: number;
  provider?: string | null;
  model?: string | null;
}

export interface CompileStrategyResponse {
  ok: boolean;
  spec: StrategySpec;
  source: string;
  explanation: string;
  compileAttempts: number;
  autofixAttempts: number;
  validation: Record<string, unknown>;
}

export interface SaveStrategyFromChatRequest {
  name: string;
  symbol: string;
  timeframe: string;
  engine?: string;
  lifecycleStatus?: string;
  sourceCode: string;
  notes?: string;
}

export interface FixPineRequest {
  source: string;
  diagnostics?: Record<string, unknown>[];
  symbol?: string | null;
  timeframe?: string;
  maxRetries?: number;
  provider?: string | null;
  model?: string | null;
}

export interface FixPineDiagnosticInput {
  line?: number | null;
  column?: number | null;
  message: string;
  severity?: string;
}

export interface FixPineScriptInput {
  source: string;
  error?: string | FixPineDiagnosticInput[];
  diagnostics?: Record<string, unknown>[];
  symbol?: string | null;
  timeframe?: string;
  maxRetries?: number;
  provider?: string | null;
  model?: string | null;
}

export interface FixPineResponse {
  ok: boolean;
  fixedSource: string;
  explanation: string;
  changedLines: number[];
  attempts: number;
  validation: Record<string, unknown>;
}

export async function getLlmConfig(): Promise<LlmConfig> {
  return accountRequest<LlmConfig>('/chat/llm-config');
}

export async function saveLlmConfig(body: SaveLlmConfigRequest): Promise<LlmConfig> {
  return accountRequest<LlmConfig>('/chat/llm-config', {
    method: 'PUT',
    body: JSON.stringify(body),
  });
}

export async function listChatSessions(
  limit = 50,
  offset = 0,
): Promise<ChatSessionSummary[]> {
  const data = await accountRequest<{ sessions: ChatSessionSummary[] }>(
    `/chat/sessions?limit=${encodeURIComponent(String(limit))}&offset=${encodeURIComponent(String(offset))}`,
  );

  return Array.isArray(data?.sessions) ? data.sessions : [];
}

export async function getChatSession(sessionId: string): Promise<ChatSessionDetail> {
  return accountRequest<ChatSessionDetail>(
    `/chat/sessions/${encodeURIComponent(sessionId)}`,
  );
}

export async function deleteChatSession(
  sessionId: string,
): Promise<{ deleted: boolean; id: string }> {
  return accountRequest<{ deleted: boolean; id: string }>(
    `/chat/sessions/${encodeURIComponent(sessionId)}`,
    { method: 'DELETE' },
  );
}

export async function fixPineWithAi(body: FixPineRequest): Promise<FixPineResponse> {
  return accountRequest<FixPineResponse>('/chat/fix-pine', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export async function compileStrategySpec(
  spec: StrategySpec,
  tokenOrOptions?: string | CompileStrategyOptions,
): Promise<CompileStrategyResponse> {
  if (typeof tokenOrOptions === 'string' && tokenOrOptions.trim()) {
    const response = await fetch('/api/chat/compile-strategy', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenOrOptions.trim()}`,
      },
      body: JSON.stringify({ spec }),
    });
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }

    return (await response.json()) as CompileStrategyResponse;
  }

  const options =
    tokenOrOptions && typeof tokenOrOptions === 'object' ? tokenOrOptions : undefined;

  return accountRequest<CompileStrategyResponse>('/chat/compile-strategy', {
    method: 'POST',
    body: JSON.stringify({
      spec,
      ...(options?.maxAutofixRetries !== undefined
        ? { maxAutofixRetries: options.maxAutofixRetries }
        : {}),
      ...(options?.provider ? { provider: options.provider } : {}),
      ...(options?.model ? { model: options.model } : {}),
    }),
  });
}

export async function saveStrategyFromChat(
  body: SaveStrategyFromChatRequest,
): Promise<Record<string, unknown>> {
  return accountRequest<Record<string, unknown>>('/strategies', {
    method: 'POST',
    body: JSON.stringify({
      engine: 'pine',
      lifecycleStatus: 'draft',
      ...body,
    }),
  });
}

function normalizePineDiagnostics(
  error?: string | FixPineDiagnosticInput[],
  diagnostics?: Record<string, unknown>[],
): Record<string, unknown>[] {
  const result: Record<string, unknown>[] = Array.isArray(diagnostics)
    ? [...diagnostics]
    : [];

  if (typeof error === 'string' && error.trim()) {
    result.push({ message: error.trim() });
  } else if (Array.isArray(error)) {
    for (const item of error) {
      if (item && typeof item.message === 'string' && item.message.trim()) {
        result.push({
          ...(item.line != null ? { line: item.line } : {}),
          ...(item.column != null ? { column: item.column } : {}),
          ...(item.severity ? { severity: item.severity } : {}),
          message: item.message.trim(),
        });
      }
    }
  }

  return result;
}

export async function fixPineScript(input: FixPineScriptInput): Promise<FixPineResponse> {
  const payload: FixPineRequest = {
    source: input.source,
    diagnostics: normalizePineDiagnostics(input.error, input.diagnostics),
    ...(input.symbol ? { symbol: input.symbol } : {}),
    ...(input.timeframe ? { timeframe: input.timeframe } : {}),
    ...(input.maxRetries !== undefined ? { maxRetries: input.maxRetries } : {}),
    ...(input.provider ? { provider: input.provider } : {}),
    ...(input.model ? { model: input.model } : {}),
  };

  try {
    return await fixPineWithAi(payload);
  } catch (err) {
    if (
      err instanceof ApiError &&
      (err.code === 'LLM_NOT_CONFIGURED' ||
        (err.status === 400 && /LLM_NOT_CONFIGURED/i.test(err.message)))
    ) {
      throw new ApiError(
        400,
        'LLM provider is not configured. Open LLM Settings to sign in with OpenRouter or add an API key before using Auto-Fix Pine.',
        {
          code: 'LLM_NOT_CONFIGURED',
          detail: err.detail,
        },
      );
    }
    throw err;
  }
}

function parseSseFrame(rawFrame: string): AgentChatStreamEvent | null {
  const lines = rawFrame.replace(/\r\n/g, '\n').split('\n');
  let eventName = '';
  const dataLines: string[] = [];

  for (const line of lines) {
    if (!line || line.startsWith(':')) {
      continue;
    }
    if (line.startsWith('event:')) {
      eventName = line.slice(6).trim();
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart());
    }
  }

  if (!eventName || dataLines.length === 0) {
    return null;
  }

  const rawData = dataLines.join('\n');
  try {
    const parsed: unknown = JSON.parse(rawData);
    if (!parsed || typeof parsed !== 'object') {
      return null;
    }
    if (
      eventName === 'status' ||
      eventName === 'trace' ||
      eventName === 'chunk' ||
      eventName === 'question' ||
      eventName === 'complete' ||
      eventName === 'error'
    ) {
      return {
        event: eventName,
        data: parsed,
      } as AgentChatStreamEvent;
    }
  } catch {
    return null;
  }

  return null;
}

async function parseErrorResponse(response: Response): Promise<ApiError> {
  const payload: unknown = await response.json().catch(() => null);
  const detail =
    payload && typeof payload === 'object' && 'detail' in payload
      ? (payload as { detail?: unknown }).detail
      : null;
  const structured =
    detail && typeof detail === 'object' && !Array.isArray(detail)
      ? (detail as Record<string, unknown>)
      : null;

  const code =
    structured && typeof structured.code === 'string' ? structured.code : undefined;
  const message =
    structured && typeof structured.message === 'string'
      ? structured.message
      : typeof detail === 'string'
        ? detail
        : `Chat request failed (${response.status})`;

  return new ApiError(response.status, message, {
    code,
    detail: structured ?? undefined,
  });
}

export async function streamAgentChat(
  req: StreamChatRequest,
  onEvent: (event: AgentChatStreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const session = sessionStore.getSnapshot();
  if (!session) {
    throw new ApiError(401, 'Sign in to use the AI Agent.', {
      code: 'SESSION_INVALID',
    });
  }

  const doFetch = (token: string) =>
    fetch('/api/chat/message/stream', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(req),
      signal,
    });

  let response = await doFetch(session.accessToken);
  if (response.status === 401) {
    const renewed = await refreshSession(session);
    response = await doFetch(renewed.accessToken);
  }

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  if (!response.body) {
    throw new ApiError(502, 'Empty response stream from AI Agent.', {
      code: 'AGENT_EMPTY_STREAM',
    });
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const flushFrames = () => {
    const normalized = buffer.replace(/\r\n/g, '\n');
    const parts = normalized.split('\n\n');
    buffer = parts.pop() ?? '';
    for (const part of parts) {
      const parsed = parseSseFrame(part);
      if (parsed) {
        onEvent(parsed);
      }
    }
  };

  try {
    while (!signal?.aborted) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      flushFrames();
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      const parsed = parseSseFrame(buffer);
      if (parsed) {
        onEvent(parsed);
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
