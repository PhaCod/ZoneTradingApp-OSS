import { ArrowDown, ArrowUp, CaseSensitive, Search, X } from 'lucide-react';
import { Button, Input, Tooltip } from '../../../../shared/ui/index.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import './pine-find-bar.css';

export function PineFindBar({
  query,
  caseSensitive,
  current,
  total,
  onQuery,
  onCaseSensitive,
  onMove,
  onClose,
}: {
  query: string;
  caseSensitive: boolean;
  current: number;
  total: number;
  onQuery: (value: string) => void;
  onCaseSensitive: (value: boolean) => void;
  onMove: (direction: 1 | -1) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();

  return (
    <div
      className="pine-find-bar"
      role="search"
      aria-label={t('pineFind')}
    >
      <div className="pine-find-bar__input">
        <Search
          size={13}
          aria-hidden="true"
        />
        <Input
          label={t('pineFind')}
          labelHidden
          value={query}
          onChange={onQuery}
          placeholder={t('pineFindPlaceholder')}
          inputProps={{
            autoFocus: true,
            onKeyDown: (event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                onMove(event.shiftKey ? -1 : 1);
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                onClose();
              }
            },
          }}
        />
      </div>
      <span
        className="pine-find-bar__count"
        role="status"
        aria-label={t('pineMatches')}
      >
        {query ? `${current} / ${total}` : '—'}
      </span>
      <Tooltip content={t('pineMatchCase')}>
        <Button
          variant="ghost"
          isIconOnly
          aria-label={t('pineMatchCase')}
          aria-pressed={caseSensitive}
          onPress={() => onCaseSensitive(!caseSensitive)}
        >
          <CaseSensitive size={14} />
        </Button>
      </Tooltip>
      <Tooltip content={t('pinePreviousMatch')}>
        <Button
          variant="ghost"
          isIconOnly
          aria-label={t('pinePreviousMatch')}
          isDisabled={!total}
          onPress={() => onMove(-1)}
        >
          <ArrowUp size={13} />
        </Button>
      </Tooltip>
      <Tooltip content={t('pineNextMatch')}>
        <Button
          variant="ghost"
          isIconOnly
          aria-label={t('pineNextMatch')}
          isDisabled={!total}
          onPress={() => onMove(1)}
        >
          <ArrowDown size={13} />
        </Button>
      </Tooltip>
      <Button
        variant="ghost"
        isIconOnly
        aria-label={t('pineCloseFind')}
        onPress={onClose}
      >
        <X size={13} />
      </Button>
    </div>
  );
}
