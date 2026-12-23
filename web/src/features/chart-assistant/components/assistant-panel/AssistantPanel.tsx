import { useContext, useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  Code2,
  Eraser,
  PencilRuler,
  Settings2,
  Sparkles,
  Square,
  X,
  History,
  SquarePen,
} from 'lucide-react';
import {
  Button,
  Popover,
  ScrollArea,
  Tabs,
  TextArea,
  Tooltip,
} from '../../../../shared/ui/index.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import { useChartAnalysisContext } from '../../../terminal/pages/trading/chart-analysis-context/helpers.ts';
import { TerminalIndicatorContext } from '../../../terminal/integration/IndicatorContext.tsx';
import { PineClient } from '../../../pine/runtime/client.ts';
import { savePineSource } from '../../../pine/model/instances.ts';
import { pineBars } from '../../../pine/runtime/bars.ts';
import type { PineMeta } from '../../../pine/runtime/types.ts';
import { TIMEFRAME_MS } from '../../../chart/timeframes.ts';
import { isPineRequest } from '../../model/pine-guide.ts';
import {
  MAX_PINE_REPAIRS,
  pineRepairFeedback,
  runPineProposalLoop,
} from '../../model/pine-repair.ts';
import { useAssistantConnection } from '../../model/connections.ts';
import { askAssistant } from '../../model/api.ts';
import { prepareDrawingEdits } from '../../model/drawings.ts';
import { aiPalette, clearableAiDrawings } from '../../model/drawing-style.ts';
import { buildAnalysisFacts, normalizeBars } from '../../model/market-facts.ts';
import { applyGlobalAppearance } from '../../../terminal/integration/appearance.ts';
import type { ChartPreferences } from '../../../terminal/hooks/useChartPreferences.ts';
import { assistantScope } from '../../model/context.ts';
import { captureWorkspace, workspaceScope } from '../../model/workspace-context.ts';
import { modelName } from '../../model/models.ts';
import { assistantError } from '../../model/errors.ts';
import { ApiError } from '../../../../shared/api/http.ts';
import { parseProposal, type ChatMessage } from '../../model/types.ts';
import { AssistantSettings } from '../assistant-settings/AssistantSettings.tsx';
import { AssistantResult } from '../assistant-result/AssistantResult.tsx';
import { askTradingAssistant } from '../../model/trading-api.ts';
import {
  useAssistantOwner,
  useConversation,
  conversationMessages,
  type ConversationTurn as Turn,
} from '../../model/conversations.ts';
import { TradingConnection } from '../trading-connection/TradingConnection.tsx';
import { useTradingStatus } from '../trading-connection/useTradingStatus.ts';
import { AgentChatTab } from '../agent-chat-tab/AgentChatTab.tsx';
import './assistant-panel.css';

/** AI drawings follow the account's global candle colours at apply time. */
function currentAiPalette() {
  const global = applyGlobalAppearance({} as ChartPreferences);

  return aiPalette({ up: global.candleUpColor, down: global.candleDownColor });
}

