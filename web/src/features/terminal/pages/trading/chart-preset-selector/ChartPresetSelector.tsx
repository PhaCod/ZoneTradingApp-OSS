import { Check, Layers3, PanelsTopLeft, Save, Star, StarOff, X } from 'lucide-react';

import { useRef, useState } from 'react';

import {
  ControlButton,
  ControlInput,
} from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';

import * as Dialog from '../../../../../shared/ui/dialog-parts/DialogParts.tsx';
import * as Menu from '../../../../../shared/ui/menu-parts/MenuParts.tsx';

import { cn } from '../../../lib/utils.ts';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';

import type { SymbolChartPreset } from '../../../services/chartSymbolPresets.ts';

import { CHART_DROPDOWN, CHART_ICON_CONTROL } from '../chartControlStyles.ts';

import { CHART_TYPE_LABELS } from '../chartTypes.ts';

import './chart-preset-selector.css';
import { Tooltip } from '../../../../../shared/ui/tooltip/Tooltip.tsx';

export function ChartPresetSelector({
  presets,
  symbol,
  timeframe,
  selectedId,
  defaultId,
  onSelect,
  onSetDefault,
  onSave,
  variant = 'toolbar',
}: {
  presets: SymbolChartPreset[];
  symbol: string;
  timeframe: string;
  selectedId?: string;
  defaultId?: string;
  onSelect: (id: string | undefined) => void;
  onSetDefault: (id: string | undefined) => void;
  onSave: (name: string) => void;
  variant?: 'toolbar' | 'pane';
}) {
  const text = useTerminalText();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState('');

  const openingSaveRef = useRef(false);

  const selected = presets.find((preset) => preset.id === selectedId);

  const isDefault = Boolean(selected) && defaultId === selected?.id;

  const defaultName = `${symbol} ${presets.length + 1}`;

  const trimmedName = name.trim();

  const nameExists = presets.some(
    (preset) =>
      preset.name.localeCompare(trimmedName, undefined, { sensitivity: 'base' }) === 0,
  );

  const canSave = Boolean(trimmedName) && !nameExists;

  /* ========================================
     Save dialog
     ======================================== */

  const openSaveDialog = () => {
    openingSaveRef.current = true;

    setName(defaultName);
    setOpen(false);
    setSaving(true);
  };

  const save = () => {
    if (!canSave) {
      return;
    }

    onSave(trimmedName);
    setSaving(false);
  };

  return (
    <>
      <Menu.Root
        modal={false}
        open={open}
        onOpenChange={setOpen}
      >
        {/* ========================================
            Trigger
            ======================================== */}

        <Menu.Trigger asChild>
          <ControlButton
            type="button"
            aria-label={text('Chart preset')}
            aria-haspopup="menu"
            data-variant={variant}
            data-active={Boolean(selected)}
            className={cn(
              variant === 'pane' ? 'pane-control pane-control--icon' : CHART_ICON_CONTROL,
              'chart-preset-trigger',
            )}
          >
            <PanelsTopLeft
              size={14}
              strokeWidth={1.7}
              className="chart-preset-trigger-icon"
              aria-hidden="true"
            />
          </ControlButton>
        </Menu.Trigger>

        {/* ========================================
            Dropdown menu
            ======================================== */}

        <Menu.Portal>
          <Menu.Content
            align="end"
            sideOffset={5}
            collisionPadding={8}
            className={cn(CHART_DROPDOWN, 'chart-preset-menu')}
            onKeyDown={(event) => {
              event.stopPropagation();
            }}
            onCloseAutoFocus={(event) => {
              if (openingSaveRef.current || saving) {
                event.preventDefault();
                openingSaveRef.current = false;
              }
            }}
          >
            {/* Heading */}

            <div className="chart-preset-menu-heading">
              <span>{text('Chart preset')}</span>

              <span className="chart-preset-menu-count">{presets.length}</span>
            </div>

            {/* ========================================
                Shared settings
                ======================================== */}

            <Menu.Item
              className="chart-preset-menu-item"
              data-selected={!selected}
              onSelect={() => {
                onSelect(undefined);
              }}
            >
              <Layers3
                size={13}
                strokeWidth={1.7}
                className="chart-preset-item-icon"
                aria-hidden="true"
              />

              <span className="chart-preset-item-label">{text('Shared settings')}</span>

              {!selected && (
                <Check
                  size={12}
                  strokeWidth={1.8}
                  className="chart-preset-item-check"
                  aria-hidden="true"
                />
              )}
            </Menu.Item>

            {presets.length > 0 && <Menu.Separator className="chart-preset-separator" />}

            {/* ========================================
                Saved presets
                ======================================== */}

            <Menu.RadioGroup
              value={selectedId ?? ''}
              onValueChange={onSelect}
              className="chart-preset-menu-list"
            >
              {presets.map((preset) => {
                const active = selectedId === preset.id;

                const defaultPreset = defaultId === preset.id;

                return (
                  <Menu.RadioItem
                    key={preset.id}
                    value={preset.id}
                    data-selected={active}
                    data-default={defaultPreset}
                    className="chart-preset-menu-item"
                    aria-label={defaultPreset ? `${preset.name} (Default)` : preset.name}
                  >
                    {/* Preset icon */}

                    {defaultPreset ? (
                      <Star
                        size={13}
                        strokeWidth={1.7}
                        className="
                          chart-preset-item-icon
                          chart-preset-default-icon
                        "
                        aria-hidden="true"
                      />
                    ) : (
                      <PanelsTopLeft
                        size={13}
                        strokeWidth={1.7}
                        className="chart-preset-item-icon"
                        aria-hidden="true"
                      />
                    )}

                    {/* Preset name */}

                    <span className="chart-preset-item-label">{preset.name}</span>

                    {/* Chart type */}

                    <span className="chart-preset-item-meta">
                      {CHART_TYPE_LABELS[preset.chartType]}
                    </span>

                    {/* Chỉ render Check khi active */}

                    {active && (
                      <Check
                        size={12}
                        strokeWidth={1.8}
                        className="chart-preset-item-check"
                        aria-hidden="true"
                      />
                    )}
                  </Menu.RadioItem>
                );
              })}
            </Menu.RadioGroup>

            {/* Empty state */}

            {presets.length === 0 && (
              <p className="chart-preset-menu-empty">
                {text('No presets for this symbol yet.')}
              </p>
            )}

            {/* ========================================
                Default preset
                ======================================== */}

            {selected && (
              <>
                <Menu.Separator className="chart-preset-separator" />

                <Menu.Item
                  className="
                    chart-preset-menu-item
                    chart-preset-default-action
                  "
                  aria-label={
                    isDefault
                      ? `${text('Remove default for')} ${symbol} · ${timeframe}`
                      : `${text('Set as default for')} ${symbol} · ${timeframe}`
                  }
                  onSelect={() => {
                    onSetDefault(isDefault ? undefined : selected.id);
                  }}
                >
                  {isDefault ? (
                    <StarOff
                      size={13}
                      strokeWidth={1.7}
                      className="chart-preset-item-icon"
                      aria-hidden="true"
                    />
                  ) : (
                    <Star
                      size={13}
                      strokeWidth={1.7}
                      className="chart-preset-item-icon"
                      aria-hidden="true"
                    />
                  )}

                  <span className="chart-preset-item-label">
                    {isDefault ? text('Remove default') : text('Set as default')}
                  </span>
                </Menu.Item>

                <Tooltip
                  content={`${symbol} · ${timeframe}`}
                  inline
                >
                  <p className="chart-preset-default-description">
                    {symbol} · {timeframe}
                  </p>
                </Tooltip>
              </>
            )}

            {/* ========================================
                Save current preset
                ======================================== */}

            <Menu.Separator className="chart-preset-separator" />

            <Menu.Item
              className="
                chart-preset-menu-item
                chart-preset-save-action
              "
              onSelect={openSaveDialog}
            >
              <Save
                size={13}
                strokeWidth={1.7}
                className="chart-preset-item-icon"
                aria-hidden="true"
              />

              <span className="chart-preset-item-label">
                {text('Save current chart as…')}
              </span>
            </Menu.Item>
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>

      {/* ========================================
          Save chart preset dialog
          ======================================== */}

      <Dialog.Root
        open={saving}
        onOpenChange={setSaving}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="chart-preset-dialog-overlay">
            <Dialog.Content
              className="chart-preset-dialog"
              onKeyDown={(event) => {
                event.stopPropagation();
              }}
              onEscapeKeyDown={(event) => {
                event.stopPropagation();
              }}
            >
              {/* Header */}

              <header className="chart-preset-dialog-header">
                <Dialog.Title className="chart-preset-dialog-title">
                  {text('Save chart preset')}
                </Dialog.Title>

                <Dialog.Close
                  type="button"
                  aria-label={text('Close save chart preset')}
                  className={cn(CHART_ICON_CONTROL, 'chart-preset-dialog-close')}
                >
                  <X
                    size={13}
                    strokeWidth={1.7}
                  />
                </Dialog.Close>
              </header>

              {/* Form */}

              <form
                className="chart-preset-dialog-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  save();
                }}
              >
                {/* Preset name */}

                <ControlInput
                  autoFocus
                  aria-label={text('Preset name')}
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={80}
                  value={name}
                  aria-invalid={Boolean(trimmedName) && nameExists}
                  onFocus={(event) => {
                    event.currentTarget.select();
                  }}
                  onChange={(event) => {
                    setName(event.target.value);
                  }}
                  placeholder={text('Name this chart setup…')}
                  className="chart-preset-dialog-input"
                />

                {/* Description */}

                <Dialog.Description className="chart-preset-dialog-description">
                  {text(
                    'Save this symbol’s chart type, indicators, indicator styles and chart settings for quick switching.',
                  )}
                </Dialog.Description>

                {/* Duplicate name error */}

                {nameExists && trimmedName && (
                  <p
                    role="alert"
                    className="chart-preset-dialog-error"
                  >
                    {text('A preset with this name already exists for this symbol.')}
                  </p>
                )}

                {/* Separator */}

                <div
                  className="chart-preset-dialog-separator"
                  aria-hidden="true"
                />

                {/* Actions */}

                <div className="chart-preset-dialog-actions">
                  <Dialog.Close
                    type="button"
                    className="
                      chart-preset-dialog-button
                      chart-preset-dialog-cancel
                    "
                  >
                    {text('Cancel')}
                  </Dialog.Close>

                  <ControlButton
                    type="submit"
                    disabled={!canSave}
                    className="
                      chart-preset-dialog-button
                      chart-preset-dialog-submit
                    "
                  >
                    <Save
                      size={13}
                      strokeWidth={1.7}
                      aria-hidden="true"
                    />

                    <span>{text('Save preset')}</span>
                  </ControlButton>
                </div>
              </form>
            </Dialog.Content>
          </Dialog.Overlay>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
