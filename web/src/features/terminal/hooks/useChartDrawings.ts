import { useCallback, useEffect, useRef, useState } from 'react';
import type { DrawingLine } from '../pages/trading/constants.ts';
import { pickStyle, setTypeDefault } from '../pages/trading/drawingStyles.ts';
import { api } from '../services/api.ts';
import {
  DRAWINGS_CHANGED_EVENT,
  type CanonicalDrawingIdentity,
  drawingCacheKey,
  drawingRevision,
  migrateGuestDrawingAliases,
  readDrawingCache,
  writeDrawingCache,
} from '../services/drawingPersistence.ts';
import { useAuthStore } from '../services/store/store.tsx';
import { toast } from '../services/toast.ts';
import { ACCOUNT_DRAWINGS_EVENT } from '../../account-drawings/store.ts';
import { watchAccountDrawings } from '../../account-drawings/sync.ts';

type HistoryOp =
  | { kind: 'add'; drawing: DrawingLine }
  | { kind: 'update'; before: DrawingLine; after: DrawingLine }
  | { kind: 'remove'; drawing: DrawingLine }
  | { kind: 'clear'; drawings: DrawingLine[] };
const HISTORY_LIMIT = 100;
const reportedSyncErrors = new WeakSet<object>();

function reportSyncError(error: unknown, action: string, message: string): void {
  if (error && typeof error === 'object') {
    if (reportedSyncErrors.has(error)) {
      return;
    }
    reportedSyncErrors.add(error);
  }
  console.error(action, error);
  toast.error('Drawing', message);
}

function sortByZ(list: DrawingLine[]): DrawingLine[] {
  return [...list].sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0));
}

function cachedDrawings(
  symbol: string,
  owner: string | null,
  identity?: CanonicalDrawingIdentity,
): DrawingLine[] {
  try {
    if (!owner && identity) {
      migrateGuestDrawingAliases(identity);
    }

    return sortByZ(readDrawingCache(symbol, owner, identity));
  } catch (error) {
    console.error('Could not read the local drawing cache.', error);

    return [];
  }
}