export function AssistantPanelSession({
  onClose,
  source,
  onUseSource,
  diagnostics,
  mode = 'personal',
  conversationId = 'standalone',
  showCloseButton = true,
}: {
  onClose: () => void;
  source?: string;
  onUseSource?: (source: string) => void;
  diagnostics?: string;
  mode?: 'trading' | 'personal';
  conversationId?: string;
  showCloseButton?: boolean;
}) {
  const { t } = useI18n();
  const analysis = useChartAnalysisContext();
  const indicators = useContext(TerminalIndicatorContext);
  const connection = useAssistantConnection();
  const selected = connection.connections[connection.provider];
  const trading = mode === 'trading';
  const server = useTradingStatus(trading);
  const selectedModel = trading
    ? (server.status?.model ?? 'GPT-OSS 120B')
    : (connection.catalogs[connection.provider]?.models.find(
        (model) => model.id === selected.model,
      )?.name ?? modelName(selected.model));
  const host = analysis?.host;
  const scope = `${assistantScope(host)}:${workspaceScope(indicators?.layout)}`;
  const pane = indicators?.layout.panes.find(
    (item) => item.id === indicators.layout.activePaneId,
  );
  const [settings, setSettings] = useState(
    !trading && (!selected.apiKey || !selected.model),
  );
  const [prompt, setPrompt] = useState('');
  const conversation = useConversation(conversationId);
  const { turns, setTurns } = conversation;
  const [phase, setPhase] = useState('');
  const [error, setError] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);
  const job = useRef<AbortController | null>(null);
  const worker = useRef<PineClient | null>(null);
  const end = useRef<HTMLDivElement>(null);
  useEffect(
    () => () => {
      job.current?.abort();
      worker.current?.dispose();
    },
    [],
  );
  useEffect(() => {
    if (turns.length || phase) {
      end.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [turns, phase]);

  const submit = async (question = prompt, regenerate = false) => {
    if (phase || (job.current && !job.current.signal.aborted) || !question.trim()) {
      return;
    }
    if (
      trading
        ? !server.status?.configured
        : !selected.apiKey.trim() || !selected.model.trim()
    ) {
      setSettings(true);
      setError(t(trading ? 'assistantTradingNotConfigured' : 'assistantNeedConnection'));

      return;
    }
    if (
      host &&
      pane &&
      ((host.paneId && host.paneId !== pane.id) ||
        host.symbol !== pane.symbol ||
        host.timeframe !== pane.timeframe)
    ) {
      setError(t('assistantContextChanged'));

      return;
    }
    const abort = new AbortController();
    job.current = abort;
    const client = new PineClient();
    worker.current?.dispose();
    worker.current = client;
    const captured = captureWorkspace(
      indicators?.layout,
      analysis?.getHosts() ?? new Map(),
      host,
      Math.max(12_000, 235_000 - (source?.length ?? 0) - (diagnostics?.length ?? 0)),
    );
    // Deterministic, candle-verified facts: the model cites these instead of
    // eyeballing raw candles. Computed only on Send, from the bounded snapshot.
    const analysisFacts = buildAnalysisFacts(captured);
    const context = {
      ...captured,
      analysisFacts,
      pineSource: source,
      compilerFeedback: diagnostics,
    };
    const candleRanges = normalizeBars(captured.candles).map(
      ({ time, open, high, low, close }) => ({ time, open, high, low, close }),
    );
    const target = {
      scope,
      paneId: pane?.id,
      before: structuredClone(host?.drawings ?? []),
      sourceBefore: source,
      candleRanges,
      facts: analysisFacts.panes.find((item) => item.paneId === captured.targetPaneId)
        ?.facts,
    };
    const turn: Turn = {
      id: crypto.randomUUID(),
      prompt: question.trim(),
      modelLabel: trading ? undefined : selectedModel,
      ...target,
    };
    const previousTurns = regenerate ? turns.slice(0, -1) : turns;
    setTurns([...previousTurns, turn].slice(-10));
    setSettings(false);
    setPrompt('');
    setError('');
    const messages: ChatMessage[] = conversationMessages(
      previousTurns,
      trading ? 9 : 3,
      t('assistantHistoryUnavailable'),
    );
    while (messages.reduce((sum, message) => sum + message.content.length, 0) > 200_000) {
      messages.splice(0, 2);
    }
    messages.push({ role: 'user', content: question.trim() });
    const update = (patch: Partial<Turn>) => {
      if (!abort.signal.aborted) {
        setTurns((previous) =>
          previous.map((item) => (item.id === turn.id ? { ...item, ...patch } : item)),
        );
      }
    };
    // Pine is validated on the target pane's captured candles in the bounded Worker
    // (compile + one bounded run); without candles only the compile check runs.
    const bars = pineBars(normalizeBars(captured.candles));
    const seconds = host ? (TIMEFRAME_MS[host.timeframe] ?? 0) / 1000 : 0;
    const meta: PineMeta | undefined =
      host && seconds
        ? { ticker: host.symbol, tickerid: host.symbol, tfSeconds: seconds }
        : undefined;
    const validated = !!meta && bars.t.length > 0;
    const pineRequest = isPineRequest(question, {
      editor: !!onUseSource,
      repair: !!previousTurns.at(-1)?.proposal?.pine,
    });
    try {
      await runPineProposalLoop({
        messages,
        isAborted: () => abort.signal.aborted,
        onCheck: () => setPhase(t('assistantCompiling')),
        check: (pineSource) =>
          client.request(
            validated
              ? { type: 'validate', source: pineSource, bars, meta }
              : { type: 'compile', source: pineSource, ...(meta ? { meta } : {}) },
          ),
        ask: async (attemptMessages, attempt) => {
          setPhase(
            t(attempt ? 'assistantRepairing' : 'assistantThinking') +
              (attempt ? ` ${attempt}/${MAX_PINE_REPAIRS}` : ''),
          );
          // Core adds its Pine generation guide when this flag is set.
          const attemptContext = { ...context, pineRequest: pineRequest || attempt > 0 };
          const response = trading
            ? await askTradingAssistant(
                attemptMessages,
                attemptContext,
                abort.signal,
                (streamingText, sources) => update({ streamingText, sources }),
              )
            : await askAssistant(
                connection.provider,
                selected,
                attemptMessages,
                attemptContext,
                abort.signal,
              );
          if (abort.signal.aborted) {
            throw abort.signal.reason ?? new DOMException('Aborted', 'AbortError');
          }
          let proposal;
          try {
            proposal = parseProposal(response.text);
          } catch {
            throw new Error(t('assistantInvalidResponse'));
          }
          if (trading && 'sources' in response) {
            update({
              sources: response.sources,
              ...('model' in response && response.model
                ? { modelLabel: response.model }
                : {}),
              ...('rejectedDrawings' in response
                ? { screenedDrawings: response.rejectedDrawings }
                : {}),
            });
          }
          if (!trading) {
            connection.recordModel(
              connection.provider,
              selected.apiKey,
              selected.model,
              'verified',
            );
          }

          return { response, proposal };
        },
        onAttempt: ({ proposal, pine, attempt }) =>
          update(
            pine
              ? {
                  proposal,
                  compile: pine.result,
                  pineFixes: pine.fixes,
                  pineRepairs: attempt,
                  pineValidated: validated,
                  pineEmptyOutput: !!pine.emptyOutput,
                  streamingText: undefined,
                }
              : { proposal, streamingText: undefined },
          ),
      });
    } catch (cause) {
      if (!abort.signal.aborted) {
        if (
          !trading &&
          cause instanceof ApiError &&
          cause.code === 'provider_model_unavailable'
        ) {
          connection.recordModel(
            connection.provider,
            selected.apiKey,
            selected.model,
            'unavailable',
          );
          setSettings(true);
        }
        update({
          error: assistantError(cause, t),
          streamingText: undefined,
        });
      }
    } finally {
      client.dispose();
      if (job.current === abort) {
        job.current = null;
        setPhase('');
      }
    }
  };

  const apply = (turn: Turn, action: 'drawings' | 'pine' | 'editor') => {
    setError('');
    try {
      if (turn.scope !== scope || turn.paneId !== pane?.id) {
        throw new Error(t('assistantContextChanged'));
      }
      if (action === 'editor') {
        if (source !== turn.sourceBefore) {
          throw new Error(t('assistantCodeChanged'));
        }
        if (turn.proposal?.pine) {
          onUseSource?.(turn.proposal.pine.source);
        }
      } else if (action === 'pine') {
        if (
          !pane ||
          !indicators ||
          !turn.compile?.ok ||
          !turn.proposal?.pine ||
          turn.pineApplied
        ) {
          return;
        }
        indicators.onChange(pane.id, [
          ...pane.indicators,
          savePineSource(turn.proposal.pine.source, turn.compile),
        ]);
        setTurns((previous) =>
          previous.map((item) =>
            item.id === turn.id ? { ...item, pineApplied: true } : item,
          ),
        );
      } else if (action === 'drawings') {
        if (!host?.tools || !turn.proposal || turn.drawingApplied) {
          return;
        }
        const edits = prepareDrawingEdits(
          turn.proposal.drawings,
          turn.before,
          host.drawings,
          host.timeframe,
          turn.candleRanges ?? [],
          { facts: turn.facts, palette: currentAiPalette() },
        );
        for (const edit of edits) {
          if (edit.operation === 'remove') {
            host.tools.remove(edit.id);
          } else if (edit.operation === 'add') {
            host.tools.add(edit.drawing!);
          } else {
            host.tools.update(edit.drawing!);
          }
        }
        setTurns((previous) =>
          previous.map((item) =>
            item.id === turn.id ? { ...item, drawingApplied: true } : item,
          ),
        );
      }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '';
      setError(
        message === 'assistantDrawingChanged'
          ? t('assistantDrawingChanged')
          : message === 'assistantInvalidAnchor'
            ? t('assistantInvalidAnchor')
            : message === 'assistantInvalidDrawing'
              ? t('assistantInvalidDrawing')
              : message === 'assistantTooManyDrawings'
                ? t('assistantTooManyDrawings')
                : message || t('assistantRequestFailed'),
      );
    }
  };
  const aiDrawings = clearableAiDrawings(host?.drawings ?? []);
  const clearAiDrawings = () => {
    if (!host?.tools) {
      return;
    }
    setError('');
    for (const drawing of aiDrawings) {
      host.tools.remove(drawing.id);
    }
  };
  const suggestions = [
    { key: 'assistantAnalyze' as const, icon: Sparkles },
    { key: 'assistantMarkLevels' as const, icon: PencilRuler },
    { key: 'assistantWritePine' as const, icon: Code2 },
    ...(source ? [{ key: 'assistantFixPine' as const, icon: Code2 }] : []),
  ];

  return (
    <div className="assistant-panel zt-popup">
      <header className="assistant-panel__header">
        <div className="assistant-panel__context">
          <div
            className="assistant-panel__charts"
            aria-label={t('assistantWorkspaceContext')}
          >
            {indicators?.layout.panes.map((item) => (
              <span
                key={item.id}
                data-active={item.id === pane?.id}
              >
                <i
                  className="assistant-panel__dot"
                  aria-hidden="true"
                />
                <span className="assistant-panel__chart-symbol">{item.symbol}</span>
                <small>{item.timeframe}</small>
              </span>
            )) ?? <span className="assistant-panel__chart-fallback">Pine Script</span>}
          </div>
        </div>
        <div className="assistant-panel__tools">
          {!!host?.tools && (
            <Tooltip
              content={t('assistantClearAiDrawings')}
              placement="bottom"
            >
              <Button
                variant="ghost"
                isIconOnly
                aria-label={t('assistantClearAiDrawings')}
                isDisabled={!aiDrawings.length}
                onPress={clearAiDrawings}
              >
                <Eraser size={13} />
              </Button>
            </Tooltip>
          )}
          <Tooltip
            content={t('assistantNewConversation')}
            placement="bottom"
          >
            <Button
              variant="ghost"
              isIconOnly
              aria-label={t('assistantNewConversation')}
              isDisabled={!!phase || !turns.length}
              onPress={() => {
                conversation.startNew();
                setError('');
              }}
            >
              <SquarePen size={13} />
            </Button>
          </Tooltip>
          <Popover
            label={t('assistantHistory')}
            isOpen={historyOpen}
            onOpenChange={setHistoryOpen}
            triggerIcon={<History size={13} />}
            triggerClassName="assistant-history-trigger"
            className="assistant-history-menu"
            placement="bottom end"
            tooltipPlacement="bottom"
            headingHidden
          >
            {conversation.archives.length ? (
              conversation.archives.map((archive) => (
                <Button
                  className="assistant-history-item"
                  key={archive.id}
                  variant="ghost"
                  isDisabled={!!phase}
                  onPress={() => {
                    conversation.openArchive(archive.id);
                    setHistoryOpen(false);
                  }}
                >
                  {archive.title}
                </Button>
              ))
            ) : (
              <p>{t('assistantNoHistory')}</p>
            )}
          </Popover>
          {!trading && (
            <Tooltip
              content={t('assistantConnection')}
              placement="bottom"
            >
              <Button
                variant="ghost"
                isIconOnly
                aria-label={t('assistantConnection')}
                aria-expanded={settings}
                onPress={() => setSettings(!settings)}
              >
                <Settings2 size={14} />
              </Button>
            </Tooltip>
          )}
          {showCloseButton && (
            <Tooltip
              content={t('assistantClose')}
              placement="bottom end"
            >
              <Button
                variant="ghost"
                isIconOnly
                aria-label={t('assistantClose')}
                onPress={onClose}
              >
                <X
                  size={14}
                  strokeWidth={1.7}
                />
              </Button>
            </Tooltip>
          )}
        </div>
      </header>
      <ScrollArea
        label={t('assistantConversation')}
        className="assistant-panel__scroll"
        autoPadding
        scrollbarGap={2}
      >
        {trading && <TradingConnection {...server} />}
        {!trading && settings && <AssistantSettings key={connection.provider} />}
        {!turns.length && (
          <div className="assistant-panel__empty">
            <div className="assistant-panel__welcome">
              <span
                className="assistant-panel__welcome-icon"
                aria-hidden="true"
              >
                <Sparkles
                  size={20}
                  strokeWidth={1.5}
                />
              </span>
              <h3>{t(trading ? 'assistantTradingTab' : 'assistantPersonalTab')}</h3>
              <p>{t('assistantPromptPlaceholder')}</p>
            </div>
            <div className="assistant-panel__suggestions">
              {suggestions.map(({ key, icon: Icon }) => (
                <Button
                  key={key}
                  className="assistant-panel__suggestion"
                  variant="ghost"
                  onPress={() => setPrompt(t(key))}
                >
                  <Icon
                    size={14}
                    strokeWidth={1.7}
                    aria-hidden="true"
                  />
                  <span>{t(key)}</span>
                </Button>
              ))}
            </div>
          </div>
        )}
        {turns.map((turn, index) => (
          <AssistantResult
            key={turn.id}
            turn={turn}
            busy={!!phase}
            hasEditor={!!onUseSource}
            canApplyDrawings={!!host?.tools}
            canApplyPine={!!pane && !!indicators}
            onUseCode={() => apply(turn, 'editor')}
            onApplyCode={() => apply(turn, 'pine')}
            onApplyDrawings={() => apply(turn, 'drawings')}
            onRepair={() =>
              void submit(
                t('assistantFixPine') +
                  '\n' +
                  pineRepairFeedback(
                    turn.proposal?.pine?.source ?? '',
                    turn.compile?.errors ?? [],
                    0,
                  ),
              )
            }
            onRegenerate={
              index === turns.length - 1
                ? () => void submit(turn.prompt, true)
                : undefined
            }
          />
        ))}
        {!!phase && (
          <div
            className="assistant-panel__progress"
            role="status"
          >
            <span className="assistant-panel__thinking-mark">
              <Sparkles size={14} />
            </span>
            <span>
              <strong>{t('assistantTitle')}</strong>
              <span>{phase}</span>
            </span>
            <span
              className="assistant-panel__typing"
              aria-hidden="true"
            >
              <i />
              <i />
              <i />
            </span>
          </div>
        )}
        <div ref={end} />
      </ScrollArea>
      {error && (
        <p
          className="assistant-panel__error"
          role="alert"
        >
          {error}
        </p>
      )}
      <footer className="assistant-panel__composer">
        <div className="assistant-panel__input">
          <TextArea
            label={t('assistantPrompt')}
            labelHidden
            value={prompt}
            onChange={setPrompt}
            placeholder={t('assistantPromptPlaceholder')}
            inputProps={{
              onKeyDown: (event) => {
                if (
                  event.key === 'Enter' &&
                  !event.shiftKey &&
                  !event.nativeEvent.isComposing
                ) {
                  event.preventDefault();
                  void submit();
                }
              },
            }}
          />
        </div>
        <div className="assistant-panel__composer-actions">
          <span className="assistant-panel__model-label">
            {selectedModel || t('assistantChooseModel')}
          </span>
          {phase ? (
            <Button
              variant="secondary"
              className="assistant-panel__send assistant-panel__send--stop"
              isIconOnly
              aria-label={t('assistantStop')}
              onPress={() => {
                job.current?.abort();
                worker.current?.dispose();
                setPhase('');
              }}
            >
              <Square size={12} />
            </Button>
          ) : (
            <Button
              className="assistant-panel__send"
              isIconOnly
              aria-label={t('assistantSend')}
              onPress={() => void submit()}
              isDisabled={!prompt.trim() || (trading && !server.status?.configured)}
            >
              <ArrowUp size={15} />
            </Button>
          )}
        </div>
      </footer>
    </div>
  );
}

export function AssistantPanel(props: {
  onClose: () => void;
  source?: string;
  onUseSource?: (source: string) => void;
  diagnostics?: string;
}) {
  const { t } = useI18n();
  const analysis = useChartAnalysisContext();
  const connection = useAssistantConnection();
  const indicators = useContext(TerminalIndicatorContext);
  const owner = useAssistantOwner();
  const [tab, setTab] = useState('trading');
  const surface = props.onUseSource ? 'editor' : 'chart';
  const identity = `${owner}:${surface}:${assistantScope(analysis?.host)}:${workspaceScope(indicators?.layout)}`;
  const activePane = indicators?.layout.panes.find(
    (item) => item.id === indicators.layout.activePaneId,
  );
  const activeSymbol = activePane?.symbol ?? analysis?.host?.symbol;
  const activeTimeframe = activePane?.timeframe ?? analysis?.host?.timeframe;

  return (
    <section
      className="assistant-shell"
      aria-label={t('assistantTitle')}
    >
      <div className="assistant-shell__tabs">
        <div className="assistant-shell__switch">
          <Tabs
            label={t('assistantModes')}
            value={tab}
            onChange={setTab}
            items={[
              { id: 'trading', label: t('assistantTradingTab') },
              { id: 'personal', label: t('assistantPersonalTab') },
              { id: 'agent', label: 'AI Agent' },
            ]}
          />
        </div>
        <div className="assistant-shell__actions">
          <Tooltip
            content={t('assistantClose')}
            placement="bottom end"
          >
            <Button
              variant="ghost"
              isIconOnly
              className="assistant-shell__close"
              aria-label={t('assistantClose')}
              onPress={props.onClose}
            >
              <X
                size={14}
                strokeWidth={1.7}
              />
            </Button>
          </Tooltip>
        </div>
      </div>
      <div
        className="assistant-shell__pane"
        hidden={tab !== 'trading'}
      >
        <AssistantPanelSession
          key={`${identity}:trading`}
          conversationId={`${identity}:trading`}
          mode="trading"
          {...props}
          showCloseButton={false}
        />
      </div>
      <div
        className="assistant-shell__pane"
        hidden={tab !== 'personal'}
      >
        <AssistantPanelSession
          key={`${identity}:personal:${connection.provider}`}
          conversationId={`${identity}:personal:${connection.provider}`}
          mode="personal"
          {...props}
          showCloseButton={false}
        />
      </div>
      <div
        className="assistant-shell__pane"
        hidden={tab !== 'agent'}
      >
        <AgentChatTab
          symbol={activeSymbol}
          timeframe={activeTimeframe}
        />
      </div>
    </section>
  );
}
