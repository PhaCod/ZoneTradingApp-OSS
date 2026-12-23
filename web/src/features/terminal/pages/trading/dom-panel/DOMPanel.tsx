import { useQuery } from '@tanstack/react-query';
import { Layers3 } from 'lucide-react';
import { fetchOrderFlow } from '../../../../market-data/marketRoutes.ts';
import { hasOrderFlowSource } from '../../../../market-data/source.ts';

import { PanelState } from '../../../components/panel-state/PanelState.tsx';
import { useOverlayScrollbar } from '../../../../../shared/ui/scroll-area/useOverlayScrollbar.ts';

import { formatNumber } from '../../../lib/utils.ts';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';

import './dom-panel.css';
import { TerminalText } from '../../../i18n/TerminalText.tsx';

interface DepthSnapshot {
  available: boolean;

  levels: Array<{
    side: 'ask' | 'bid';
    price: number;
    volume: number;
  }>;
}

export function DOMPanel({
  symbol,
  tick,
}: {
  symbol: string;
  tick?: {
    bid: number;
    ask: number;
  };
}) {
  const text = useTerminalText();
  const scrollbar = useOverlayScrollbar();

  const book = useQuery<DepthSnapshot>({
    queryKey: ['market-depth', symbol],
    enabled: hasOrderFlowSource(symbol),

    queryFn: async ({ signal }) => {
      const response = await fetchOrderFlow(
        `depth/${encodeURIComponent(symbol)}`,
        symbol,
        { signal },
      );

      if (!response.ok) {
        throw new Error('Market depth is unavailable.');
      }

      return response.json();
    },

    refetchInterval: 1500,
    refetchIntervalInBackground: false,
    retry: false,
  });

  const maximumVolume = Math.max(
    1,
    ...(book.data?.levels.map((level) => level.volume) ?? []),
  );

  return (
    <section
      className="terminal-depth"
      aria-label={`${symbol} ${text('Depth of Market')}`}
    >
      {/* Header */}

      <header className="depth-header">
        <h3 className="depth-header__title">{text('Depth of Market')}</h3>

        <span className="depth-symbol">{symbol}</span>
      </header>

      {/* Loading / Error / Empty */}

      {book.isPending ? (
        <div className="depth-state">
          <PanelState
            loading
            title="Loading market depth"
          />
        </div>
      ) : book.isError ? (
        <div className="depth-state">
          <PanelState
            error
            icon={Layers3}
            title={book.error.message}
            description="The broker could not provide an order book. Try again to reconnect."
            action={{
              label: 'Retry',
              onPress: () => void book.refetch(),
            }}
          />
        </div>
      ) : !book.data.available ? (
        <div className="depth-state">
          <PanelState
            icon={Layers3}
            title="Market depth not provided"
            description={text(
              'This broker does not provide market depth for {symbol}.',
            ).replace('{symbol}', symbol)}
          />
        </div>
      ) : (
        /* Order book */

        <div
          className="depth-scroll"
          ref={scrollbar}
        >
          <div className="depth-scroll__content">
            <table
              className="depth-table"
              aria-label={`${symbol} market depth`}
            >
              <thead>
                <tr>
                  <th
                    scope="col"
                    className="depth-column--bid"
                  >
                    {text('Bid size')}
                  </th>

                  <th
                    scope="col"
                    className="depth-column--price"
                  >
                    {text('Price')}
                  </th>

                  <th
                    scope="col"
                    className="depth-column--ask"
                  >
                    {text('Ask size')}
                  </th>
                </tr>
              </thead>

              <tbody>
                {book.data.levels.map((level, index) => {
                  const isBid = level.side === 'bid';

                  const volumeWidth = `${Math.max(
                    0,
                    Math.min(100, (level.volume / maximumVolume) * 100),
                  )}%`;

                  return (
                    <tr
                      key={`${level.side}:${level.price}:${index}`}
                      className="depth-row"
                      data-side={level.side}
                    >
                      {/* Bid volume */}

                      <td className="depth-volume depth-volume--bid">
                        {isBid && (
                          <>
                            <span
                              className="depth-volume-bar"
                              aria-hidden="true"
                              style={{
                                width: volumeWidth,
                              }}
                            />

                            <span className="depth-volume-value">
                              {formatNumber(level.volume, 2)}
                            </span>
                          </>
                        )}
                      </td>

                      {/* Price */}

                      <td className="depth-price">
                        <span>{level.price}</span>
                      </td>

                      {/* Ask volume */}

                      <td className="depth-volume depth-volume--ask">
                        {!isBid && (
                          <>
                            <span
                              className="depth-volume-bar"
                              aria-hidden="true"
                              style={{
                                width: volumeWidth,
                              }}
                            />

                            <span className="depth-volume-value">
                              {formatNumber(level.volume, 2)}
                            </span>
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Current quote */}

      {tick && (
        <footer className="depth-footer">
          <div className="depth-footer__quote depth-footer__quote--bid">
            <small>
              <TerminalText label={'Bid'} />
            </small>

            <strong>{tick.bid}</strong>
          </div>

          <div className="depth-footer__quote depth-footer__quote--ask">
            <small>
              <TerminalText label={'Ask'} />
            </small>

            <strong>{tick.ask}</strong>
          </div>
        </footer>
      )}
    </section>
  );
}
