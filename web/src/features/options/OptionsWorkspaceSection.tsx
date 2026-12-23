import { RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import { Alert, Button, Card, Input, Spinner } from '../../shared/ui/index.ts';
import { fetchOptionChain } from './api.ts';
import { OptionChainPanel } from './OptionChainPanel.tsx';
import type { OptionChainSnapshot } from './types.ts';

export function OptionsWorkspaceSection() {
  const [underlying, setUnderlying] = useState('SPY');
  const [spot, setSpot] = useState('580');
  const [rate, setRate] = useState('0.04');
  const [vol, setVol] = useState('0.22');
  const [strikesCount, setStrikesCount] = useState('9');

  const [chain, setChain] = useState<OptionChainSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadChain = useCallback(async () => {
    const cleanUnderlying = underlying.trim().toUpperCase();
    if (!cleanUnderlying) {
      setError('Enter an underlying symbol (e.g. SPY, BTCUSDT, VN30).');

      return;
    }

    const spotNum = Number(spot);
    const rateNum = Number(rate);
    const volNum = Number(vol);
    const strikesNum = Number(strikesCount);

    setLoading(true);
    setError(null);
    try {
      const snapshot = await fetchOptionChain({
        underlying: cleanUnderlying,
        spot: Number.isFinite(spotNum) && spotNum > 0 ? spotNum : undefined,
        rate: Number.isFinite(rateNum) ? rateNum : undefined,
        vol: Number.isFinite(volNum) && volNum > 0 ? volNum : undefined,
        strikesCount:
          Number.isFinite(strikesNum) && strikesNum >= 3
            ? Math.round(strikesNum)
            : undefined,
      });
      setChain(snapshot);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load option chain.');
    } finally {
      setLoading(false);
    }
  }, [underlying, spot, rate, vol, strikesCount]);

  useEffect(() => {
    let active = true;

    const init = async () => {
      await Promise.resolve();
      if (active) {
        await loadChain();
      }
    };

    void init();

    return () => {
      active = false;
    };
    // Load initial snapshot once on tab mount; user triggers subsequent updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div
      className="flex flex-col gap-4"
      data-testid="options-workspace-section"
    >
      <Card
        title="Option Chain & Black-Scholes Greeks"
        description="Compute European/American option pricing, Greeks (Delta, Gamma, Theta, Vega, Rho), and Implied Volatility via /api/options/chain."
      >
        <div className="grid grid-cols-2 items-end gap-3 sm:grid-cols-6">
          <Input
            label="Underlying"
            value={underlying}
            onChange={setUnderlying}
            placeholder="SPY"
          />
          <Input
            label="Spot"
            value={spot}
            onChange={setSpot}
            placeholder="580"
            inputProps={{ inputMode: 'decimal' }}
          />
          <Input
            label="Rate"
            value={rate}
            onChange={setRate}
            placeholder="0.04"
            inputProps={{ inputMode: 'decimal' }}
          />
          <Input
            label="Vol (σ)"
            value={vol}
            onChange={setVol}
            placeholder="0.22"
            inputProps={{ inputMode: 'decimal' }}
          />
          <Input
            label="Strikes"
            value={strikesCount}
            onChange={setStrikesCount}
            placeholder="9"
            inputProps={{ inputMode: 'numeric' }}
          />
          <Button
            type="button"
            variant="primary"
            isDisabled={loading}
            onPress={() => void loadChain()}
          >
            <RefreshCw size={14} />
            <span>{loading ? 'Loading…' : 'Load Chain'}</span>
          </Button>
        </div>
      </Card>

      {error && (
        <Alert
          status="danger"
          title="Option Chain Error"
          onDismiss={() => setError(null)}
        >
          {error}
        </Alert>
      )}

      {loading && !chain && (
        <div className="flex items-center justify-center gap-2 py-10 text-xs text-[var(--muted)]">
          <Spinner />
          <span>Computing option chain &amp; Greeks…</span>
        </div>
      )}

      {chain && (
        <OptionChainPanel
          chain={chain}
          isRefreshing={loading}
          onRefresh={() => void loadChain()}
        />
      )}
    </div>
  );
}
