import { useState } from 'react';
import { Button } from '../button/Button.tsx';
import { Check, Copy, Pipette, Trash2 } from 'lucide-react';

import {
  ColorPicker as HeroColorPicker,
  ColorSwatch as HeroColorSwatch,
  Label as HeroLabel,
  ColorArea as HeroColorArea,
  ColorSlider as HeroColorSlider,
  ColorField as HeroColorField,
} from '@heroui/react';

import { useOverlayScrollbar } from '../scroll-area/useOverlayScrollbar.ts';
import { useScopedTheme } from '../../theme/theme-scope/useScopedTheme.ts';
import { useI18n } from '../../i18n/useI18n.ts';
import { SkeletonBlock } from '../skeleton-block/SkeletonBlock.tsx';

import type { ColorPickerProps } from './types.ts';
import { cn } from '../../lib/cn.ts';

import {
  DEFAULT_COLOR_PALETTE,
  getContrastColor,
  getRecentColors,
  saveRecentColors,
  clearRecentColors,
  normalizeHex,
} from './colors.ts';

import './color-picker.css';
import '../popover/popover.css';
import { Tooltip } from '../tooltip/Tooltip.tsx';

/* EyeDropper API type */

interface EyeDropperResult {
  sRGBHex: string;
}

interface EyeDropperInstance {
  open(): Promise<EyeDropperResult>;
}

type EyeDropperConstructor = new () => EyeDropperInstance;

type EyeDropperWindow = Window & {
  EyeDropper?: EyeDropperConstructor;
};

