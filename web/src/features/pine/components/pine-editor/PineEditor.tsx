import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import {
  Check,
  Circle,
  Code2,
  Download,
  Info,
  LoaderCircle,
  Maximize2,
  Minimize2,
  Play,
  RotateCcw,
  Search,
  Sparkles,
  Upload,
  Wand2,
  WrapText,
} from 'lucide-react';
import {
  Alert,
  Button,
  FileButton,
  Modal,
  SkeletonBlock,
  Tooltip,
} from '../../../../shared/ui/index.ts';
import { ApiError } from '../../../../shared/api/http.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import { fixPineScript } from '../../../agent-console/chatApi.ts';
import type { IndicatorInstance } from '../../../indicators/registry/types.ts';
import { indicatorDefinition } from '../../../indicators/registry/index.ts';
import {
  DEFAULT_PINE_SOURCE,
  isPineIndicator,
  pineDocument,
  savePineSource,
} from '../../model/instances.ts';
import { indicatorPineSource } from '../../sources/catalog.ts';
import { PineClient } from '../../runtime/client.ts';
import { cn } from '../../../../shared/lib/cn.ts';
import { PINE_SOURCE_LIMIT } from '../../runtime/limits.ts';
import type { PineResult } from '../../runtime/types.ts';
import type { PineCodeInputHandle } from '../pine-code-input/PineCodeInput.tsx';
import './pine-editor.css';

const PineCodeInput = lazy(() =>
  import('../pine-code-input/PineCodeInput.tsx').then((module) => ({
    default: module.PineCodeInput,
  })),
);
const AssistantPanel = lazy(() =>
  import('../../../chart-assistant/components/assistant-panel/AssistantPanel.tsx').then(
    (module) => ({ default: module.AssistantPanel }),
  ),
);

function parseContextLabel(contextLabel?: string): {
  symbol?: string;
  timeframe?: string;
} {
  if (!contextLabel) {
    return {};
  }
  const parts = contextLabel
    .split(/[·|/]/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length >= 2) {
    return { symbol: parts[0], timeframe: parts[1] };
  }
  if (parts.length === 1) {
    return { symbol: parts[0] };
  }

  return {};
}

