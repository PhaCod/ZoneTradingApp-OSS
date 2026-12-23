import { CalendarDays, RotateCcw, X } from 'lucide-react';
import type { Dispatch, ReactNode, SetStateAction } from 'react';
import {
  ControlButton,
  ControlInput,
} from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { Switch } from '../../../../../shared/ui/switch/Switch.tsx';
import { useDragOffset } from '../../../hooks/useDragOffset.ts';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import { cn } from '../../../lib/utils.ts';
import { DrawingNumber } from '../drawing-number-input/DrawingNumberInput.tsx';
import {
  DEFAULT_NEWS_OVERLAY_CONFIG,
  NEWS_LINE_OPACITIES,
  NEWS_LINE_STYLES,
  NEWS_LINE_WIDTH_MAX,
  NEWS_LINE_WIDTH_MIN,
  type NewsLineStyle,
  type NewsOverlayConfig,
} from '../constants.ts';
import './news-overlay-settings.css';

const STYLE_LABELS: Record<NewsLineStyle, string> = {
  solid: 'Solid',
  dashed: 'Dashed',
  dotted: 'Dotted',
};

const IMPACT_ROWS = [
  ['High Impact', 'showHigh', 'lineColor'],
  ['Medium Impact', 'showMedium', 'mediumColor'],
  ['Low Impact', 'showLow', 'lowColor'],
] as const;

function Group({ title, children }: { title: string; children: ReactNode }) {
  const text = useTerminalText();

  return (
    <section className="news-overlay-settings__group">
      <h3 className="news-overlay-settings__group-title">{text(title)}</h3>
      {children}
    </section>
  );
}

function Row({
  label,
  marker,
  disabled,
  children,
}: {
  label: string;
  marker?: string;
  disabled?: boolean;
  children: ReactNode;
}) {
  const text = useTerminalText();

  return (
    <div
      className={cn(
        'news-overlay-settings__row',
        disabled && 'news-overlay-settings__row--disabled',
      )}
    >
      <span className="news-overlay-settings__label">
        {marker && (
          <span
            aria-hidden="true"
            className="news-overlay-settings__dot"
            style={{ background: marker }}
          />
        )}
        {text(label)}
      </span>
      <span className="news-overlay-settings__controls">{children}</span>
    </div>
  );
}

function Toggle({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
}) {
  const text = useTerminalText();

  return (
    <Switch
      label={text(label)}
      labelHidden
      checked={checked}
      isDisabled={disabled}
      onChange={onChange}
      className="news-overlay-settings__switch"
    />
  );
}

function Segments<T extends string | number>({
  label,
  value,
  options,
  disabled,
  render,
  optionLabel,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly T[];
  disabled?: boolean;
  render: (option: T) => ReactNode;
  optionLabel: (option: T) => string;
  onChange: (value: T) => void;
}) {
  const text = useTerminalText();

  return (
    <div
      role="radiogroup"
      aria-label={text(label)}
      className="news-overlay-settings__segments"
    >
      {options.map((option) => (
        <ControlButton
          key={option}
          type="button"
          role="radio"
          aria-checked={option === value}
          aria-label={optionLabel(option)}
          title={optionLabel(option)}
          disabled={disabled}
          onClick={() => onChange(option)}
          className="news-overlay-settings__segment"
        >
          {render(option)}
        </ControlButton>
      ))}
    </div>
  );
}

function StylePreview({ style }: { style: NewsLineStyle }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 4"
      className="news-overlay-settings__style-preview"
    >
      <line
        x1="1"
        y1="2"
        x2="19"
        y2="2"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeDasharray={
          style === 'dashed' ? '4 3' : style === 'dotted' ? '0.1 3' : undefined
        }
      />
    </svg>
  );
}

