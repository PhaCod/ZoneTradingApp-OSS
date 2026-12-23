import { useEffect, useState } from 'react';
import { tradingStatus, type TradingStatus } from '../../model/trading-api.ts';

export function useTradingStatus(enabled: boolean) {
  const [status, setStatus] = useState<TradingStatus>();
  const [failure, setFailure] = useState<unknown>();
  const [reload, setReload] = useState(0);
  useEffect(() => {
    if (!enabled) {
      return;
    }
    const abort = new AbortController();
    void tradingStatus(abort.signal)
      .then((value) => {
        if (!abort.signal.aborted) {
          setStatus(value);
          setFailure(undefined);
        }
      })
      .catch((error: unknown) => {
        if (!abort.signal.aborted) {
          setFailure(error);
        }
      });

    return () => abort.abort();
  }, [enabled, reload]);

  return {
    status,
    failure,
    retry: () => {
      setFailure(undefined);
      setReload((value) => value + 1);
    },
  };
}