export function useChartDrawings(
  symbol: string,
  timeframe: string,
  identity?: CanonicalDrawingIdentity,
) {
  const userId = useAuthStore((state) => state.user?.id);
  const owner = userId && userId !== 'demo-user' ? userId : null;
  const drawingSymbol = identity?.key ?? symbol;
  const scope = JSON.stringify([owner, drawingSymbol]);
  const [snapshot, setSnapshot] = useState(() => ({
    scope,
    drawings: cachedDrawings(drawingSymbol, owner, identity),
  }));
  const scopeRef = useRef(scope);
  const timeframeRef = useRef(timeframe);
  const drawingsRef = useRef(snapshot.drawings);
  const undoStackRef = useRef<HistoryOp[]>([]);
  const redoStackRef = useRef<HistoryOp[]>([]);
  let current = snapshot;
  scopeRef.current = scope;
  timeframeRef.current = timeframe;
  if (snapshot.scope !== scope) {
    current = { scope, drawings: cachedDrawings(drawingSymbol, owner, identity) };
    drawingsRef.current = current.drawings;
    undoStackRef.current = [];
    redoStackRef.current = [];
    setSnapshot(current);
  }
  const publish = useCallback(
    (items: DrawingLine[]) => {
      if (scopeRef.current !== scope) {
        return;
      }
      const sorted = sortByZ(items);
      drawingsRef.current = sorted;
      writeDrawingCache(drawingSymbol, owner, sorted, identity);
      setSnapshot({ scope, drawings: sorted });
    },
    [scope, drawingSymbol, owner, identity],
  );

  useEffect(() => {
    const refresh = () => {
      if (scopeRef.current !== scope) {
        return;
      }
      const items = cachedDrawings(drawingSymbol, owner, identity);
      drawingsRef.current = items;
      setSnapshot({ scope, drawings: items });
    };
    const listener = (event: Event) => {
      const changed = (event as CustomEvent<{ owner: string | null; symbol: string }>)
        .detail;
      if (changed?.owner === owner && changed.symbol === drawingSymbol) {
        refresh();
      }
    };
    const storage = (event: StorageEvent) => {
      if (event.key === drawingCacheKey(drawingSymbol, owner)) {
        refresh();
      }
    };
    window.addEventListener(DRAWINGS_CHANGED_EVENT, listener);
    window.addEventListener(ACCOUNT_DRAWINGS_EVENT, listener);
    const unwatch = owner
      ? watchAccountDrawings(owner, drawingSymbol, identity)
      : () => {};
    window.addEventListener('storage', storage);

    return () => {
      window.removeEventListener(DRAWINGS_CHANGED_EVENT, listener);
      window.removeEventListener(ACCOUNT_DRAWINGS_EVENT, listener);
      unwatch();
      window.removeEventListener('storage', storage);
    };
  }, [scope, drawingSymbol, owner, identity]);

  // Hydrate immediately from this account's cache, then refresh from the server.
  // A TF change keeps the same symbol document and does not fetch it again.
  useEffect(() => {
    let cancelled = false;
    const version = drawingRevision(drawingSymbol, owner);
    (identity
      ? api.chartDrawings.list(drawingSymbol, identity)
      : api.chartDrawings.list(drawingSymbol)
    )
      .then((data) => {
        if (
          !cancelled &&
          scopeRef.current === scope &&
          drawingRevision(drawingSymbol, owner) === version
        ) {
          publish(data ?? []);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          console.error('Failed to load chart drawings.', error);
          toast.error(
            'Drawings',
            'Could not refresh account drawings. Your saved device copy is still available.',
          );
        }
      });

    return () => {
      cancelled = true;
    };
  }, [scope, drawingSymbol, owner, identity, publish]);

  const applyAdd = useCallback(
    (drawing: DrawingLine) => {
      if (scopeRef.current !== scope) {
        return;
      }
      publish([...drawingsRef.current.filter((item) => item.id !== drawing.id), drawing]);
      (identity
        ? api.chartDrawings.save(drawingSymbol, timeframeRef.current, drawing, identity)
        : api.chartDrawings.save(drawingSymbol, timeframeRef.current, drawing)
      ).catch((error: unknown) => {
        reportSyncError(
          error,
          'Failed to sync chart drawing.',
          'Saved on this device. The account will sync when the connection recovers.',
        );
      });
    },
    [scope, drawingSymbol, identity, publish],
  );
  const applyUpdate = useCallback(
    (drawing: DrawingLine) => {
      if (
        scopeRef.current !== scope ||
        !drawingsRef.current.some((item) => item.id === drawing.id)
      ) {
        return;
      }
      publish(
        drawingsRef.current.map((item) => (item.id === drawing.id ? drawing : item)),
      );
      (identity
        ? api.chartDrawings.save(drawingSymbol, timeframeRef.current, drawing, identity)
        : api.chartDrawings.save(drawingSymbol, timeframeRef.current, drawing)
      ).catch((error: unknown) => {
        reportSyncError(
          error,
          'Failed to sync drawing changes.',
          'Saved on this device. The account will sync when the connection recovers.',
        );
      });
    },
    [scope, drawingSymbol, identity, publish],
  );
  const applyRemove = useCallback(
    (id: string) => {
      if (scopeRef.current !== scope) {
        return;
      }
      publish(drawingsRef.current.filter((item) => item.id !== id));
      (identity
        ? api.chartDrawings.remove(drawingSymbol, id, identity)
        : api.chartDrawings.remove(drawingSymbol, id)
      ).catch((error: unknown) => {
        reportSyncError(
          error,
          'Failed to sync drawing removal.',
          'Removed on this device. The account will sync when the connection recovers.',
        );
      });
    },
    [scope, drawingSymbol, identity, publish],
  );
  const pushHistory = useCallback(
    (op: HistoryOp) => {
      if (scopeRef.current !== scope) {
        return;
      }
      undoStackRef.current.push(op);
      if (undoStackRef.current.length > HISTORY_LIMIT) {
        undoStackRef.current.shift();
      }
      redoStackRef.current = [];
    },
    [scope],
  );

  const addDrawing = useCallback(
    (drawing: DrawingLine) => {
      if (scopeRef.current !== scope) {
        return;
      }
      pushHistory({ kind: 'add', drawing });
      applyAdd(drawing);
    },
    [scope, pushHistory, applyAdd],
  );
  const updateDrawing = useCallback(
    (drawing: DrawingLine) => {
      if (scopeRef.current !== scope) {
        return;
      }
      const before = drawingsRef.current.find((item) => item.id === drawing.id);
      if (!before) {
        return;
      }
      if (JSON.stringify(pickStyle(before)) !== JSON.stringify(pickStyle(drawing))) {
        setTypeDefault(drawing.type, drawing);
      }
      pushHistory({ kind: 'update', before, after: drawing });
      applyUpdate(drawing);
    },
    [scope, pushHistory, applyUpdate],
  );
  const removeDrawing = useCallback(
    (id: string) => {
      if (scopeRef.current !== scope) {
        return;
      }
      const drawing = drawingsRef.current.find((item) => item.id === id);
      if (drawing) {
        pushHistory({ kind: 'remove', drawing });
      }
      applyRemove(id);
    },
    [scope, pushHistory, applyRemove],
  );
  const clearDrawings = useCallback(() => {
    if (scopeRef.current !== scope) {
      return;
    }
    if (drawingsRef.current.length) {
      pushHistory({ kind: 'clear', drawings: drawingsRef.current });
    }
    const ids = drawingsRef.current.map((drawing) => drawing.id);
    publish([]);
    (identity
      ? api.chartDrawings.clear(drawingSymbol, ids, identity)
      : api.chartDrawings.clear(drawingSymbol, ids)
    ).catch((error: unknown) => {
      reportSyncError(
        error,
        'Failed to sync cleared drawings.',
        'Cleared on this device. The account will sync when the connection recovers.',
      );
    });
  }, [scope, drawingSymbol, identity, publish, pushHistory]);

  const revertOp = useCallback(
    (op: HistoryOp) => {
      if (op.kind === 'add') {
        applyRemove(op.drawing.id);
      } else if (op.kind === 'update') {
        applyUpdate(op.before);
      } else if (op.kind === 'remove') {
        applyAdd(op.drawing);
      } else {
        for (const drawing of op.drawings) {
          applyAdd(drawing);
        }
      }
    },
    [applyAdd, applyUpdate, applyRemove],
  );
  const replayOp = useCallback(
    (op: HistoryOp) => {
      if (op.kind === 'add') {
        applyAdd(op.drawing);
      } else if (op.kind === 'update') {
        applyUpdate(op.after);
      } else if (op.kind === 'remove') {
        applyRemove(op.drawing.id);
      } else {
        for (const drawing of op.drawings) {
          applyRemove(drawing.id);
        }
      }
    },
    [applyAdd, applyUpdate, applyRemove],
  );
  const undo = useCallback(() => {
    if (scopeRef.current !== scope) {
      return;
    }
    const op = undoStackRef.current.pop();
    if (!op) {
      return;
    }
    revertOp(op);
    redoStackRef.current.push(op);
  }, [scope, revertOp]);
  const redo = useCallback(() => {
    if (scopeRef.current !== scope) {
      return;
    }
    const op = redoStackRef.current.pop();
    if (!op) {
      return;
    }
    replayOp(op);
    undoStackRef.current.push(op);
  }, [scope, replayOp]);

  return {
    drawings: current.drawings,
    addDrawing,
    updateDrawing,
    removeDrawing,
    clearDrawings,
    undo,
    redo,
  };
}
