import { FolderClock, Pencil, Plus, Save, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  ControlButton,
  ControlInput,
} from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import {
  ANALYSES_CHANGED_EVENT,
  deleteDrawingAnalysis,
  getCachedDrawingAnalyses,
  getDrawingAnalysis,
  listDrawingAnalyses,
  retryDrawingAnalyses,
  type SavedAnalysisMeta,
} from '../../../services/drawingAnalyses.ts';
import { useAuthStore } from '../../../services/store/store.tsx';
import type { ChartAnalysisHost } from '../chart-analysis-context/ChartAnalysisContext.tsx';
import { CHART_CONTROL, CHART_ICON_CONTROL } from '../chartControlStyles.ts';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import {
  ANALYSIS_DRAFT_CHANGED,
  hasLocalAnalysisEdits,
} from '../useDrawingAnalysisWorkspace.ts';
import { TerminalText } from '../../../i18n/TerminalText.tsx';

/** Mounted only while the Analyses tab is visible; rows load metadata, never drawing bodies. */
export function DrawingAnalysisLibrary({
  host,
  onClose,
}: {
  host: ChartAnalysisHost | null;
  onClose: () => void;
}) {
  const text = useTerminalText();
  const owner = useAuthStore((state) => state.user?.id ?? null);
  const symbol = host?.symbol ?? '';
  const [name, setName] = useState(
    host?.current?.name ??
      `${symbol} · ${host?.timeframe ?? ''} · ${new Date().toLocaleString()}`,
  );
  const [items, setItems] = useState<SavedAnalysisMeta[]>(() =>
    getCachedDrawingAnalyses(symbol),
  );
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [deleting, setDeleting] = useState<string>();
  const [, refreshDrafts] = useState(0);
  const mounted = useRef(true);
  const latestHost = useRef(host);
  latestHost.current = host;
  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    setName(
      host?.current?.name ??
        `${symbol} · ${host?.timeframe ?? ''} · ${new Date().toLocaleString()}`,
    );
    setError('');
    setMessage('');
  }, [host?.current?.id, symbol]);
  useEffect(() => {
    const refresh = () => setItems(getCachedDrawingAnalyses(symbol));
    const drafts = () => refreshDrafts((value) => value + 1);
    window.addEventListener(ANALYSES_CHANGED_EVENT, refresh);
    window.addEventListener('storage', refresh);
    window.addEventListener(ANALYSIS_DRAFT_CHANGED, drafts);
    let cancelled = false;
    setLoading(true);
    if (host) {
      listDrawingAnalyses(symbol)
        .then((saved) => {
          if (!cancelled) {
            setItems(saved);
          }
        })
        .catch((e) => {
          if (!cancelled) {
            setError(String(e.message ?? e));
          }
        })
        .finally(() => {
          if (!cancelled) {
            setLoading(false);
          }
        });
    }

    return () => {
      cancelled = true;
      window.removeEventListener(ANALYSES_CHANGED_EVENT, refresh);
      window.removeEventListener('storage', refresh);
      window.removeEventListener(ANALYSIS_DRAFT_CHANGED, drafts);
    };
  }, [symbol, owner]);
  if (!host) {
    return (
      <p className="p-4 text-xs text-muted-foreground">
        {text('Select a chart to manage its analyses.')}
      </p>
    );
  }
  const disabled = busy || host.saving;
  const canSave =
    !!name.trim() && (!!host.current || host.drawings.length > 0) && !disabled;
  const save = async (options: { asNew?: boolean; startNew?: boolean } = {}) => {
    setError('');
    setMessage('');
    try {
      const result = await host.save({ name, ...options });
      if (!mounted.current || latestHost.current?.scope !== host.scope) {
        return;
      }
      if (result.startedNew) {
        onClose();

        return;
      }
      setMessage(
        result.meta.status === 'pending'
          ? 'Saved on this device. Waiting to sync; your drawings were kept.'
          : result.changedDuringSave
            ? 'Analysis saved. Newer edits remain on the chart.'
            : host.current && !options.asNew
              ? 'Changes saved to this analysis.'
              : 'New analysis saved.',
      );
    } catch (e) {
      if (mounted.current) {
        setError(e instanceof Error ? e.message : 'Could not save this analysis.');
      }
    }
  };
  const open = async (id: string) => {
    setBusy(true);
    setError('');
    try {
      const analysis = await getDrawingAnalysis(symbol, id);
      if (mounted.current && latestHost.current?.scope === host.scope) {
        host.open(analysis);
        onClose();
      }
    } catch (e) {
      if (mounted.current) {
        setError(e instanceof Error ? e.message : 'Could not open this analysis.');
      }
    } finally {
      if (mounted.current) {
        setBusy(false);
      }
    }
  };
  const remove = async (id: string) => {
    setBusy(true);
    setError('');
    try {
      await deleteDrawingAnalysis(symbol, id);
      if (mounted.current) {
        host.deleted(id);
        setDeleting(undefined);
      }
    } catch (e) {
      if (mounted.current) {
        setError(e instanceof Error ? e.message : 'Could not delete this analysis.');
      }
    } finally {
      if (mounted.current) {
        setBusy(false);
      }
    }
  };

  return (
    <div className="space-y-3 p-3">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="font-medium">
          {symbol}{' '}
          <span className="font-normal text-muted-foreground">· {host.timeframe}</span>
        </span>
        <span className="text-[11px] text-muted-foreground">
          {host.drawings.length} {text('drawings')}
        </span>
      </div>
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        <TerminalText
          label={
            'Save drawing analyses for this symbol. Open a saved analysis to edit it; your current chart is kept separately.'
          }
        />
      </p>
      <form
        className="space-y-2 rounded border border-border bg-secondary/30 p-2.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (canSave) {
            void save();
          }
        }}
      >
        <label className="block text-[11px] text-muted-foreground">
          {text(host.current ? 'Editing saved analysis' : 'Save current drawings')}
          <ControlInput
            aria-label={text('Analysis name')}
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="mt-1 h-8 w-full rounded-sm border border-input bg-background px-2 text-xs text-foreground outline-none focus:border-primary"
          />
        </label>
        <div className="flex flex-wrap items-center gap-1.5">
          <ControlButton
            type="submit"
            disabled={!canSave}
            className={`${CHART_CONTROL} !h-7 !min-h-0 !px-2 !text-[11px] bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-40`}
          >
            <Save className="h-3.5 w-3.5" />
            {text(
              host.saving ? 'Saving…' : host.current ? 'Save changes' : 'Save analysis',
            )}
          </ControlButton>
          {host.current ? (
            <ControlButton
              type="button"
              disabled={!canSave}
              onClick={() => void save({ asNew: true })}
              className={`${CHART_CONTROL} !h-7 !min-h-0 !px-2 !text-[11px] disabled:opacity-40`}
            >
              <Plus className="h-3.5 w-3.5" />
              {text('Save as new')}
            </ControlButton>
          ) : (
            host.canStartNew && (
              <ControlButton
                type="button"
                disabled={!canSave}
                onClick={() => void save({ startNew: true })}
                className={`${CHART_CONTROL} !h-7 !min-h-0 !px-2 !text-[11px] disabled:opacity-40`}
              >
                {text('Save & start new')}
              </ControlButton>
            )
          )}
        </div>
        {host.current && (
          <div className="flex items-center justify-between text-[10px] text-muted-foreground">
            <span>{text(host.current.dirty ? 'Unsaved changes' : 'Saved version')}</span>
            <ControlButton
              type="button"
              disabled={disabled}
              onClick={() => {
                host.close();
                onClose();
              }}
              className="hover:text-foreground"
            >
              {text('Back to current')}
            </ControlButton>
          </div>
        )}
      </form>
      {error && (
        <p
          role="alert"
          className="text-[11px] text-destructive"
        >
          {text(error)}
        </p>
      )}
      {host.draftError && (
        <p
          role="alert"
          className="text-[11px] text-destructive"
        >
          {text(host.draftError)}
        </p>
      )}
      {message && (
        <p
          role="status"
          className="text-[11px] text-muted-foreground"
        >
          {text(message)}
        </p>
      )}
      <div className="flex items-center justify-between border-t border-border pt-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
        <span>{text('Saved analyses')}</span>
        <span>{items.length}</span>
      </div>
      {loading && !items.length && (
        <p className="py-2 text-xs text-muted-foreground">{text('Loading analyses…')}</p>
      )}
      {!loading && !items.length && (
        <div className="flex flex-col items-center gap-1.5 py-5 text-muted-foreground">
          <FolderClock className="h-6 w-6 stroke-1" />
          <span className="text-xs">
            {text('No saved analyses for')} {symbol}
          </span>
        </div>
      )}
      <div
        className="space-y-1"
        aria-label={text('Saved analysis list')}
      >
        {items.map((item) => {
          const current = host.current?.id === item.id;
          const dirty = current
            ? host.current?.dirty
            : hasLocalAnalysisEdits(owner, symbol, item.id);

          return (
            <div
              key={item.id}
              className={`rounded border p-2 ${current ? 'border-primary/35 bg-primary/5' : 'border-transparent hover:bg-secondary/60'}`}
            >
              <div className="flex items-center gap-2">
                <ControlButton
                  type="button"
                  aria-label={`${text('Open analysis')} ${item.name}`}
                  disabled={disabled}
                  onClick={() => void open(item.id)}
                  className="flex min-w-0 flex-1 items-center gap-2 text-left disabled:opacity-50"
                >
                  <Pencil className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0">
                    <span className="block truncate text-xs font-medium">
                      {item.name}
                    </span>
                    <span className="block text-[10px] text-muted-foreground">
                      {item.timeframe} · {item.drawingCount} {text('drawings')} ·{' '}
                      {new Date(item.updatedAt ?? item.createdAt).toLocaleDateString()}
                    </span>
                  </span>
                </ControlButton>
                <ControlButton
                  type="button"
                  aria-label={`${text('Delete analysis')} ${item.name}`}
                  disabled={disabled}
                  onClick={() => setDeleting(deleting === item.id ? undefined : item.id)}
                  className={`${CHART_ICON_CONTROL} !h-6 !w-6 shrink-0 text-muted-foreground hover:text-destructive`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </ControlButton>
              </div>
              {(current ||
                dirty ||
                item.status === 'pending' ||
                item.status === 'device' ||
                item.status === 'workspace') && (
                <div className="mt-1 flex flex-wrap gap-2 pl-5 text-[10px] text-muted-foreground">
                  {current && <span className="text-primary">{text('Editing')}</span>}
                  {dirty && <span>{text('Unsaved changes')}</span>}
                  {(item.status === 'device' || item.status === 'workspace') && (
                    <span>{text('Saved with workspace')}</span>
                  )}
                  {item.status === 'pending' && (
                    <ControlButton
                      type="button"
                      disabled={disabled}
                      onClick={() => void retryDrawingAnalyses(symbol)}
                    >
                      {text('Waiting to sync')} · {text('Retry')}
                    </ControlButton>
                  )}
                </div>
              )}
              {deleting === item.id && (
                <div className="mt-2 space-y-1 border-t border-border pt-2 text-[11px]">
                  <p>
                    {text('Delete this saved analysis')}
                    {dirty ? ` ${text('and its unsaved changes')}` : ''}?
                  </p>
                  <div className="flex gap-3">
                    <ControlButton
                      type="button"
                      disabled={disabled}
                      onClick={() => void remove(item.id)}
                      className="text-destructive"
                    >
                      {text('Delete analysis')}
                    </ControlButton>
                    <ControlButton
                      type="button"
                      disabled={disabled}
                      onClick={() => setDeleting(undefined)}
                      className="text-muted-foreground"
                    >
                      {text('Cancel')}
                    </ControlButton>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
