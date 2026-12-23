import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { Context, type ChartAnalysisHost } from './helpers.ts';
export type { AnalysisSaveResult, ChartAnalysisHost } from './helpers.ts';

export function ChartAnalysisProvider({ children }: { children: ReactNode }) {
  const [active, setActive] = useState<{ id: string; host: ChartAnalysisHost } | null>(
    null,
  );
  const [libraryRequest, setLibraryRequest] = useState(0);
  const hosts = useRef(new Map<string, ChartAnalysisHost>());
  const getHosts = useCallback(() => hosts.current, []);
  const publish = useCallback(
    (id: string, host: ChartAnalysisHost | null, focused = true) => {
      if (host) {
        hosts.current.set(id, host);
      } else {
        hosts.current.delete(id);
      }
      setActive((previous) =>
        host && focused
          ? previous?.id === id && previous.host === host
            ? previous
            : { id, host }
          : previous?.id === id
            ? null
            : previous,
      );
    },
    [],
  );
  const openLibrary = useCallback(() => setLibraryRequest((value) => value + 1), []);
  const value = useMemo(
    () => ({
      host: active?.host ?? null,
      getHosts,
      publish,
      libraryRequest,
      openLibrary,
    }),
    [active, getHosts, publish, libraryRequest, openLibrary],
  );

  return <Context.Provider value={value}>{children}</Context.Provider>;
}
