import { PanelState } from '../../../components/panel-state/PanelState.tsx';
import './forex-factory-news-panel.css';
import {
  parseCalendarEvent as parseEvent,
  type ForexFactoryEvent,
  type CalendarImpact as Impact,
} from '../../../services/calendarEvents.ts';
import { Check, ChevronDown, ExternalLink, Filter, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ControlButton,
  ControlInput,
} from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { cn } from '../../../lib/utils.ts';
import { useOverlayScrollbar } from '../../../../../shared/ui/scroll-area/useOverlayScrollbar.ts';
import { Tooltip } from '../../../../../shared/ui/index.ts';
import {
  getForexFactoryCalendar,
  type NewsUnavailableWeek,
} from '../../../services/forexFactoryCalendar.ts';
import { useI18n, type Locale } from '../../../../../shared/i18n/useI18n.ts';
import { useDismissChartDropdown } from '../useDismissChartDropdown.ts';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import { TerminalText } from '../../../i18n/TerminalText.tsx';

const CURRENCIES = ['AUD', 'CAD', 'CHF', 'CNY', 'EUR', 'GBP', 'JPY', 'NZD', 'USD'];
const IMPACTS = ['High', 'Medium', 'Low', 'Holiday'] as const;

type DateFilter = 'today' | 'tomorrow' | 'week' | 'range';
type NewsNote = { key: string; message: string; tone: 'info' | 'warning' };

const VI_WEEKDAYS = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
const FUTURE_WEEK_NOTE = "Next week's calendar isn't published yet (from {date}).";
const UNREACHABLE_NOTE =
  'Forex Factory is unreachable from this network; showing archived and current-week events only.';
const INCOMPLETE_NOTE =
  'Forex Factory did not return some dates; showing the events that loaded.';

