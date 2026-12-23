import {
  Crosshair,
  Eye,
  LayoutTemplate,
  ListOrdered,
  type LucideIcon,
  Paintbrush,
  SlidersHorizontal,
  Tag,
  Type,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import {
  ControlButton,
  ControlInput,
} from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { cn } from '../../../lib/utils.ts';
import { ReplayDropdown } from '../replay-dropdown/ReplayDropdown.tsx';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';

export const drawingInput =
  'h-6 min-h-0 min-w-0 rounded border border-border bg-background px-2 text-[11px] outline-none focus:border-primary';
export function DrawingNumberField({
  label,
  value,
  min = -1e15,
  max = 1e15,
  step = 'any',
  onChange,
  className,
  disabled,
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number | 'any';
  onChange: (value: number) => void;
  className?: string;
  disabled?: boolean;
}) {
  const text = useTerminalText();
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
    const parsed = draft.trim() ? Number(draft) : NaN;
    const next = Number.isFinite(parsed) ? Math.max(min, Math.min(max, parsed)) : value;
    setDraft(String(next));
    if (next !== value) {
      onChange(next);
    }
  };

  return (
    <ControlInput
      type="number"
      aria-label={text(label)}
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
      className={cn(drawingInput, 'w-24 tabular-nums', className)}
    />
  );
}
export function DrawingColor({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const text = useTerminalText();

  return (
    <ControlInput
      type="color"
      aria-label={text(label)}
      title={text(label)}
      value={value.slice(0, 7)}
      onChange={(e) => onChange(e.target.value)}
      className="h-6 min-h-0 w-7 min-w-0 cursor-pointer rounded border border-border bg-transparent p-0.5"
    />
  );
}
export function DrawingToggle({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  const text = useTerminalText();

  return (
    <label className="inline-flex min-h-6 cursor-pointer items-center gap-2 text-[11px]">
      <ControlInput
        type="checkbox"
        aria-label={text(label)}
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="h-3.5 !min-h-0 w-3.5 !min-w-0 accent-primary"
      />
      {text(label)}
    </label>
  );
}
export function DrawingSettingsRow({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  const text = useTerminalText();

  return (
    <div className="drawing-settings__row">
      <div className="drawing-settings__row-copy">
        {text(label)}
        {hint && (
          <p className="mt-1 max-w-64 text-[11px] text-muted-foreground">{text(hint)}</p>
        )}
      </div>
      <div className="drawing-settings__row-controls">{children}</div>
    </div>
  );
}
export function DrawingSettingsSection({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const text = useTerminalText();

  return (
    <section className="drawing-settings__section">
      <h3 className="drawing-settings__section-title">{text(title)}</h3>
      {children}
    </section>
  );
}
export function DrawingSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: readonly string[];
  onChange: (value: string) => void;
}) {
  return (
    <ReplayDropdown
      label={label}
      value={value}
      options={options.map((value) => ({ value, label: value }))}
      onChange={onChange}
      restoreFocus
      className="max-w-44"
    />
  );
}

const TAB_META: Record<string, { icon: LucideIcon; description: string }> = {
  Style: { icon: Paintbrush, description: 'Line, color and shape appearance.' },
  Text: { icon: Type, description: 'Label content, font and placement.' },
  Coordinates: { icon: Crosshair, description: 'Anchor prices and times.' },
  Visibility: {
    icon: Eye,
    description: 'Show the drawing only on selected timeframes.',
  },
  Presets: {
    icon: LayoutTemplate,
    description: 'Built-in styles and saved templates.',
  },
  Levels: { icon: ListOrdered, description: 'Ratios, colors and level lines.' },
  Labels: { icon: Tag, description: 'Price, ratio and statistics labels.' },
  Inputs: { icon: SlidersHorizontal, description: 'Entry, targets and risk.' },
};

/** Vertical settings navigation shared by every drawing dialog (chart settings look). */
export function DrawingSettingsTabList<T extends string>({
  label,
  tabs,
  value,
  onChange,
}: {
  label: string;
  tabs: readonly T[];
  value: T;
  onChange: (tab: T) => void;
}) {
  const text = useTerminalText();

  return (
    <div
      role="tablist"
      aria-label={text(label)}
      aria-orientation="vertical"
      className="drawing-settings__tabs"
    >
      {tabs.map((tab) => {
        const Icon = TAB_META[tab]?.icon;

        return (
          <ControlButton
            key={tab}
            type="button"
            role="tab"
            aria-selected={tab === value}
            onClick={() => onChange(tab)}
            className="drawing-settings__tab"
          >
            {Icon && (
              <Icon
                strokeWidth={1.7}
                aria-hidden="true"
              />
            )}
            <span className="drawing-settings__tab-label">{text(tab)}</span>
          </ControlButton>
        );
      })}
    </div>
  );
}

/** Tab title and summary at the top of the active tab, like chart settings. */
export function DrawingSettingsTabHeading({ tab }: { tab: string }) {
  const text = useTerminalText();
  const description = TAB_META[tab]?.description;

  return (
    <div className="drawing-settings__heading">
      <h3 className="drawing-settings__heading-title">{text(tab)}</h3>
      {description && (
        <p className="drawing-settings__heading-description">{text(description)}</p>
      )}
    </div>
  );
}
