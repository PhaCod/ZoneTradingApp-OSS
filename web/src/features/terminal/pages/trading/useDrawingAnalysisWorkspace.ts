import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { terminalStorage } from '../../integration/storage.ts';
import { createUuid } from '../../lib/createUuid.ts';
import {
  saveDrawingAnalysis,
  updateDrawingAnalysis,
  type AnalysisViewport,
  type DrawingAnalysis,
} from '../../services/drawingAnalyses.ts';
import type { ChartAnalysisHost } from './chart-analysis-context/ChartAnalysisContext.tsx';
import type { DrawingLine, Timeframe } from './constants.ts';
import { pickStyle, setTypeDefault } from './drawingStyles.ts';

export const ANALYSIS_DRAFT_CHANGED = 'opencharts:analysis-draft-changed';
const DRAFT = 'opencharts:analysis-draft:';
const ACTIVE = 'opencharts:analysis-editor:';
type Draft = { analysis: DrawingAnalysis; revision: string; savedRevision: string };
type Session = {
  draft: Draft;
  originalTf: Timeframe;
  originalViewport?: AnalysisViewport;
};
type Options = {
  owner: string | null;
  symbol: string;
  timeframe: Timeframe;
  panelId: string;
  drawings: DrawingLine[];
  onAdd: (drawing: DrawingLine) => void;
  onUpdate?: (drawing: DrawingLine) => void;
  onRemove?: (id: string) => void;
  onClear?: () => void;
  onUndo?: () => void;
  onRedo?: () => void;
  getViewport: () => AnalysisViewport | undefined;
  navigate: (timeframe: Timeframe, viewport?: AnalysisViewport | null) => void;
};
const draftKey = (owner: string | null, symbol: string, id: string) =>
  DRAFT + JSON.stringify([owner, symbol, id]);

function readDraft(owner: string | null, symbol: string, id: string): Draft | null {
  try {
    const value = JSON.parse(
      terminalStorage.getItem(draftKey(owner, symbol, id)) ?? 'null',
    );

    return value?.analysis?.symbol === symbol &&
      value.analysis.id === id &&
      Array.isArray(value.analysis.drawings) &&
      value.revision &&
      value.savedRevision
      ? value
      : null;
  } catch {
    return null;
  }
}

function restore(options: Options, pointer: string): Session | null {
  try {
    const saved = JSON.parse(terminalStorage.getItem(pointer) ?? 'null');
    const draft = saved && readDraft(options.owner, options.symbol, saved.id);

    return draft
      ? {
          draft,
          originalTf: saved.originalTf ?? options.timeframe,
          originalViewport: saved.originalViewport,
        }
      : null;
  } catch {
    return null;
  }
}

export function hasLocalAnalysisEdits(
  owner: string | null,
  symbol: string,
  id: string,
): boolean {
  try {
    return (
      JSON.parse(terminalStorage.getItem(draftKey(owner, symbol, id) + ':meta') ?? 'null')
        ?.dirty === true
    );
  } catch {
    return false;
  }
}

function removeDraft(owner: string | null, symbol: string, id: string) {
  terminalStorage.removeItem(draftKey(owner, symbol, id));
  terminalStorage.removeItem(draftKey(owner, symbol, id) + ':meta');
}