export function PineEditor({
  instance,
  onApply,
  onClose,
  contextLabel,
  symbol,
  timeframe,
}: {
  instance?: IndicatorInstance;
  contextLabel?: string;
  symbol?: string;
  timeframe?: string;
  onApply: (instance: IndicatorInstance) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const codeInput = useRef<PineCodeInputHandle>(null);
  const [position, setPosition] = useState({ line: 1, column: 1 });
  const [expanded, setExpanded] = useState(false);
  const [wrapLines, setWrapLines] = useState(false);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const native = !!instance && !isPineIndicator(instance);
  const [source, setSource] = useState(() =>
    instance && !native ? pineDocument(instance).source : DEFAULT_PINE_SOURCE,
  );
  const [loading, setLoading] = useState(native);
  const baseline = useRef(source);
  const [reference, setReference] = useState(false);
  const [nativeLibrary, setNativeLibrary] = useState(false);
  const [checking, setChecking] = useState(false);
  const [fileError, setFileError] = useState(false);
  const [autoFixing, setAutoFixing] = useState(false);
  const [autoFixError, setAutoFixError] = useState<string | null>(null);
  const [autoFixSuccess, setAutoFixSuccess] = useState<string | null>(null);
  const [sourceBeforeAutoFix, setSourceBeforeAutoFix] = useState<string | null>(null);
  const [checked, setChecked] = useState<{ source: string; result: PineResult } | null>(
    null,
  );
  const client = useRef<PineClient | null>(null);
  const generation = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    const current = new PineClient();
    client.current = current;
    let active = true;
    mounted.current = true;
    if (native && instance) {
      void indicatorPineSource(instance)
        .then((result) => {
          if (active && result) {
            baseline.current = result.source;
            setSource(result.source);
            setReference(result.origin === 'reference');
            setNativeLibrary(result.origin === 'native-library');
          }
        })
        .catch(() => {})
        .finally(() => {
          if (active) {
            setLoading(false);
          }
        });
    }

    return () => {
      active = false;
      mounted.current = false;
      current.dispose();
      client.current = null;
    };
  }, [instance, native]);

  const check = async () => {
    const version = ++generation.current;
    setChecking(true);
    setAutoFixError(null);
    const result = await client.current!.request({ type: 'compile', source });
    if (mounted.current && generation.current === version) {
      setChecked({ source, result });
      setChecking(false);
    }
  };
  const valid = checked?.source === source && checked.result.ok;
  const apply = () => {
    if (valid && checked) {
      onApply(savePineSource(source, checked.result, native ? undefined : instance));
      onClose();
    }
  };
  const download = () => {
    const url = URL.createObjectURL(
      new Blob([source], { type: 'text/plain;charset=utf-8' }),
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = `${(checked?.result.decl?.title || 'indicator').replace(/[^\w -]/g, '').trim() || 'indicator'}.pine`;
    link.click();
    URL.revokeObjectURL(url);
  };
  const importSource = async (file: File) => {
    try {
      if (file.size > PINE_SOURCE_LIMIT * 4) {
        throw new Error('Source too large');
      }
      const next = await file.text();
      if (next.length > PINE_SOURCE_LIMIT) {
        throw new Error('Source too large');
      }
      if (mounted.current) {
        generation.current++;
        setSource(next);
        setChecking(false);
        setFileError(false);
      }
    } catch {
      if (mounted.current) {
        setFileError(true);
      }
    }
  };

  const diagnostic = checked?.source === source ? checked.result.errors?.[0] : undefined;
  const title = checked?.result.decl?.title
    ? checked.result.decl.title
    : instance
      ? native
        ? (indicatorDefinition(instance.definitionId)?.name ?? t('pineUntitled'))
        : pineDocument(instance).title
      : t('pineUntitled');
  const editSource = (value: string) => {
    generation.current++;
    setSource(value);
    setChecking(false);
    setFileError(false);
    setAutoFixError(null);
    setAutoFixSuccess(null);
  };

  const handleAutoFixPine = async () => {
    if (!diagnostic || autoFixing) {
      return;
    }

    const parsedContext = parseContextLabel(contextLabel);
    const resolvedSymbol = symbol ?? parsedContext.symbol;
    const resolvedTimeframe = timeframe ?? parsedContext.timeframe ?? '1h';
    const currentErrors =
      checked?.source === source ? (checked.result.errors ?? []) : [];

    setAutoFixing(true);
    setAutoFixError(null);
    setAutoFixSuccess(null);

    try {
      const response = await fixPineScript({
        source,
        error: currentErrors.map((item) => ({
          ...(item.line != null ? { line: item.line } : {}),
          message: item.message,
        })),
        symbol: resolvedSymbol,
        timeframe: resolvedTimeframe,
      });

      if (!mounted.current) {
        return;
      }

      if (!response.fixedSource || !response.fixedSource.trim()) {
        setAutoFixError('AI did not return a valid Pine script fix. Please try again.');

        return;
      }

      setSourceBeforeAutoFix(source);
      generation.current++;
      setSource(response.fixedSource);
      setChecking(false);
      setFileError(false);
      setAutoFixSuccess(
        response.explanation ||
          'AI đã sửa lỗi Pine Script. Hãy kiểm tra và biên dịch lại trước khi áp dụng.',
      );
    } catch (err) {
      if (!mounted.current) {
        return;
      }
      if (err instanceof ApiError && err.code === 'LLM_NOT_CONFIGURED') {
        setAutoFixError(
          err.message ||
            'LLM provider is not configured. Open LLM Settings to sign in with OpenRouter or add an API key.',
        );
      } else {
        setAutoFixError(
          err instanceof Error
            ? err.message
            : 'Auto-Fix Pine với AI failed. Please try again.',
        );
      }
    } finally {
      if (mounted.current) {
        setAutoFixing(false);
      }
    }
  };

  const handleUndoAutoFix = () => {
    if (sourceBeforeAutoFix === null) {
      return;
    }
    const previous = sourceBeforeAutoFix;
    setSourceBeforeAutoFix(null);
    editSource(previous);
  };

  return (
    <Modal
      label={t('pineEditor')}
      title={t('pineEditor')}
      closeLabel={t('close')}
      isOpen
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      hideTrigger
      hideFooter
      className={cn(
        'pine-editor',
        expanded && 'pine-editor--expanded',
        assistantOpen && 'pine-editor--assistant',
      )}
      bodyClassName="pine-editor__body"
    >
      <div className="pine-editor__document-bar">
        <div className="pine-editor__document">
          <Code2
            size={14}
            aria-hidden="true"
          />
          <Tooltip
            content={title}
            inline
          >
            <span className="pine-editor__filename">{title}</span>
          </Tooltip>
          <span className="pine-editor__extension">.pine</span>
          {source !== baseline.current && (
            <Tooltip
              content={t('pineModified')}
              inline
            >
              <span
                className="pine-editor__modified"
                aria-label={t('pineModified')}
              />
            </Tooltip>
          )}
        </div>
        {contextLabel && <span className="pine-editor__context">{contextLabel}</span>}
        <div className="pine-editor__file-actions">
          <Tooltip content={t('assistantTitle')}>
            <Button
              variant="ghost"
              isIconOnly
              aria-label={t('assistantTitle')}
              aria-pressed={assistantOpen}
              onPress={() => setAssistantOpen(!assistantOpen)}
            >
              <Sparkles size={13} />
            </Button>
          </Tooltip>
          <Tooltip content={t('pineFind')}>
            <Button
              variant="ghost"
              isIconOnly
              aria-label={t('pineFind')}
              onPress={() => codeInput.current?.openFind()}
              isDisabled={loading}
            >
              <Search size={13} />
            </Button>
          </Tooltip>
          <Tooltip content={t('pineWrapLines')}>
            <Button
              variant="ghost"
              isIconOnly
              aria-label={t('pineWrapLines')}
              aria-pressed={wrapLines}
              onPress={() => setWrapLines(!wrapLines)}
            >
              <WrapText size={13} />
            </Button>
          </Tooltip>
          <FileButton
            label={t('pineImport')}
            isDisabled={loading}
            acceptedFileTypes={['.pine', '.txt', 'text/plain']}
            icon={<Upload size={13} />}
            onSelect={(file) => void importSource(file)}
          />
          <Button
            variant="ghost"
            isIconOnly
            aria-label={t('pineDownload')}
            onPress={download}
            isDisabled={loading}
          >
            <Download size={13} />
          </Button>
          <Tooltip content={t(expanded ? 'pineRestoreEditor' : 'pineExpandEditor')}>
            <Button
              variant="ghost"
              isIconOnly
              aria-label={t(expanded ? 'pineRestoreEditor' : 'pineExpandEditor')}
              onPress={() => setExpanded(!expanded)}
            >
              {expanded ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
            </Button>
          </Tooltip>
        </div>
      </div>
      {native && (
        <div className="pine-editor__hint">
          <Info
            size={13}
            aria-hidden="true"
          />
          <span>
            {t(
              nativeLibrary
                ? 'pineNativeLibraryHint'
                : reference
                  ? 'pineReferenceHint'
                  : 'pineNativeHint',
            )}
          </span>
        </div>
      )}
      <div className="pine-editor__workspace">
        <div className="pine-editor__main">
          <div className="pine-editor__canvas">
            {loading ? (
              <SkeletonBlock height="100%" />
            ) : (
              <Suspense fallback={<SkeletonBlock height="100%" />}>
                <PineCodeInput
                  ref={codeInput}
                  label={t('pineSourceLabel')}
                  source={source}
                  onChange={editSource}
                  onPosition={setPosition}
                  errorLine={diagnostic?.line}
                  errorMessage={diagnostic?.message}
                  wrapLines={wrapLines}
                  onSubmit={() => {
                    if (valid) {
                      apply();
                    } else if (!checking) {
                      void check();
                    }
                  }}
                />
              </Suspense>
            )}
          </div>
          <div
            className="pine-editor__result"
            aria-live="polite"
          >
            {fileError && (
              <Alert
                status="danger"
                title={t('pineImport')}
              >
                {t('pineFileError')}
              </Alert>
            )}
            {checking ? (
              <span className="pine-editor__status">
                <LoaderCircle
                  size={13}
                  className="pine-editor__spinner"
                />
                {t('pineChecking')}
              </span>
            ) : diagnostic ? (
              <div className="space-y-2">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <Alert
                      status="danger"
                      title={t('pineCompile')}
                    >
                      {checked?.result.errors?.map((error, index) => (
                        <Button
                          key={index}
                          variant="ghost"
                          className="pine-editor__diagnostic"
                          onPress={() => codeInput.current?.focusLine(error.line ?? 1)}
                        >
                          {error.line ? `${t('pineLine')} ${error.line}: ` : ''}
                          {error.message}
                        </Button>
                      ))}
                    </Alert>
                  </div>
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    data-testid="pine-autofix-btn"
                    isDisabled={autoFixing || checking || loading}
                    onPress={() => {
                      void handleAutoFixPine();
                    }}
                  >
                    {autoFixing ? (
                      <LoaderCircle
                        size={13}
                        className="pine-editor__spinner"
                      />
                    ) : (
                      <Wand2 size={13} />
                    )}
                    <span>
                      {autoFixing ? 'Đang sửa Pine với AI…' : 'Auto-Fix Pine với AI'}
                    </span>
                  </Button>
                </div>
                {autoFixError && (
                  <div data-testid="pine-autofix-error">
                    <Alert
                      status="danger"
                      title="Auto-Fix Pine với AI"
                    >
                      {autoFixError}
                    </Alert>
                  </div>
                )}
              </div>
            ) : autoFixSuccess ? (
              <div
                data-testid="pine-autofix-success"
                className="flex flex-wrap items-center justify-between gap-2"
              >
                <div className="min-w-0 flex-1">
                  <Alert
                    status="success"
                    title="Auto-Fix Pine với AI"
                  >
                    {autoFixSuccess}
                  </Alert>
                </div>
                {sourceBeforeAutoFix !== null && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    data-testid="pine-autofix-undo-btn"
                    onPress={handleUndoAutoFix}
                  >
                    <RotateCcw size={12} />
                    <span>Undo</span>
                  </Button>
                )}
              </div>
            ) : valid ? (
              <span className="pine-editor__status pine-editor__status--success">
                <Check size={13} />
                {t('pineCompiled')}
                <span className="pine-editor__status-meta">
                  {t('pineInputs')}: {checked?.result.inputs?.length ?? 0}
                </span>
              </span>
            ) : (
              <span className="pine-editor__status pine-editor__status--idle">
                <Circle size={11} />
                {t('pineNotChecked')}
              </span>
            )}
            {valid && checked.result.legacyVersion != null && (
              <p className="pine-editor__strategy">
                {t('pineLegacyHint').replace(
                  '{version}',
                  String(checked.result.legacyVersion),
                )}
              </p>
            )}
            {checked?.source === source && checked.result.decl?.kind === 'strategy' && (
              <p className="pine-editor__strategy">{t('pineStrategyHint')}</p>
            )}
          </div>
          <div className="pine-editor__footer">
            <div className="pine-editor__position">
              <span>
                {t('pineLine')} {position.line}, {t('pineColumn')} {position.column}
              </span>
              <span className="pine-editor__shortcut">Ctrl / ⌘ + Enter</span>
              <span className="pine-editor__encoding">
                {t('pineSpaces')}: 4 <span>UTF-8</span> <span>Pine Script</span>
              </span>
            </div>
            <div className="pine-editor__actions">
              <Button
                variant="ghost"
                onPress={() => void check()}
                isDisabled={loading || checking}
              >
                <Code2 size={13} />
                {t('pineCompile')}
              </Button>
              <Button
                onPress={apply}
                isDisabled={!valid || checking || loading}
              >
                <Play size={13} />
                {t(native ? 'pineAddCopy' : 'pineApply')}
              </Button>
            </div>
          </div>
        </div>
        {assistantOpen && (
          <aside className="pine-editor__assistant">
            <Suspense fallback={<SkeletonBlock height="100%" />}>
              <AssistantPanel
                source={source}
                onUseSource={editSource}
                diagnostics={
                  checked?.source === source
                    ? JSON.stringify(checked.result.errors ?? [])
                    : ''
                }
                onClose={() => setAssistantOpen(false)}
              />
            </Suspense>
          </aside>
        )}
      </div>
    </Modal>
  );
}
