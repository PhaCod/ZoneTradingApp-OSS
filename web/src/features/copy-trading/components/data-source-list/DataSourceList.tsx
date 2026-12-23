import { useState } from 'react';
import { CircleDollarSign } from 'lucide-react';

import { Button, Chip } from '../../../../shared/ui/index.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import { marketSourceLabel } from '../../../market-data/source.ts';
import {
  sortedSources,
  switchSymbolSource,
  symbolCode,
  symbolProvider,
} from '../../model/dataSource.ts';
import type { SummaryDataSource } from '../../types.ts';
import './data-source-list.css';

/** Granted data sources; switches the active pane to the same instrument on another source. */
export function DataSourceList({
  sources,
  activeSymbol,
  symbols,
  onSwitch,
}: {
  sources: readonly SummaryDataSource[];
  activeSymbol: string;
  symbols: readonly {
    id: string;
    name: string;
    source?: string | null;
    server?: string;
    sourceLabel?: string;
    logoUrl?: string;
  }[];
  onSwitch: (symbol: string) => void;
}) {
  const { t } = useI18n();
  const [missing, setMissing] = useState('');
  const current = symbolProvider(activeSymbol);
  const currentSymbol = symbols.find((item) => item.id === activeSymbol);
  const currentServer = currentSymbol?.server?.trim().toLocaleLowerCase();
  const currentSourceName = currentSymbol
    ? marketSourceLabel(
        currentSymbol.source,
        currentSymbol.server,
        currentSymbol.sourceLabel,
      )
    : (sortedSources(sources).find((source) =>
        (source.providerIds ?? [source.providerId]).includes(current),
      )?.name ?? marketSourceLabel(current));

  return (
    <div className="data-source-list">
      <p className="data-source-list__hint">
        {t('copyActivePane')}:{' '}
        <strong>
          {symbolCode(activeSymbol)} · {currentSourceName}
        </strong>
      </p>
      <ul
        className="data-source-list__items"
        aria-label={t('copyDataSources')}
      >
        {sortedSources(sources).map((source) => {
          const active =
            (source.providerIds ?? [source.providerId]).includes(current) ||
            (!!currentServer &&
              source.server?.trim().toLocaleLowerCase() === currentServer);

          return (
            <li
              key={source.server?.trim().toLocaleLowerCase() || source.providerId}
              data-active={active}
            >
              <span className="data-source-list__name">
                <span className="data-source-list__identity">
                  {source.logoUrl ? (
                    <img
                      src={source.logoUrl}
                      width={20}
                      height={20}
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      alt=""
                    />
                  ) : (
                    <CircleDollarSign
                      size={18}
                      aria-hidden="true"
                    />
                  )}
                  <span>
                    {marketSourceLabel(source.providerId, source.server, source.name)}
                  </span>
                </span>
              </span>
              <span className="data-source-list__badges">
                {source.default && <Chip color="accent">{t('copyDefaultSource')}</Chip>}
                <Chip
                  color={
                    source.connected === true
                      ? 'success'
                      : source.connected === false
                        ? 'danger'
                        : 'default'
                  }
                >
                  {source.connected === true
                    ? t('copyConnected')
                    : source.connected === false
                      ? t('copyDisconnected')
                      : t('copyUnknownState')}
                </Chip>
              </span>
              <Button
                size="sm"
                variant={active ? 'ghost' : 'secondary'}
                isDisabled={active}
                onPress={() => {
                  const next = switchSymbolSource(
                    activeSymbol,
                    source.providerIds ?? [source.providerId],
                    symbols,
                  );
                  if (next) {
                    setMissing('');
                    onSwitch(next);
                  } else {
                    setMissing(`${symbolCode(activeSymbol)} · ${source.name}`);
                  }
                }}
              >
                {active ? t('copyInUse') : t('copyUseForPane')}
              </Button>
            </li>
          );
        })}
      </ul>
      {missing && (
        <p className="data-source-list__error">
          {t('copySymbolNotOnSource')}: {missing}
        </p>
      )}
    </div>
  );
}
