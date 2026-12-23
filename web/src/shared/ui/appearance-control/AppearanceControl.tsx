import { Check, Palette, RotateCcw } from 'lucide-react';

import { Button } from '../button/Button.tsx';
import { ColorPicker } from '../color-picker/ColorPicker.tsx';
import { Popover } from '../popover/Popover.tsx';
import { Separator } from '../separator/Separator.tsx';
import { Switch } from '../switch/Switch.tsx';

import type { Loadable } from '../types.ts';
import type { PopoverProps } from '../popover/types.ts';
import type { ReactNode } from 'react';

import { colorPresets, useAppearance } from '../../theme/appearance.ts';

import { useI18n } from '../../i18n/useI18n.ts';
import { cn } from '../../lib/cn.ts';

import './appearance-control.css';

export function AppearanceControl({
  skeleton,
  compact = false,
  className,
  popoverClassName,
  placement,
  triggerContent,
}: Loadable & {
  compact?: boolean;
  className?: string;
  popoverClassName?: string;
  placement?: PopoverProps['placement'];
  triggerContent?: ReactNode;
}) {
  const settings = useAppearance();
  const { t } = useI18n();

  return (
    <Popover
      label={t('appearance')}
      skeleton={skeleton}
      triggerIcon={
        compact ? (
          <Palette
            size={14}
            strokeWidth={1.7}
          />
        ) : undefined
      }
      triggerClassName={className}
      triggerContent={triggerContent}
      className={cn('appearance-popover', popoverClassName)}
      contentClassName="appearance-popover-content"
      placement={placement}
    >
      <div className="appearance-panel">
        {/* Theme presets */}
        <section className="appearance-section">
          <div className="appearance-section-heading">
            <Palette
              size={13}
              strokeWidth={1.7}
              aria-hidden="true"
            />

            <h3>{t('themes')}</h3>
          </div>

          <div
            className="preset-grid"
            role="group"
            aria-label={t('themes')}
          >
            {colorPresets.map((preset) => {
              const selected = settings.preset === preset.id;

              return (
                <Button
                  key={preset.id}
                  variant="ghost"
                  className="preset-item"
                  aria-label={preset.name}
                  aria-pressed={selected}
                  onPress={() => {
                    settings.update({
                      preset: preset.id,
                      accent: preset.color,
                    });
                  }}
                >
                  <span className="preset-orb-container">
                    <span
                      className="preset-orb"
                      style={{
                        background: `linear-gradient(
                          140deg,
                          ${preset.gradient}
                        )`,
                      }}
                    >
                      {selected && (
                        <Check
                          size={14}
                          strokeWidth={2.2}
                          aria-hidden="true"
                        />
                      )}
                    </span>
                  </span>

                  <span className="preset-name">{preset.name}</span>
                </Button>
              );
            })}
          </div>
        </section>

        {/* Separator */}
        <div className="appearance-separator">
          <Separator />
        </div>

        {/* Appearance settings */}
        <section className="appearance-section">
          {/* Vibrant mode */}
          <div className="appearance-vibrant">
            <div className="appearance-vibrant-info">
              <span className="appearance-vibrant-label">{t('vibrant')}</span>

              <p className="appearance-description">{t('vibrantHint')}</p>
            </div>

            <div className="appearance-vibrant-control">
              <Switch
                label={''}
                checked={settings.vibrant}
                onChange={(vibrant) => {
                  settings.update({ vibrant });
                }}
              />
            </div>
          </div>

          {/* Custom accent */}
          <div className="appearance-custom-color">
            <ColorPicker
              label={t('customColor')}
              value={settings.accent}
              onChange={(accent) => {
                settings.update({
                  accent,
                  preset: 'custom',
                });
              }}
              className="appearance-color-picker"
              showPalette
              showEyeDropper
              showRecentColors
            />
          </div>
        </section>

        {/* Separator */}
        <div className="appearance-separator">
          <Separator />
        </div>

        {/* Reset */}
        <div className="appearance-footer">
          <Button
            variant="ghost"
            className="appearance-reset-button"
            onPress={settings.reset}
          >
            <RotateCcw
              size={13}
              strokeWidth={1.7}
              aria-hidden="true"
            />

            <span>{t('reset')}</span>
          </Button>
        </div>
      </div>
    </Popover>
  );
}
