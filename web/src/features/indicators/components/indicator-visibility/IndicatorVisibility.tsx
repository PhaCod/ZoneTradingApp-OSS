import { Button, Switch } from '../../../../shared/ui/index.ts';
import { cn } from '../../../../shared/lib/cn.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import type { MessageKey } from '../../../../shared/i18n/types.ts';
import { TIMEFRAMES } from '../../../../shared/types/market.ts';
import {
  TIMEFRAME_GROUPS,
  selectedTimeframes,
  setTimeframeGroup,
  showsAllTimeframes,
  timeframesFrom,
  toggleTimeframe,
  visibleOnTimeframe,
  type IndicatorVisibility as Visibility,
  type TimeframeUnit,
} from '../../visibility.ts';
import '../indicator-field/indicator-field.css';
import './indicator-visibility.css';

const UNIT_LABELS: Record<TimeframeUnit, MessageKey> = {
  seconds: 'visibilitySeconds',
  minutes: 'visibilityMinutes',
  hours: 'visibilityHours',
  days: 'visibilityDays',
};
const SUMMARY_LIMIT = 8;

/** One timeframe-visibility editor shared by registry, native, ICT, legacy and Pine settings. */
export function IndicatorVisibility({
  visible,
  timeframes,
  currentTimeframe,
  onChange,
  className,
}: Visibility & {
  currentTimeframe?: string;
  onChange: (visibility: Visibility) => void;
  className?: string;
}) {
  const { t } = useI18n();
  const all = showsAllTimeframes(timeframes);
  const selected = selectedTimeframes(timeframes);
  const current = (TIMEFRAMES as readonly string[]).includes(currentTimeframe ?? '')
    ? currentTimeframe
    : undefined;
  const shownHere = current
    ? visibleOnTimeframe({ visible, timeframes }, current)
    : visible;
  const set = (next: readonly string[]) => onChange({ visible, timeframes: next });
  const summary = !visible
    ? t('visibilityIndicatorHidden')
    : all
      ? t('visibilityShownEverywhere')
      : !selected.length
        ? t('visibilityHiddenEverywhere')
        : `${t('visibilityShownOn')} ${selected.length}/${TIMEFRAMES.length}: ${selected
            .slice(0, SUMMARY_LIMIT)
            .join(
              ', ',
            )}${selected.length > SUMMARY_LIMIT ? ` +${selected.length - SUMMARY_LIMIT}` : ''}`;
  const actions: { key: MessageKey; next: () => string[]; needsCurrent?: boolean }[] = [
    {
      key: 'visibilityCurrentOnly',
      next: () => timeframesFrom(current!, 'only'),
      needsCurrent: true,
    },
    {
      key: 'visibilityHigher',
      next: () => timeframesFrom(current!, 'higher'),
      needsCurrent: true,
    },
    {
      key: 'visibilityLower',
      next: () => timeframesFrom(current!, 'lower'),
      needsCurrent: true,
    },
    { key: 'visibilityNone', next: () => ['none'] },
  ];
  const custom = () => set(current ? timeframesFrom(current, 'only') : ['none']);

  return (
    <div
      className={cn(
        'indicator-visibility',
        !visible && 'indicator-visibility--hidden',
        className,
      )}
    >
      <div className="indicator-field indicator-field--boolean">
        <span className="indicator-field__label">{t('visibilityShowIndicator')}</span>
        <div className="indicator-field__control">
          <Switch
            label={t('visibilityShowIndicator')}
            labelHidden
            checked={visible}
            onChange={(next) => onChange({ visible: next, timeframes })}
          />
        </div>
      </div>
      <div className="indicator-field">
        <span className="indicator-field__label">{t('visibilityTimeframes')}</span>
        <div className="indicator-field__control">
          <div
            className="indicator-visibility__modes"
            role="group"
            aria-label={t('visibilityAllTimeframes')}
          >
            <Button
              size="sm"
              variant="ghost"
              aria-pressed={all}
              className="indicator-visibility__mode"
              onPress={() => set([])}
            >
              {t('visibilityModeAll')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-pressed={!all}
              className="indicator-visibility__mode"
              onPress={() => {
                if (all) {
                  custom();
                }
              }}
            >
              {t('visibilityModeCustom')}
            </Button>
          </div>
        </div>
      </div>
      <p
        className="indicator-visibility__status"
        role="status"
        aria-live="polite"
      >
        <span className="indicator-visibility__summary">{summary}</span>
        {current && (
          <span
            className="indicator-visibility__current"
            data-shown={shownHere}
          >
            {`${shownHere ? t('visibilityCurrentShown') : t('visibilityCurrentHidden')} (${current})`}
          </span>
        )}
      </p>

      <section
        className="indicator-visibility__section"
        aria-label={t('visibilityTimeframes')}
      >
        <div
          className="indicator-visibility__actions"
          role="group"
          aria-label={t('visibilityQuickSelect')}
        >
          {actions.map((action) => (
            <Button
              key={action.key}
              size="sm"
              variant="ghost"
              className="indicator-visibility__action"
              isDisabled={action.needsCurrent && !current}
              onPress={() => set(action.next())}
            >
              {t(action.key)}
            </Button>
          ))}
        </div>

        {!all && (
          <div
            className="indicator-visibility__groups"
            role="group"
            aria-label={t('visibilityTimeframes')}
          >
            {TIMEFRAME_GROUPS.map((group) => {
              const count = group.timeframes.filter((tf) => selected.includes(tf)).length;
              const full = count === group.timeframes.length;

              return (
                <section
                  key={group.unit}
                  className="indicator-visibility__group"
                  aria-label={t(UNIT_LABELS[group.unit])}
                >
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-pressed={full}
                    className="indicator-visibility__group-toggle"
                    onPress={() => set(setTimeframeGroup(timeframes, group.unit, !full))}
                  >
                    <span>{t(UNIT_LABELS[group.unit])}</span>
                    <span className="indicator-visibility__group-count">
                      {count}/{group.timeframes.length}
                    </span>
                  </Button>
                  <div className="indicator-visibility__chips">
                    {group.timeframes.map((timeframe) => {
                      const on = selected.includes(timeframe);

                      return (
                        <Button
                          key={timeframe}
                          size="sm"
                          variant="ghost"
                          aria-pressed={on}
                          aria-label={
                            timeframe === current
                              ? `${timeframe} (${t('visibilityCurrentTimeframe')})`
                              : timeframe
                          }
                          data-current={timeframe === current || undefined}
                          className="indicator-visibility__chip"
                          onPress={() => set(toggleTimeframe(timeframes, timeframe))}
                        >
                          {timeframe}
                        </Button>
                      );
                    })}
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