export function NewsOverlaySettings({
  config,
  onChange,
  onClose,
}: {
  config: NewsOverlayConfig;
  onChange: Dispatch<SetStateAction<NewsOverlayConfig>>;
  onClose: () => void;
}) {
  const text = useTerminalText();
  const drag = useDragOffset();
  const set = (patch: Partial<NewsOverlayConfig>) =>
    onChange((current) => ({ ...current, ...patch }));
  const off = !config.enabled;
  const close = () => {
    drag.reset();
    onClose();
  };
  const opacity = (NEWS_LINE_OPACITIES as readonly number[]).includes(config.lineOpacity)
    ? config.lineOpacity
    : DEFAULT_NEWS_OVERLAY_CONFIG.lineOpacity;

  return (
    <div
      role="dialog"
      aria-label={text('News Overlay Settings')}
      className="news-overlay-settings"
      style={drag.style}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          close();
        }
      }}
    >
      <header
        className="news-overlay-settings__header"
        onPointerDown={drag.onPointerDown}
      >
        <h2 className="news-overlay-settings__title">
          <CalendarDays
            strokeWidth={1.7}
            aria-hidden="true"
          />
          {text('News Overlay Settings')}
        </h2>
        <ControlButton
          type="button"
          aria-label={text('Close news overlay settings')}
          onClick={close}
          className="news-overlay-settings__icon-button"
        >
          <X aria-hidden="true" />
        </ControlButton>
      </header>

      <div className="news-overlay-settings__body">
        <Group title="General">
          <Row label="Enable News Overlay">
            <Toggle
              label="Enable News Overlay"
              checked={config.enabled}
              onChange={(enabled) => set({ enabled })}
            />
          </Row>
          <Row
            label="Event markers"
            disabled={off}
          >
            <Toggle
              label="Event markers"
              checked={config.showMarkers}
              disabled={off}
              onChange={(showMarkers) => set({ showMarkers })}
            />
          </Row>
        </Group>

        <Group title="Line">
          <Row
            label="Show lines"
            disabled={off}
          >
            <Toggle
              label="Show lines"
              checked={config.showLines}
              disabled={off}
              onChange={(showLines) => set({ showLines })}
            />
          </Row>
          <Row
            label="Line style"
            disabled={off || !config.showLines}
          >
            <Segments
              label="Line style"
              value={config.lineStyle}
              options={NEWS_LINE_STYLES}
              disabled={off || !config.showLines}
              optionLabel={(style) => text(STYLE_LABELS[style])}
              render={(style) => <StylePreview style={style} />}
              onChange={(lineStyle) => set({ lineStyle })}
            />
          </Row>
          <Row
            label="Line width"
            disabled={off || !config.showLines}
          >
            <span className="news-overlay-settings__number">
              <DrawingNumber
                label="Line width"
                value={config.lineWidth}
                min={NEWS_LINE_WIDTH_MIN}
                max={NEWS_LINE_WIDTH_MAX}
                step={0.5}
                disabled={off || !config.showLines}
                onChange={(lineWidth) => set({ lineWidth: Number(lineWidth.toFixed(1)) })}
              />
              <span aria-hidden="true">px</span>
            </span>
          </Row>
          <Row
            label="Line opacity"
            disabled={off || !config.showLines}
          >
            <Segments<number>
              label="Line opacity"
              value={opacity}
              options={NEWS_LINE_OPACITIES}
              disabled={off || !config.showLines}
              optionLabel={(value) => `${value}%`}
              render={(value) => `${value}%`}
              onChange={(lineOpacity) => set({ lineOpacity })}
            />
          </Row>
        </Group>

        <Group title="Time Filters">
          <Row
            label="Show Past Events"
            disabled={off}
          >
            <Toggle
              label="Show Past Events"
              checked={config.showPast}
              disabled={off}
              onChange={(showPast) => set({ showPast })}
            />
          </Row>
          <Row
            label="Show Future Events"
            disabled={off}
          >
            <Toggle
              label="Show Future Events"
              checked={config.showFuture}
              disabled={off}
              onChange={(showFuture) => set({ showFuture })}
            />
          </Row>
        </Group>

        <Group title="Impact Levels">
          {IMPACT_ROWS.map(([label, visibleKey, colorKey]) => (
            <Row
              key={visibleKey}
              label={label}
              marker={config[colorKey]}
              disabled={off}
            >
              <ControlInput
                type="color"
                aria-label={`${text(label)} · ${text('Color')}`}
                title={config[colorKey]}
                value={config[colorKey]}
                disabled={off}
                onChange={(event) => set({ [colorKey]: event.target.value })}
                className="news-overlay-settings__swatch"
              />
              <Toggle
                label={label}
                checked={config[visibleKey]}
                disabled={off}
                onChange={(visible) => set({ [visibleKey]: visible })}
              />
            </Row>
          ))}
        </Group>
      </div>

      <footer className="news-overlay-settings__footer">
        <ControlButton
          type="button"
          onClick={() => onChange({ ...DEFAULT_NEWS_OVERLAY_CONFIG })}
          className="news-overlay-settings__reset"
        >
          <RotateCcw aria-hidden="true" />
          {text('Reset')}
        </ControlButton>
        <ControlButton
          type="button"
          onClick={close}
          className="news-overlay-settings__done"
        >
          {text('Done')}
        </ControlButton>
      </footer>
    </div>
  );
}