export function useDrawingAnalysisWorkspace(options: Options) {
  const scope = JSON.stringify([options.owner, options.symbol, options.panelId]);
  const pointer = ACTIVE + scope;
  const [state, setState] = useState(() => ({
    scope,
    session: restore(options, pointer),
  }));
  const [saveState, setSaveState] = useState<{ scope: string; saving: boolean }>({
    scope,
    saving: false,
  });
  const [draftError, setDraftError] = useState<string>();
  const undo = useRef<Draft[]>([]);
  const redo = useRef<Draft[]>([]);
  const job = useRef<string | null>(null);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  let current = state;
  if (state.scope !== scope) {
    current = { scope, session: restore(options, pointer) };
    setState(current);
    undo.current = [];
    redo.current = [];
    job.current = null;
  }
  const session = current.session;
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const args = useRef(options);
  args.current = options;
  const saving = saveState.scope === scope && saveState.saving;
  useEffect(() => {
    const restored = sessionRef.current;
    if (restored) {
      args.current.navigate(
        restored.draft.analysis.timeframe,
        restored.draft.analysis.viewport,
      );
    }
  }, [scope]);
  useEffect(() => {
    try {
      if (!session) {
        terminalStorage.removeItem(pointer);

        return;
      }
      const { owner, symbol } = options;
      const draft = session.draft;
      const key = draftKey(owner, symbol, draft.analysis.id);
      terminalStorage.setItem(key, JSON.stringify(draft));
      terminalStorage.setItem(
        key + ':meta',
        JSON.stringify({ dirty: draft.revision !== draft.savedRevision }),
      );
      terminalStorage.setItem(
        pointer,
        JSON.stringify({
          id: draft.analysis.id,
          originalTf: session.originalTf,
          originalViewport: session.originalViewport,
        }),
      );
      setDraftError(undefined);
      window.dispatchEvent(
        new CustomEvent(ANALYSIS_DRAFT_CHANGED, {
          detail: { scope, owner, symbol, id: draft.analysis.id },
        }),
      );
    } catch {
      setDraftError(
        'Local draft storage is full. Save your analysis before closing this tab.',
      );
    }
  }, [session, pointer, scope, options.owner, options.symbol]);
  useEffect(() => {
    const refresh = (event: Event) => {
      const current = sessionRef.current;
      const detail = (
        event as CustomEvent<{
          scope: string;
          owner: string | null;
          symbol: string;
          id: string;
        }>
      ).detail;
      if (!current || scopeRef.current !== scope || detail?.scope === scope) {
        return;
      }
      if (
        detail &&
        (detail.owner !== options.owner ||
          detail.symbol !== options.symbol ||
          detail.id !== current.draft.analysis.id)
      ) {
        return;
      }
      if (
        event instanceof StorageEvent &&
        event.key !== draftKey(options.owner, options.symbol, current.draft.analysis.id)
      ) {
        return;
      }
      const updated = readDraft(options.owner, options.symbol, current.draft.analysis.id);
      if (
        !updated ||
        (updated.revision === current.draft.revision &&
          updated.savedRevision === current.draft.savedRevision)
      ) {
        return;
      }
      undo.current = [];
      redo.current = [];
      setState({ scope, session: { ...current, draft: updated } });
    };
    window.addEventListener(ANALYSIS_DRAFT_CHANGED, refresh);
    window.addEventListener('storage', refresh);

    return () => {
      window.removeEventListener(ANALYSIS_DRAFT_CHANGED, refresh);
      window.removeEventListener('storage', refresh);
    };
  }, [scope, options.owner, options.symbol]);
  const open = useCallback(
    (analysis: DrawingAnalysis) => {
      if (scopeRef.current !== scope || analysis.symbol !== args.current.symbol) {
        return;
      }
      const previous = sessionRef.current;
      const local = readDraft(args.current.owner, analysis.symbol, analysis.id);
      const revision = createUuid();
      const draft =
        local && local.revision !== local.savedRevision
          ? local
          : { analysis: structuredClone(analysis), revision, savedRevision: revision };
      const next = {
        draft,
        originalTf: previous?.originalTf ?? args.current.timeframe,
        originalViewport: previous?.originalViewport ?? args.current.getViewport(),
      };
      undo.current = [];
      redo.current = [];
      sessionRef.current = next;
      setState({ scope, session: next });
      args.current.navigate(draft.analysis.timeframe, draft.analysis.viewport);
    },
    [scope],
  );
  const close = useCallback(() => {
    if (scopeRef.current !== scope) {
      return;
    }
    const current = sessionRef.current;
    sessionRef.current = null;
    setState({ scope, session: null });
    undo.current = [];
    redo.current = [];
    terminalStorage.removeItem(pointer);
    if (current) {
      args.current.navigate(current.originalTf, current.originalViewport);
    }
  }, [scope, pointer]);
  const change = useCallback(
    (mutate: (drawings: DrawingLine[]) => DrawingLine[]) => {
      const current = sessionRef.current;
      if (!current || scopeRef.current !== scope) {
        return false;
      }
      const next = mutate(current.draft.analysis.drawings);
      if (JSON.stringify(next) === JSON.stringify(current.draft.analysis.drawings)) {
        return true;
      }
      undo.current.push(current.draft);
      if (undo.current.length > 100) {
        undo.current.shift();
      }
      redo.current = [];
      const draft = {
        ...current.draft,
        revision: createUuid(),
        analysis: {
          ...current.draft.analysis,
          drawings: [...next].sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0)),
          drawingCount: next.length,
        },
      };
      const updated = { ...current, draft };
      sessionRef.current = updated;
      setState({ scope, session: updated });

      return true;
    },
    [scope],
  );
  const add = useCallback(
    (drawing: DrawingLine) => {
      if (
        !change((items) => [
          ...items.filter((item) => item.id !== drawing.id),
          drawing,
        ]) &&
        scopeRef.current === scope
      ) {
        args.current.onAdd(drawing);
      }
    },
    [change, scope],
  );
  const update = useCallback(
    (drawing: DrawingLine) => {
      if (scopeRef.current !== scope) {
        return;
      }
      const before = sessionRef.current?.draft.analysis.drawings.find(
        (item) => item.id === drawing.id,
      );
      if (
        !change((items) =>
          items.map((item) => (item.id === drawing.id ? drawing : item)),
        ) &&
        scopeRef.current === scope
      ) {
        args.current.onUpdate?.(drawing);
      } else if (
        before &&
        JSON.stringify(pickStyle(before)) !== JSON.stringify(pickStyle(drawing))
      ) {
        setTypeDefault(drawing.type, drawing);
      }
    },
    [change, scope],
  );
  const remove = useCallback(
    (id: string) => {
      if (
        !change((items) => items.filter((item) => item.id !== id)) &&
        scopeRef.current === scope
      ) {
        args.current.onRemove?.(id);
      }
    },
    [change, scope],
  );
  const clear = useCallback(() => {
    if (!change(() => []) && scopeRef.current === scope) {
      args.current.onClear?.();
    }
  }, [change, scope]);
  const travel = useCallback(
    (back: boolean) => {
      if (scopeRef.current !== scope) {
        return;
      }
      const current = sessionRef.current;
      if (!current) {
        if (back) {
          args.current.onUndo?.();
        } else {
          args.current.onRedo?.();
        }

        return;
      }
      const from = back ? undo : redo;
      const to = back ? redo : undo;
      const draft = from.current.pop();
      if (!draft) {
        return;
      }
      to.current.push(current.draft);
      const next = { ...current, draft };
      sessionRef.current = next;
      setState({ scope, session: next });
    },
    [scope],
  );
  const undoDrawing = useCallback(() => travel(true), [travel]);
  const redoDrawing = useCallback(() => travel(false), [travel]);
  const save = useCallback<ChartAnalysisHost['save']>(
    async ({ name, asNew, startNew }) => {
      if (scopeRef.current !== scope || job.current) {
        throw new Error('An analysis save is already in progress.');
      }
      const token = createUuid();
      job.current = token;
      setSaveState({ scope, saving: true });
      const current = sessionRef.current;
      const submitted = current?.draft.analysis.drawings ?? args.current.drawings;
      const fingerprint = JSON.stringify(submitted);
      const revision = current?.draft.revision;
      const input = {
        symbol: args.current.symbol,
        name,
        timeframe: args.current.timeframe,
        drawings: submitted,
        viewport: args.current.getViewport(),
      };
      try {
        const meta =
          current && !asNew
            ? await updateDrawingAnalysis(current.draft.analysis.id, input)
            : await saveDrawingAnalysis(input);
        const changedDuringSave =
          scopeRef.current !== scope ||
          JSON.stringify(
            sessionRef.current?.draft.analysis.drawings ?? args.current.drawings,
          ) !== fingerprint;
        let startedNew = false;
        if (scopeRef.current === scope) {
          const latest = sessionRef.current;
          if (current && latest?.draft.analysis.id === current.draft.analysis.id) {
            const analysis = {
              ...latest.draft.analysis,
              id: meta.id,
              name: meta.name,
              timeframe: meta.timeframe,
              createdAt: meta.createdAt,
              updatedAt: meta.updatedAt,
            };
            const draft = { ...latest.draft, analysis, savedRevision: revision! };
            const next = { ...latest, draft };
            sessionRef.current = next;
            setState({ scope, session: next });
            if (meta.id !== current.draft.analysis.id) {
              removeDraft(args.current.owner, input.symbol, current.draft.analysis.id);
            }
          } else if (
            !current &&
            startNew &&
            !changedDuringSave &&
            meta.status !== 'pending'
          ) {
            args.current.onClear?.();
            startedNew = true;
          }
        }

        return { meta, startedNew, changedDuringSave };
      } finally {
        if (job.current === token) {
          job.current = null;
          if (scopeRef.current === scope) {
            setSaveState({ scope, saving: false });
          }
        }
      }
    },
    [scope],
  );
  const deleted = useCallback(
    (id: string) => {
      if (scopeRef.current !== scope) {
        return;
      }
      if (sessionRef.current?.draft.analysis.id === id) {
        close();
      }
      removeDraft(args.current.owner, args.current.symbol, id);
    },
    [scope, close],
  );
  const host = useMemo<ChartAnalysisHost>(
    () => ({
      scope,
      symbol: options.symbol,
      timeframe: options.timeframe,
      drawings: session?.draft.analysis.drawings ?? options.drawings,
      current: session
        ? {
            id: session.draft.analysis.id,
            name: session.draft.analysis.name,
            dirty: session.draft.revision !== session.draft.savedRevision,
          }
        : undefined,
      saving,
      canStartNew: !!options.onClear,
      draftError: session ? draftError : undefined,
      open,
      close,
      deleted,
      save,
    }),
    [
      scope,
      options.symbol,
      options.timeframe,
      options.drawings,
      options.onClear,
      session,
      saving,
      draftError,
      open,
      close,
      deleted,
      save,
    ],
  );

  return { host, add, update, remove, clear, undo: undoDrawing, redo: redoDrawing };
}
