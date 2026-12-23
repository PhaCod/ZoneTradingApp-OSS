import { useEffect, useState } from 'react';
import { useSession } from '../../auth/session.ts';
import type { ResolveResponse } from '../../copy-trading/types.ts';
import { needsTradeSymbolMapping } from '../../market-data/source.ts';
import { loadTradeSymbolMapping } from '../services/tradeSymbolMapping.ts';
import type { Mt5Account } from '../services/liveTrading.ts';

/** A chart feed never chooses the broker account. Ignore reads for old identities. */
export function useTradeSymbolMapping(
  symbol: string,
  account: Mt5Account | null,
  mode: 'paper' | 'live',
) {
  const session = useSession();
  const instanceId = account?.instanceId;
  const login = account?.login;
  const server = account?.server;
  const required = mode === 'live' && needsTradeSymbolMapping(symbol, instanceId);
  const owner = session?.user.id;
  const [revision, setRevision] = useState(0);
  const key = JSON.stringify([
    owner,
    instanceId,
    login,
    server,
    symbol,
    required,
    revision,
  ]);
  const [result, setResult] = useState<{
    key: string;
    mapping?: ResolveResponse;
    error?: string;
  } | null>(null);
  useEffect(() => {
    if (!required || !instanceId || login == null || server == null) {
      return;
    }
    let current = true;
    void loadTradeSymbolMapping({ instanceId, login, server }, symbol)
      .then((mapping) => {
        if (current) {
          setResult({ key, mapping });
        }
      })
      .catch((reason: unknown) => {
        if (current) {
          setResult({
            key,
            error: reason instanceof Error ? reason.message : String(reason),
          });
        }
      });

    return () => {
      current = false;
    };
  }, [key, required, instanceId, login, server, symbol]);
  const active = result?.key === key ? result : null;

  return {
    required,
    mapping: active?.mapping,
    error: active?.error,
    ready: !required || !!active?.mapping,
    reload: () => setRevision((value) => value + 1),
  };
}