export function ColorPicker({
  label,
  value,
  onChange,
  skeleton,
  isDisabled,
  className,
  popoverClassName,
  labelHidden = false,

  showPalette = true,
  showEyeDropper = true,
  showRecentColors = true,
  palette = DEFAULT_COLOR_PALETTE,
  recentColorsLimit = 10,
}: ColorPickerProps) {
  const scrollbarRef = useOverlayScrollbar('vertical', {
    autoPadding: true,
    scrollbarGap: 2,
  });

  const theme = useScopedTheme();
  const { t } = useI18n();

  const [recentColors, setRecentColors] = useState<string[]>(() =>
    getRecentColors(recentColorsLimit),
  );

  const [picking, setPicking] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');

  const normalizedValue = normalizeHex(value) ?? value;

  const EyeDropper =
    typeof window !== 'undefined' ? (window as EyeDropperWindow).EyeDropper : undefined;

  const canUseEyeDropper =
    typeof window !== 'undefined' && window.isSecureContext && Boolean(EyeDropper);

  /* ========================================
     Recent colors
     ======================================== */

  const rememberColor = (color: string) => {
    if (!showRecentColors) {
      return;
    }

    const hex = normalizeHex(color);

    if (!hex) {
      return;
    }

    // Đọc lại storage để đồng bộ giữa nhiều ColorPicker.
    const previous = getRecentColors(recentColorsLimit);

    const next = [hex, ...previous.filter((item) => item !== hex)].slice(
      0,
      recentColorsLimit,
    );

    setRecentColors(next);
    saveRecentColors(next);
  };

  /* ========================================
     Color selection
     ======================================== */

  const selectColor = (color: string, remember = true) => {
    if (isDisabled) {
      return;
    }

    const hex = normalizeHex(color);

    if (!hex) {
      return;
    }

    setError('');
    setCopied(false);

    if (hex !== normalizedValue) {
      onChange(hex);
    }

    if (remember) {
      rememberColor(hex);
    }
  };

  /* ========================================
     EyeDropper
     ======================================== */

  const pickScreenColor = async () => {
    if (!EyeDropper || !canUseEyeDropper || picking || isDisabled) {
      return;
    }

    setError('');
    setPicking(true);

    try {
      const eyedropper = new EyeDropper();

      const result = await eyedropper.open();

      selectColor(result.sRGBHex);
    } catch (reason) {
      // Người dùng nhấn Escape để hủy.
      if (reason instanceof DOMException && reason.name === 'AbortError') {
        return;
      }

      setError(reason instanceof Error ? reason.message : 'Unable to pick screen color');
    } finally {
      setPicking(false);
    }
  };

  /* ========================================
     Copy HEX
     ======================================== */

  const copyHex = async () => {
    try {
      await navigator.clipboard.writeText(normalizedValue.toUpperCase());

      setCopied(true);
      setError('');
    } catch {
      setError('Unable to copy color');
    }
  };

  /* ========================================
     Clear recent colors
     ======================================== */

  const handleClearRecent = () => {
    clearRecentColors();
    setRecentColors([]);
  };

  if (skeleton) {
    return <SkeletonBlock height={30} />;
  }

  return (
    <HeroColorPicker
      value={value}
      onChange={(color) => {
        selectColor(color.toString('hex').toLowerCase(), false);
      }}
      className={cn('zt-color-picker', className)}
    >
      {/* ========================================
          Trigger
          ======================================== */}

      <HeroColorPicker.Trigger
        value={value}
        isDisabled={isDisabled}
        aria-label={label}
        onPress={() => {
          setRecentColors(getRecentColors(recentColorsLimit));

          setCopied(false);
          setError('');
        }}
      >
        <HeroColorSwatch
          color={value}
          className="zt-color-picker__trigger-swatch"
        />

        <HeroLabel className={labelHidden ? 'sr-only' : 'zt-color-picker__trigger-label'}>
          {label}
        </HeroLabel>

        <span className="zt-color-picker__trigger-value">
          {normalizedValue.toUpperCase()}
        </span>
      </HeroColorPicker.Trigger>

      {/* ========================================
          Popover
          ======================================== */}

      <HeroColorPicker.Popover
        ref={scrollbarRef}
        data-theme={theme}
        className={cn('popover zt-popover zt-color-picker-popover', popoverClassName)}
      >
        <div className="zt-color-picker__content">
          {/* Header */}

          <div className="zt-color-picker__header">
            <Tooltip
              content={label}
              inline
            >
              <span className="zt-color-picker__title">{label}</span>
            </Tooltip>

            {showEyeDropper && (
              <Button
                variant="ghost"
                isIconOnly
                type="button"
                className="
                  zt-color-picker__icon-button
                  zt-color-picker__eyedropper
                "
                data-picking={picking}
                isDisabled={!canUseEyeDropper || picking || isDisabled}
                aria-label={t('pickScreenColor')}
                aria-description={
                  canUseEyeDropper
                    ? 'Pick screen color'
                    : 'Screen color picking is unavailable in this browser'
                }
                onPress={() => {
                  void pickScreenColor();
                }}
              >
                <Pipette
                  size={14}
                  strokeWidth={1.7}
                />
              </Button>
            )}
          </div>

          {/* Saturation / Brightness */}

          <HeroColorArea
            aria-label={label}
            colorSpace="hsb"
            xChannel="saturation"
            yChannel="brightness"
            className="zt-color-picker__area"
            onChangeEnd={(color) => {
              rememberColor(color.toString('hex'));
            }}
          >
            <HeroColorArea.Thumb className="zt-color-picker__area-thumb" />
          </HeroColorArea>

          {/* Hue */}

          <HeroColorSlider
            channel="hue"
            colorSpace="hsb"
            aria-label={t('hue')}
            className="zt-color-picker__hue"
            onChangeEnd={(color) => {
              rememberColor(color.toString('hex'));
            }}
          >
            <HeroColorSlider.Track className="zt-color-picker__hue-track">
              <HeroColorSlider.Thumb className="zt-color-picker__hue-thumb" />
            </HeroColorSlider.Track>
          </HeroColorSlider>

          {/* HEX field */}

          <div className="zt-color-picker__hex-row">
            <HeroColorSwatch
              color={value}
              className="zt-color-picker__preview-swatch"
            />

            <HeroColorField
              aria-label={label}
              className="zt-color-picker__hex-field"
            >
              <HeroColorField.Group className="zt-color-picker__hex-group">
                <HeroColorField.Input
                  aria-label={`${label} hex`}
                  className="zt-color-picker__hex-input"
                  onBlur={() => {
                    rememberColor(normalizedValue);
                  }}
                />
              </HeroColorField.Group>
            </HeroColorField>

            <Button
              variant="ghost"
              isIconOnly
              type="button"
              className="zt-color-picker__icon-button"
              aria-label={copied ? 'Copied' : 'Copy HEX'}
              aria-description={copied ? 'Copied' : 'Copy HEX'}
              onPress={() => {
                void copyHex();
              }}
            >
              {copied ? (
                <Check
                  size={13}
                  strokeWidth={1.7}
                />
              ) : (
                <Copy
                  size={13}
                  strokeWidth={1.7}
                />
              )}
            </Button>
          </div>

          {/* ========================================
              Recommended colors
              ======================================== */}

          {showPalette && palette.length > 0 && (
            <>
              <div
                className="zt-color-picker__separator"
                aria-hidden="true"
              />

              <div
                className="zt-color-picker__palette"
                role="group"
                aria-label={t('colorPalette')}
              >
                {palette.map((color, index) => {
                  const hex = normalizeHex(color);

                  if (!hex) {
                    return null;
                  }

                  const selected = normalizedValue === hex;

                  return (
                    <Button
                      variant="ghost"
                      isIconOnly
                      key={`${hex}-${index}`}
                      type="button"
                      className="zt-color-picker__color-cell"
                      style={{
                        backgroundColor: hex,
                        color: getContrastColor(hex),
                      }}
                      aria-label={hex.toUpperCase()}
                      aria-pressed={selected}
                      aria-description={hex.toUpperCase()}
                      isDisabled={isDisabled}
                      onPress={() => selectColor(hex)}
                    >
                      {selected && (
                        <Check
                          size={11}
                          strokeWidth={2}
                          aria-hidden="true"
                        />
                      )}
                    </Button>
                  );
                })}
              </div>
            </>
          )}

          {/* ========================================
              Recent colors
              ======================================== */}

          {showRecentColors && recentColors.length > 0 && (
            <>
              <div
                className="zt-color-picker__separator"
                aria-hidden="true"
              />

              <div className="zt-color-picker__section">
                <span>{t('recentColors')}</span>

                <Button
                  variant="ghost"
                  isIconOnly
                  type="button"
                  className="
                    zt-color-picker__icon-button
                    zt-color-picker__clear-recent
                  "
                  aria-label={t('clearRecentColors')}
                  aria-description={t('clearRecentColors')}
                  onPress={handleClearRecent}
                >
                  <Trash2
                    size={12}
                    strokeWidth={1.7}
                  />
                </Button>
              </div>

              <div
                className="zt-color-picker__palette"
                role="group"
                aria-label={t('recentColors')}
              >
                {recentColors.map((color) => (
                  <Button
                    variant="ghost"
                    isIconOnly
                    key={color}
                    type="button"
                    className="zt-color-picker__color-cell"
                    style={{
                      backgroundColor: color,
                      color: getContrastColor(color),
                    }}
                    aria-description={color.toUpperCase()}
                    aria-label={color.toUpperCase()}
                    aria-pressed={normalizedValue === color}
                    isDisabled={isDisabled}
                    onPress={() => selectColor(color)}
                  >
                    {normalizedValue === color && (
                      <Check
                        size={11}
                        strokeWidth={2}
                        aria-hidden="true"
                      />
                    )}
                  </Button>
                ))}
              </div>
            </>
          )}

          {/* Error */}

          {error && (
            <p
              className="zt-color-picker__error"
              role="alert"
            >
              {error}
            </p>
          )}
        </div>
      </HeroColorPicker.Popover>
    </HeroColorPicker>
  );
}