/** Format a Forex Factory source week (its Sunday as YYYY-MM-DD) as a calendar date. */
function formatSourceWeek(week: string, locale: Locale): string {
  const [year = 0, month = 1, day = 1] = week.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (locale === 'vi') {
    return `${VI_WEEKDAYS[date.getUTCDay()]}, ${day}/${month}`;
  }

  return date.toLocaleDateString('en-US', {
    timeZone: 'UTC',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
}

function unavailableNotes(
  weeks: NewsUnavailableWeek[],
  locale: Locale,
  text: (label: string) => string,
): NewsNote[] {
  const notes: NewsNote[] = [];
  const future = weeks
    .filter((item) => item.reason === 'future')
    .map((item) => item.week)
    .sort();
  if (weeks.some((item) => item.reason === 'unreachable')) {
    notes.push({ key: 'unreachable', message: text(UNREACHABLE_NOTE), tone: 'info' });
  }
  if (weeks.some((item) => item.reason === 'http' || item.reason === 'invalid')) {
    notes.push({ key: 'incomplete', message: text(INCOMPLETE_NOTE), tone: 'warning' });
  }
  if (future[0]) {
    notes.push({
      key: 'future',
      message: text(FUTURE_WEEK_NOTE).replace(
        '{date}',
        formatSourceWeek(future[0], locale),
      ),
      tone: 'info',
    });
  }

  return notes;
}

function dateKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function startOfDay(date: Date): Date {
  const result = new Date(date);
  result.setHours(0, 0, 0, 0);

  return result;
}

function endOfDay(date: Date): Date {
  const result = startOfDay(date);
  result.setHours(23, 59, 59, 999);

  return result;
}

function calendarDate(value: number): string {
  const date = new Date(value);

  return `${date.toLocaleString('en-US', { month: 'short' }).toLowerCase()}${date.getDate()}.${date.getFullYear()}`;
}

function impactClass(impact: Impact): string {
  if (impact === 'High') {
    return 'bg-red-500/15 text-red-500';
  }
  if (impact === 'Medium') {
    return 'bg-amber-500/15 text-amber-500';
  }
  if (impact === 'Holiday') {
    return 'bg-blue-500/15 text-blue-500';
  }

  return 'bg-emerald-500/15 text-emerald-500';
}

export function ForexFactoryNewsPanel({ symbol }: { symbol?: string }) {
  const text = useTerminalText();
  const { locale } = useI18n();
  const feedScrollbar = useOverlayScrollbar();
  const [events, setEvents] = useState<ForexFactoryEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string>();
  const [unavailableWeeks, setUnavailableWeeks] = useState<NewsUnavailableWeek[]>([]);
  const [today, setToday] = useState(() => startOfDay(new Date()).getTime());
  const [dateFilter, setDateFilter] = useState<DateFilter>('week');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [currencies, setCurrencies] = useState<string[]>([]);
  const [includeHolidays, setIncludeHolidays] = useState(true);
  const [impacts, setImpacts] = useState<Impact[]>([...IMPACTS]);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [impactMenuOpen, setImpactMenuOpen] = useState(false);
  const filterButtonRef = useRef<HTMLButtonElement>(null);
  const filterContentRef = useRef<HTMLDivElement>(null);
  const impactMenuRef = useRef<HTMLDivElement>(null);
  const loadVersion = useRef(0);

  const range = useMemo(() => {
    let from = new Date(today);
    let to = endOfDay(from);
    if (dateFilter === 'tomorrow') {
      from.setDate(from.getDate() + 1);
      to = endOfDay(from);
    } else if (dateFilter === 'week') {
      to.setDate(to.getDate() + 7);
    } else if (dateFilter === 'range') {
      if (fromDate) {
        from = startOfDay(new Date(`${fromDate}T00:00:00`));
      }
      if (toDate) {
        to = endOfDay(new Date(`${toDate}T00:00:00`));
      } else if (fromDate) {
        to = endOfDay(from);
      }
    }

    return { from: from.getTime(), to: to.getTime() + 1 };
  }, [dateFilter, fromDate, toDate, today]);
  const validRange =
    Number.isFinite(range.from) && Number.isFinite(range.to) && range.from < range.to;
  const calendarUrl = validRange
    ? `https://www.forexfactory.com/calendar?range=${calendarDate(range.from)}-${calendarDate(range.to - 1)}`
    : 'https://www.forexfactory.com/calendar';

  useDismissChartDropdown(
    filtersOpen,
    filterButtonRef,
    () => {
      setFiltersOpen(false);
      setImpactMenuOpen(false);
    },
    filterContentRef,
    { dismissOnResize: false, dismissOnWindowBlur: false },
  );
  useDismissChartDropdown(
    impactMenuOpen,
    impactMenuRef,
    () => setImpactMenuOpen(false),
    undefined,
    { dismissOnResize: false, dismissOnWindowBlur: false },
  );

  const loadEvents = useCallback(
    async (refresh = false) => {
      const version = ++loadVersion.current;
      if (!validRange) {
        setEvents([]);
        setLoading(false);
        setError('Choose an end date on or after the start date.');
        setWarning(undefined);
        setUnavailableWeeks([]);

        return;
      }
      setLoading(true);
      setError(null);
      setWarning(undefined);
      setUnavailableWeeks([]);
      try {
        const payload = await getForexFactoryCalendar(range, refresh);
        if (loadVersion.current !== version) {
          return;
        }
        setEvents(
          payload.events
            .map(parseEvent)
            .filter((event): event is ForexFactoryEvent => event !== null),
        );
        setWarning(payload.warning);
        setUnavailableWeeks(payload.unavailableWeeks ?? []);
      } catch (reason) {
        if (loadVersion.current !== version) {
          return;
        }
        setError(
          reason instanceof Error
            ? reason.message
            : 'Unable to load Forex Factory calendar',
        );
        setEvents([]);
      } finally {
        if (loadVersion.current === version) {
          setLoading(false);
        }
      }
    },
    [range, validRange],
  );

  useEffect(() => {
    // Date inputs can change in quick succession; do not fetch intermediate ranges.
    ++loadVersion.current;
    setLoading(true);
    const timer = window.setTimeout(
      () => void loadEvents(),
      dateFilter === 'range' ? 200 : 0,
    );

    return () => {
      window.clearTimeout(timer);
      ++loadVersion.current;
    };
  }, [loadEvents, dateFilter]);
  useEffect(() => {
    const refresh = () => {
      if (document.hidden) {
        return;
      }
      const day = startOfDay(new Date()).getTime();
      setToday(day);
      if (day === today) {
        void loadEvents();
      }
    };
    const timer = window.setInterval(refresh, 5 * 60_000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);

    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [loadEvents, today]);

  const filteredEvents = useMemo(() => {
    return events
      .filter((event) => {
        const currencyMatches =
          currencies.length === 0 ||
          currencies.includes(event.country) ||
          (includeHolidays && event.impact === 'Holiday');

        return (
          event.date.getTime() >= range.from &&
          event.date.getTime() < range.to &&
          currencyMatches &&
          impacts.includes(event.impact)
        );
      })
      .sort((a, b) => a.date.getTime() - b.date.getTime());
  }, [currencies, events, range, impacts, includeHolidays]);

  const notes = useMemo<NewsNote[]>(() => {
    if (unavailableWeeks.length) {
      // Structured weeks replace the server's free-text warning with calm notes.
      return unavailableNotes(unavailableWeeks, locale, text);
    }

    return warning ? [{ key: 'warning', message: warning, tone: 'warning' }] : [];
  }, [locale, text, unavailableWeeks, warning]);

  const groupedEvents = useMemo(() => {
    const groups = new Map<string, ForexFactoryEvent[]>();
    for (const event of filteredEvents) {
      const key = dateKey(event.date);
      groups.set(key, [...(groups.get(key) ?? []), event]);
    }

    return [...groups.values()];
  }, [filteredEvents]);

  const toggleCurrency = (currency: string) => {
    setCurrencies((current) =>
      current.includes(currency)
        ? current.filter((value) => value !== currency)
        : [...current, currency],
    );
  };
  const symbolCurrencies = useMemo(() => {
    const clean = (symbol ?? '').replace(/[^A-Z]/gi, '').toUpperCase();

    return clean.length >= 6 ? [clean.slice(0, 3), clean.slice(3, 6)] : [];
  }, [symbol]);

  return (
    <div className="terminal-news">
      <header className="news-header">
        <div className="news-header__identity">
          <h3>{text('News')}</h3>
          <span
            className="news-header__count"
            aria-label={`${filteredEvents.length} events`}
          >
            {filteredEvents.length}
          </span>
        </div>
        <div className="news-header__actions">
          <Tooltip
            content="Refresh"
            placement="bottom"
            delay={180}
            offset={6}
          >
            <ControlButton
              type="button"
              aria-label={text('Refresh Forex Factory news')}
              onClick={() => void loadEvents(true)}
              className="news-control news-control--icon"
            >
              <RefreshCw
                className={cn('news-icon', loading && 'animate-spin')}
                aria-hidden="true"
              />
            </ControlButton>
          </Tooltip>
          <ControlButton
            ref={filterButtonRef}
            type="button"
            aria-expanded={filtersOpen}
            onClick={() => {
              setFiltersOpen((open) => !open);
              setImpactMenuOpen(false);
            }}
            className="news-control news-control--filter"
          >
            <Filter
              className="news-icon"
              aria-hidden="true"
            />
            <TerminalText label={'Filter'} />
            <ChevronDown
              className={cn('news-chevron', filtersOpen && 'rotate-180')}
              aria-hidden="true"
            />
          </ControlButton>
        </div>
      </header>
      {!loading && error && (
        <div
          role="alert"
          className="news-notice news-notice--error"
        >
          <p>{text('Could not load Forex Factory news.')}</p>
          <p className="news-notice__detail">
            <TerminalText label={error} />
          </p>
          <ControlButton
            type="button"
            onClick={() => void loadEvents(true)}
            className="news-notice__retry"
          >
            <TerminalText label={'Try again'} />
          </ControlButton>
        </div>
      )}
      {filtersOpen && (
        <div
          ref={filterContentRef}
          className="news-filters"
        >
          <div
            role="group"
            aria-label={text('News date range')}
            className="news-date-tabs"
          >
            {(['today', 'tomorrow', 'week', 'range'] as DateFilter[]).map((value) => (
              <ControlButton
                key={value}
                type="button"
                onClick={() => setDateFilter(value)}
                aria-pressed={dateFilter === value}
                className="news-date-tab"
              >
                <TerminalText label={value === 'range' ? 'Date range' : value} />
              </ControlButton>
            ))}
          </div>
          {dateFilter === 'range' && (
            <div className="news-date-range">
              <label className="news-date-field">
                <TerminalText label={'From'} />
                <ControlInput
                  aria-label={text('From')}
                  type="date"
                  value={fromDate}
                  onChange={(event) => setFromDate(event.target.value)}
                  className="news-date-input"
                />
              </label>
              <label className="news-date-field">
                <TerminalText label={'To'} />
                <ControlInput
                  aria-label={text('To')}
                  type="date"
                  value={toDate}
                  onChange={(event) => setToDate(event.target.value)}
                  className="news-date-input"
                />
              </label>
            </div>
          )}
          <div className="news-currency-section">
            <div className="news-section-heading">
              <span className="news-section-label">
                <TerminalText label={'Currencies'} />
              </span>
              {currencies.length > 0 && (
                <ControlButton
                  type="button"
                  onClick={() => setCurrencies([])}
                  className="news-control news-control--clear"
                >
                  <TerminalText label={'Clear'} />
                </ControlButton>
              )}
            </div>
            <div className="news-currency-options">
              {symbolCurrencies.length === 2 && (
                <ControlButton
                  type="button"
                  onClick={() => setCurrencies(symbolCurrencies)}
                  aria-pressed={symbolCurrencies.every((value) =>
                    currencies.includes(value),
                  )}
                  className="news-currency-chip news-currency-chip--pair"
                >
                  <TerminalText label={'Pair'} /> {symbolCurrencies.join('/')}
                </ControlButton>
              )}
              {CURRENCIES.map((currency) => (
                <ControlButton
                  key={currency}
                  type="button"
                  onClick={() => toggleCurrency(currency)}
                  aria-pressed={currencies.includes(currency)}
                  className="news-currency-chip"
                >
                  {currency}
                </ControlButton>
              ))}
            </div>
          </div>
          <div className="news-filter-footer">
            <label className="news-holiday">
              <ControlInput
                type="checkbox"
                checked={includeHolidays}
                onChange={(event) => setIncludeHolidays(event.target.checked)}
                className="peer sr-only"
              />
              <span className="news-holiday__checkbox">
                {includeHolidays && (
                  <Check
                    className="h-2.5 w-2.5 text-primary-foreground"
                    strokeWidth={3}
                  />
                )}
              </span>
              <span className="select-none">{text('Keep Bank Holidays')}</span>
            </label>
            <div
              ref={impactMenuRef}
              className="news-impact-control"
            >
              <ControlButton
                type="button"
                aria-haspopup="menu"
                aria-expanded={impactMenuOpen}
                onClick={() => setImpactMenuOpen((open) => !open)}
                className="news-control news-impact-trigger"
              >
                <span
                  className="news-impact-dots"
                  aria-hidden="true"
                >
                  {impacts.length > 0 && impacts.length < IMPACTS.length ? (
                    IMPACTS.filter((value) => impacts.includes(value)).map((value) => (
                      <span
                        key={value}
                        className={cn(
                          'h-1.5 w-1.5 rounded-full',
                          impactClass(value).split(' ')[0]!.replace('/15', ''),
                        )}
                      />
                    ))
                  ) : (
                    <span className="h-1.5 w-1.5 rounded-full bg-muted-foreground" />
                  )}
                </span>
                <span className="news-impact-label">
                  <TerminalText
                    label={
                      impacts.length === IMPACTS.length
                        ? 'All impact'
                        : impacts.length === 0
                          ? 'No impact'
                          : impacts.join(' + ')
                    }
                  />
                </span>
                <ChevronDown
                  className={cn('news-chevron', impactMenuOpen && 'rotate-180')}
                />
              </ControlButton>
              {impactMenuOpen && (
                <div
                  role="menu"
                  aria-label={text('Impact filter')}
                  className="news-impact-menu"
                >
                  {(['All', ...IMPACTS] as const).map((value) => (
                    <ControlButton
                      key={value}
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={
                        value === 'All'
                          ? impacts.length === IMPACTS.length
                            ? true
                            : impacts.length
                              ? 'mixed'
                              : false
                          : impacts.includes(value)
                      }
                      onClick={() => {
                        setImpacts((current) =>
                          value === 'All'
                            ? current.length === IMPACTS.length
                              ? []
                              : [...IMPACTS]
                            : current.includes(value)
                              ? current.filter((impact) => impact !== value)
                              : IMPACTS.filter(
                                  (impact) =>
                                    impact === value || current.includes(impact),
                                ),
                        );
                      }}
                      className="news-impact-option"
                    >
                      <span
                        className={cn(
                          'h-1.5 w-1.5 rounded-full',
                          value === 'All'
                            ? 'bg-muted-foreground'
                            : impactClass(value).split(' ')[0]!.replace('/15', ''),
                        )}
                      />
                      <TerminalText label={value === 'All' ? 'All impact' : value} />
                      {(value === 'All'
                        ? impacts.length === IMPACTS.length
                        : impacts.includes(value)) && (
                        <Check className="ml-auto h-3 w-3" />
                      )}
                    </ControlButton>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      <div
        ref={feedScrollbar}
        className="news-feed"
      >
        <div className="news-feed__content">
          {loading && (
            <PanelState
              loading
              title={text('Loading Forex Factory calendar...')}
            />
          )}
          {!loading &&
            !error &&
            notes.map((note) => (
              <p
                key={note.key}
                role="status"
                className={cn('news-notice', `news-notice--${note.tone}`)}
              >
                {note.message}
              </p>
            ))}
          {!loading && !error && notes.length === 0 && groupedEvents.length === 0 && (
            <PanelState
              title={text('No events match these filters.')}
              description="Try another date range or include more currencies and impact levels."
            />
          )}
          {!loading &&
            !error &&
            groupedEvents.map((group) => (
              <section key={dateKey(group[0]!.date)}>
                <h4 className="news-day-heading">
                  {group[0]!.date.toLocaleDateString(undefined, {
                    weekday: 'short',
                    month: 'short',
                    day: 'numeric',
                  })}
                </h4>
                <div>
                  {group.map((event) => (
                    <a
                      key={event.id}
                      href={event.url || 'https://www.forexfactory.com/calendar'}
                      target="_blank"
                      rel="noreferrer"
                      className="news-event"
                    >
                      <span className="news-event__time">
                        {event.date.toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                      <div className="news-event__body">
                        <div className="news-event__heading">
                          <p className="news-event__title">{event.title}</p>
                          <span
                            className={cn(
                              'news-event__impact',
                              impactClass(event.impact),
                            )}
                          >
                            {event.impact}
                          </span>
                        </div>
                        <div className="news-event__meta">
                          <span className="news-event__currency">
                            {event.country || '—'}
                          </span>
                          {event.forecast && (
                            <span>
                              <TerminalText label={'Forecast:'} /> {event.forecast}
                            </span>
                          )}
                          {event.previous && (
                            <span>
                              <TerminalText label={'Prev:'} /> {event.previous}
                            </span>
                          )}
                          <ExternalLink
                            className="news-event__external"
                            aria-hidden="true"
                          />
                        </div>
                      </div>
                    </a>
                  ))}
                </div>
              </section>
            ))}
        </div>
      </div>
      <a
        href={calendarUrl}
        target="_blank"
        rel="noreferrer"
        className="news-source-link"
      >
        <TerminalText label={'View on Forex Factory'} />{' '}
        <ExternalLink
          className="news-icon"
          aria-hidden="true"
        />
      </a>
    </div>
  );
}
