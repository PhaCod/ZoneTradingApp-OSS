import { Popover, ColorPicker, Switch, Button } from '../../../../shared/ui/index.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import { useTheme } from '../../../../shared/theme/useTheme.ts';
import { useGlobalChartStyle } from '../../store.ts';
import type { GlobalChartStyle } from '../../types.ts';
import type { MessageKey } from '../../../../shared/i18n/types.ts';

const colors: { key: keyof GlobalChartStyle; label: MessageKey }[] = [
  { key: 'upColor', label: 'upCandleColor' },
  { key: 'downColor', label: 'downCandleColor' },
  { key: 'wickUpColor', label: 'upWickColor' },
  { key: 'wickDownColor', label: 'downWickColor' },
  { key: 'borderUpColor', label: 'upBorderColor' },
  { key: 'borderDownColor', label: 'downBorderColor' },
];

export function ChartStyleControl({ className }: { className?: string }) {
  const { t } = useI18n();
  const { theme } = useTheme();
  const { style, update, reset, sync, resolve } = useGlobalChartStyle();

  return (
    <Popover
      label={t('chartAppearance')}
      placement="left top"
      triggerClassName={className}
      className="w-80"
    >
      <div className="grid gap-4 py-2">
        <p className="ui-description">{t('globalChartStyleHint')}</p>
        {sync === 'offline' && (
          <div
            role="alert"
            className="grid gap-2 text-xs text-danger"
          >
            <p>{t('chartStyleOffline')}</p>
            <Button
              size="sm"
              variant="tertiary"
              onPress={() => resolve('retry')}
            >
              {t('retry')}
            </Button>
          </div>
        )}
        {sync === 'conflict' && (
          <div
            role="alert"
            className="grid gap-2 text-xs text-warning"
          >
            <p>{t('chartStyleConflict')}</p>
            <Button
              size="sm"
              variant="tertiary"
              onPress={() => resolve('remote')}
            >
              {t('useSavedStyle')}
            </Button>
            <Button
              size="sm"
              variant="tertiary"
              onPress={() => resolve('local')}
            >
              {t('keepStyle')}
            </Button>
          </div>
        )}
        <ColorPicker
          label={t('chartBackground')}
          value={style.background ?? (theme === 'dark' ? '#111114' : '#ffffff')}
          onChange={(background) => update({ background })}
        />
        <Button
          variant="ghost"
          className="text-xs"
          onPress={() => update({ background: null })}
        >
          {t('followAppBackground')}
        </Button>
        {colors.map(({ key, label }) => (
          <ColorPicker
            key={key}
            label={t(label)}
            value={String(style[key])}
            onChange={(value) => update({ [key]: value })}
          />
        ))}
        <Switch
          label={t('candleBorders')}
          checked={style.borderVisible}
          onChange={(borderVisible) => update({ borderVisible })}
        />
        <Button
          variant="tertiary"
          onPress={reset}
        >
          {t('reset')}
        </Button>
      </div>
    </Popover>
  );
}
