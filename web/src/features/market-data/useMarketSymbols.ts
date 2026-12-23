import { useEffect, useState } from 'react';

import { getSymbols, type MarketSymbol } from './api.ts';

export function useMarketSymbols() {
  const [symbols, setSymbols] = useState<MarketSymbol[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    void getSymbols(controller.signal)
      .then(setSymbols)
      .catch((reason) => {
        if (!controller.signal.aborted) {
          setError(reason instanceof Error ? reason.message : 'Market unavailable');
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => controller.abort();
  }, []);

  return { symbols, error, loading };
}
