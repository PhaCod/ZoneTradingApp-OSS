import { Clock3, Minus, Plus, X } from 'lucide-react';
import { useState } from 'react';
import { ControlButton } from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import * as Dialog from '../../../../../shared/ui/dialog-parts/DialogParts.tsx';
import { cn } from '../../../lib/utils.ts';
import { CHART_CONTROL, CHART_ICON_CONTROL } from '../chartControlStyles.ts';
import { TerminalText } from '../../../i18n/TerminalText.tsx';

const pad = (n: number) => String(n).padStart(2, '0');

function parse(value: string) {
  const match = /^(\d{2})(\d{2})-(\d{2})(\d{2})(?::([1-7]+))?$/.exec(value);

  return {
    times: match
      ? [
          Number(match[1]) * 60 + Number(match[2]),
          Number(match[3]) * 60 + Number(match[4]),
        ]
      : [0, 0],
    days: match?.[5] ?? '1234567',
  };
}

const formatted = (minutes: number) =>
  `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;

export function SessionTimePicker({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [times, setTimes] = useState([0, 0]);
  const [days, setDays] = useState('1234567');
  const [endpoint, setEndpoint] = useState(0);
  const [unit, setUnit] = useState<'hours' | 'minutes'>('hours');
  const saved = parse(value);
  const hour = Math.floor(times[endpoint]! / 60);
  const minute = times[endpoint]! % 60;
  const changeOpen = (next: boolean) => {
    if (next) {
      const parsed = parse(value);
      setTimes(parsed.times);
      setDays(parsed.days);
      setEndpoint(0);
      setUnit('hours');
    }
    setOpen(next);
  };
  const select = (n: number) => {
    setTimes(
      times.map((time, index) =>
        index !== endpoint ? time : unit === 'hours' ? n * 60 + minute : hour * 60 + n,
      ),
    );
    if (unit === 'hours') {
      setUnit('minutes');
    }
  };
  const step = (delta: number) =>
    setTimes(
      times.map((time, index) =>
        index === endpoint
          ? (time + delta * (unit === 'hours' ? 60 : 1) + 1440) % 1440
          : time,
      ),
    );
  const apply = () => {
    const raw = times.map((time) => formatted(time).replace(':', '')).join('-');
    onChange(raw + (days.length === 7 ? '' : `:${days}`));
    setOpen(false);
  };
  const selected = unit === 'hours' ? hour : minute;
  const angle = ((unit === 'hours' ? hour % 12 : minute / 5) * Math.PI) / 6 - Math.PI / 2;
  const radius = unit === 'hours' && (hour === 0 || hour > 12) ? 30 : 42;

  return (
    <Dialog.Root
      open={open}
      onOpenChange={changeOpen}
    >
      <Dialog.Trigger
        aria-label={label}
        className={cn(CHART_CONTROL, 'min-w-36 justify-between tabular-nums')}
      >
        <Clock3 className="h-3.5 w-3.5 text-muted-foreground" />
        {formatted(saved.times[0]!)}
        <span className="text-muted-foreground">→</span>
        {formatted(saved.times[1]!)}
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[170] bg-black/30" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed left-1/2 top-1/2 z-[171] w-[326px] max-w-[calc(100vw-1rem)] -translate-x-1/2 -translate-y-1/2 rounded-md border border-border bg-card text-foreground outline-none"
        >
          <header className="flex h-11 items-center justify-between border-b border-border px-4">
            <Dialog.Title className="text-sm font-medium">
              <TerminalText label={'Session hours'} />
            </Dialog.Title>
            <Dialog.Close
              aria-label="Close session hours"
              className={CHART_ICON_CONTROL}
            >
              <X className="h-3.5 w-3.5" />
            </Dialog.Close>
          </header>
          <div className="px-4 pt-3">
            <div className="grid grid-cols-2 gap-2">
              {['Start', 'End'].map((name, index) => (
                <div
                  key={name}
                  className={cn(
                    'rounded-sm border px-3 py-2',
                    endpoint === index
                      ? 'border-primary/50 bg-primary/5'
                      : 'border-border',
                  )}
                >
                  <ControlButton
                    type="button"
                    className="block w-full text-left text-[10px] text-muted-foreground"
                    onClick={() => {
                      setEndpoint(index);
                      setUnit('hours');
                    }}
                  >
                    {name} <TerminalText label={'time'} />
                  </ControlButton>
                  <div className="mt-1 flex items-center gap-1 font-mono text-xl">
                    <ControlButton
                      type="button"
                      aria-label={`${name} hours`}
                      aria-pressed={endpoint === index && unit === 'hours'}
                      className={cn(
                        'rounded-sm px-1',
                        endpoint === index &&
                          unit === 'hours' &&
                          'bg-primary/10 text-primary',
                      )}
                      onClick={() => {
                        setEndpoint(index);
                        setUnit('hours');
                      }}
                    >
                      {pad(Math.floor(times[index]! / 60))}
                    </ControlButton>
                    <span className="text-muted-foreground">:</span>
                    <ControlButton
                      type="button"
                      aria-label={`${name} minutes`}
                      aria-pressed={endpoint === index && unit === 'minutes'}
                      className={cn(
                        'rounded-sm px-1',
                        endpoint === index &&
                          unit === 'minutes' &&
                          'bg-primary/10 text-primary',
                      )}
                      onClick={() => {
                        setEndpoint(index);
                        setUnit('minutes');
                      }}
                    >
                      {pad(times[index]! % 60)}
                    </ControlButton>
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-2 flex items-center justify-between text-[10px] text-muted-foreground">
              <span>
                <TerminalText label={'24-hour clock ·'} /> {unit}
              </span>
              <span>
                <TerminalText
                  label={
                    times[1]! <= times[0]!
                      ? times[1] === times[0]
                        ? '24-hour session'
                        : 'Ends next day'
                      : 'Same day'
                  }
                />
              </span>
            </div>
            <div
              role="group"
              aria-label={`Choose ${unit}`}
              tabIndex={0}
              onKeyDown={(e) => {
                if (['ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowLeft'].includes(e.key)) {
                  e.preventDefault();
                  step(e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 1 : -1);
                }
              }}
              className="relative mx-auto my-3 h-60 w-60 rounded-full bg-secondary/50 outline-none focus-visible:ring-1 focus-visible:ring-primary"
            >
              <svg
                viewBox="0 0 100 100"
                className="pointer-events-none absolute inset-0 h-full w-full"
                aria-hidden="true"
              >
                <line
                  x1="50"
                  y1="50"
                  x2={50 + Math.cos(angle) * radius}
                  y2={50 + Math.sin(angle) * radius}
                  stroke="currentColor"
                  strokeWidth="0.6"
                  className="text-primary"
                />
                <circle
                  cx="50"
                  cy="50"
                  r="1"
                  className="fill-primary"
                />
              </svg>
              {Array.from({ length: unit === 'hours' ? 24 : 12 }, (_, i) => {
                const n = unit === 'hours' ? i : i * 5;
                const r = unit === 'hours' && (n === 0 || n > 12) ? 30 : 42;
                const a =
                  ((unit === 'hours' ? n % 12 : n / 5) * Math.PI) / 6 - Math.PI / 2;

                return (
                  <ControlButton
                    type="button"
                    key={n}
                    aria-label={`${pad(n)} ${unit}`}
                    aria-pressed={selected === n}
                    onClick={() => select(n)}
                    style={{
                      left: `${50 + Math.cos(a) * r}%`,
                      top: `${50 + Math.sin(a) * r}%`,
                    }}
                    className={cn(
                      'absolute flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full text-xs tabular-nums outline-none focus-visible:ring-1 focus-visible:ring-primary',
                      selected === n
                        ? 'bg-primary text-primary-foreground'
                        : 'hover:bg-primary/10',
                    )}
                  >
                    {pad(n)}
                  </ControlButton>
                );
              })}
            </div>
            <div className="flex items-center justify-center gap-4 text-xs">
              <ControlButton
                type="button"
                aria-label={`Decrease ${unit}`}
                className={CHART_ICON_CONTROL}
                onClick={() => step(-1)}
              >
                <Minus className="h-3 w-3" />
              </ControlButton>
              <span className="w-16 text-center font-mono tabular-nums">
                {formatted(times[endpoint]!)}
              </span>
              <ControlButton
                type="button"
                aria-label={`Increase ${unit}`}
                className={CHART_ICON_CONTROL}
                onClick={() => step(1)}
              >
                <Plus className="h-3 w-3" />
              </ControlButton>
            </div>
            <div className="my-3 flex justify-between gap-1">
              {['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map((day, index) => {
                const key = String(index + 1);
                const active = days.includes(key);

                return (
                  <ControlButton
                    type="button"
                    key={day}
                    aria-label={day}
                    aria-pressed={active}
                    onClick={() =>
                      setDays(
                        active
                          ? days.length > 1
                            ? days.replace(key, '')
                            : days
                          : [...days, key].sort().join(''),
                      )
                    }
                    className={cn(
                      'h-7 w-8 rounded-sm border text-[10px]',
                      active
                        ? 'border-primary/30 bg-primary/5 text-primary'
                        : 'border-border text-muted-foreground',
                    )}
                  >
                    {day}
                  </ControlButton>
                );
              })}
            </div>
          </div>
          <footer className="flex justify-end gap-2 border-t border-border px-4 py-3">
            <Dialog.Close className={CHART_CONTROL}>
              <TerminalText label={'Cancel'} />
            </Dialog.Close>
            <ControlButton
              type="button"
              className={cn(CHART_CONTROL, 'bg-secondary text-foreground')}
              onClick={apply}
            >
              <TerminalText label={'Apply hours'} />
            </ControlButton>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
