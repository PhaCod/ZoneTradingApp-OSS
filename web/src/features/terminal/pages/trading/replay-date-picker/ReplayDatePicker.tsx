import { CalendarDays, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { useRef, useState, type CSSProperties } from 'react';
import {
  ControlButton,
  ControlInput,
} from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import * as Dialog from '../../../../../shared/ui/dialog-parts/DialogParts.tsx';
import { cn } from '../../../lib/utils.ts';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import { useI18n } from '../../../../../shared/i18n/useI18n.ts';
import { ReplayDropdown } from '../replay-dropdown/ReplayDropdown.tsx';
import {
  calendarDateLabel,
  calendarMonthDays,
  parseCalendarDate,
} from '../replayCalendar.ts';

const WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
const fieldClass =
  'h-7 rounded-sm border border-border bg-background/40 px-2 py-0 text-xs text-foreground outline-none focus:border-primary';
const iconClass =
  'flex h-7 w-7 items-center justify-center rounded-sm text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-30';

export function ReplayDatePicker({
  value,
  onSelect,
  disabled,
}: {
  value: number;
  onSelect: (timestamp: number) => void;
  disabled?: boolean;
}) {
  const text = useTerminalText();
  const { locale } = useI18n();
  const dateLocale = locale === 'vi' ? 'vi-VN' : 'en-GB';
  const months = Array.from({ length: 12 }, (_, month) => ({
    value: String(month),
    label: new Date(2000, month, 1).toLocaleString(dateLocale, { month: 'long' }),
  }));
  const display = new Intl.DateTimeFormat(dateLocale, {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const dayLabel = new Intl.DateTimeFormat(dateLocale, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  const [open, setOpen] = useState(false);
  const [dateText, setDateText] = useState(() => calendarDateLabel(new Date(value)));
  const [hour, setHour] = useState(() =>
    String(new Date(value).getHours()).padStart(2, '0'),
  );
  const [minute, setMinute] = useState(() =>
    String(new Date(value).getMinutes()).padStart(2, '0'),
  );
  const [view, setView] = useState(
    () => new Date(new Date(value).getFullYear(), new Date(value).getMonth(), 1),
  );
  const [position, setPosition] = useState<CSSProperties>({});
  const trigger = useRef<HTMLButtonElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const selected = parseCalendarDate(dateText);
  const today = new Date();
  const endToday = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate(),
  ).getTime();
  const years = Array.from({ length: today.getFullYear() - 1969 }, (_, index) => ({
    value: String(today.getFullYear() - index),
    label: String(today.getFullYear() - index),
  }));
  const days = calendarMonthDays(view.getFullYear(), view.getMonth());
  const validTime =
    /^\d{1,2}$/.test(hour) &&
    /^\d{1,2}$/.test(minute) &&
    Number(hour) < 24 &&
    Number(minute) < 60;
  const chosen =
    selected && validTime
      ? new Date(
          selected.getFullYear(),
          selected.getMonth(),
          selected.getDate(),
          Number(hour),
          Number(minute),
        ).getTime()
      : null;

  const setDay = (day: Date, focus = false) => {
    if (day.getTime() > endToday || day.getFullYear() < 1970) {
      return;
    }
    setDateText(calendarDateLabel(day));
    setView(new Date(day.getFullYear(), day.getMonth(), 1));
    if (focus) {
      requestAnimationFrame(() =>
        grid.current
          ?.querySelector<HTMLButtonElement>(`[data-day="${calendarDateLabel(day)}"]`)
          ?.focus(),
      );
    }
  };
  const changeOpen = (next: boolean) => {
    if (next) {
      const current = new Date(value);
      setDateText(calendarDateLabel(current));
      setHour(String(current.getHours()).padStart(2, '0'));
      setMinute(String(current.getMinutes()).padStart(2, '0'));
      setView(new Date(current.getFullYear(), current.getMonth(), 1));
      const rect = trigger.current?.getBoundingClientRect();
      if (rect) {
        const above = rect.top - 14;
        setPosition({
          left: Math.max(8, Math.min(rect.left, window.innerWidth - 292)),
          ...(above >= 370
            ? { bottom: window.innerHeight - rect.top + 6, maxHeight: above }
            : { top: 8, maxHeight: window.innerHeight - 16 }),
        });
      }
    }
    setOpen(next);
  };

  return (
    <Dialog.Root
      modal={false}
      open={open}
      onOpenChange={changeOpen}
    >
      <Dialog.Trigger
        ref={trigger}
        disabled={disabled}
        aria-label={text('Replay start date')}
        className="inline-flex h-7 items-center gap-2 rounded-sm border border-border bg-background/40 px-2 text-[11px] text-foreground outline-none hover:bg-secondary focus-visible:border-primary disabled:opacity-40"
      >
        <CalendarDays className="h-3 w-3 shrink-0 text-muted-foreground" />
        <span className="whitespace-nowrap">{display.format(value)}</span>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Content
          style={position}
          onKeyDown={(event) => event.stopPropagation()}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            trigger.current?.blur();
          }}
          className="fixed z-[140] w-[284px] overflow-y-auto rounded-sm border border-border bg-card p-3 text-foreground outline-none"
        >
          <div className="mb-3 flex items-center justify-between">
            <Dialog.Title className="text-xs font-medium">
              {text('Start replay')}
            </Dialog.Title>
            <Dialog.Close
              aria-label={text('Close date picker')}
              className={iconClass}
            >
              <X className="h-3 w-3" />
            </Dialog.Close>
          </div>
          <Dialog.Description className="sr-only">
            {text('Choose a starting date and local time.')}
          </Dialog.Description>
          <div className="mb-2 flex items-center gap-1">
            <ControlButton
              type="button"
              aria-label={text('Previous month')}
              disabled={view.getFullYear() === 1970 && view.getMonth() === 0}
              onClick={() =>
                setView(new Date(view.getFullYear(), view.getMonth() - 1, 1))
              }
              className={iconClass}
            >
              <ChevronLeft className="h-3 w-3" />
            </ControlButton>
            <ReplayDropdown
              label="Calendar month"
              value={String(view.getMonth())}
              options={months}
              restoreFocus
              onChange={(month) =>
                setView(new Date(view.getFullYear(), Number(month), 1))
              }
              className="min-w-0 flex-1"
            />
            <ReplayDropdown
              label="Calendar year"
              value={String(view.getFullYear())}
              options={years}
              restoreFocus
              onChange={(year) => setView(new Date(Number(year), view.getMonth(), 1))}
            />
            <ControlButton
              type="button"
              aria-label={text('Next month')}
              disabled={
                view.getFullYear() * 12 + view.getMonth() >=
                today.getFullYear() * 12 + today.getMonth()
              }
              onClick={() =>
                setView(new Date(view.getFullYear(), view.getMonth() + 1, 1))
              }
              className={iconClass}
            >
              <ChevronRight className="h-3 w-3" />
            </ControlButton>
          </div>
          <div className="mb-1 grid grid-cols-7 text-center text-[10px] text-muted-foreground">
            {WEEKDAYS.map((day) => (
              <span key={day}>{text(day)}</span>
            ))}
          </div>
          <div
            ref={grid}
            role="grid"
            aria-label={text('Starting date')}
          >
            {Array.from({ length: 6 }, (_, row) => (
              <div
                key={row}
                role="row"
                className="grid grid-cols-7"
              >
                {days.slice(row * 7, row * 7 + 7).map((day) => {
                  const label = calendarDateLabel(day);
                  const active = selected?.getTime() === day.getTime();

                  return (
                    <ControlButton
                      key={label}
                      type="button"
                      role="gridcell"
                      aria-label={dayLabel.format(day)}
                      aria-selected={active}
                      aria-current={day.getTime() === endToday ? 'date' : undefined}
                      data-day={label}
                      disabled={day.getTime() > endToday || day.getFullYear() < 1970}
                      onClick={() => setDay(day)}
                      onKeyDown={(event) => {
                        const offset = (
                          {
                            ArrowLeft: -1,
                            ArrowRight: 1,
                            ArrowUp: -7,
                            ArrowDown: 7,
                          } as Record<string, number>
                        )[event.key];
                        if (offset) {
                          event.preventDefault();
                          setDay(
                            new Date(
                              day.getFullYear(),
                              day.getMonth(),
                              day.getDate() + offset,
                            ),
                            true,
                          );
                        }
                      }}
                      className={cn(
                        'flex h-8 items-center justify-center rounded-sm text-[11px] outline-none hover:bg-secondary focus-visible:border focus-visible:border-primary disabled:opacity-20',
                        active
                          ? 'bg-primary/15 font-medium text-primary'
                          : day.getMonth() !== view.getMonth()
                            ? 'text-muted-foreground/50'
                            : 'text-foreground',
                      )}
                    >
                      {day.getDate()}
                    </ControlButton>
                  );
                })}
              </div>
            ))}
          </div>
          <div className="mt-3 flex items-center gap-2 border-t border-border pt-3">
            <label className="min-w-0 flex-1 text-[10px] text-muted-foreground">
              {text('Date')}
              <ControlInput
                aria-label={text('Start date')}
                placeholder={text('DD/MM/YYYY')}
                value={dateText}
                onChange={(event) => {
                  setDateText(event.target.value);
                  const day = parseCalendarDate(event.target.value);
                  if (day) {
                    setView(new Date(day.getFullYear(), day.getMonth(), 1));
                  }
                }}
                className={cn(fieldClass, 'mt-1 w-full')}
              />
            </label>
            <label className="text-[10px] text-muted-foreground">
              {text('Local time')}
              <div className="mt-1 flex items-center gap-1">
                <ControlInput
                  aria-label={text('Start hour')}
                  inputMode="numeric"
                  maxLength={2}
                  value={hour}
                  onChange={(event) => setHour(event.target.value.replace(/\D/g, ''))}
                  className={cn(fieldClass, 'w-9 px-1 text-center')}
                />
                <span>:</span>
                <ControlInput
                  aria-label={text('Start minute')}
                  inputMode="numeric"
                  maxLength={2}
                  value={minute}
                  onChange={(event) => setMinute(event.target.value.replace(/\D/g, ''))}
                  className={cn(fieldClass, 'w-9 px-1 text-center')}
                />
              </div>
            </label>
          </div>
          <div className="mt-3 flex items-center justify-between">
            <ControlButton
              type="button"
              onClick={() =>
                setDay(new Date(today.getFullYear(), today.getMonth(), today.getDate()))
              }
              className="h-7 px-1 text-[11px] text-muted-foreground hover:text-foreground"
            >
              {text('Today')}
            </ControlButton>
            <ControlButton
              type="button"
              aria-label={text('Go to replay date')}
              disabled={chosen == null || chosen > Date.now()}
              onClick={() => {
                if (chosen == null || chosen > Date.now()) {
                  return;
                }
                onSelect(chosen);
                setOpen(false);
              }}
              className="h-7 rounded-sm border border-border bg-secondary px-3 text-[11px] text-foreground hover:border-primary/50 disabled:opacity-30"
            >
              {text('Go to date')}
            </ControlButton>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
