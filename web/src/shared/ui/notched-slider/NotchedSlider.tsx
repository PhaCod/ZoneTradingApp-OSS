import { Label as HeroLabel, Slider as HeroSlider } from '@heroui/react';
import { useEffect, useMemo, useRef } from 'react';

import { cn } from '../../lib/cn.ts';
import { SkeletonBlock } from '../skeleton-block/SkeletonBlock.tsx';
import { NOTCH_SPAN, cleanNotches, notchPosition, notchValue } from './scale.ts';
import type { NotchedSliderProps } from './types.ts';
import './notched-slider.css';

/**
 * A slider with evenly spaced notches at important values (like a quick-lot
 * bar): dragging between two notches moves continuously through the values in
 * between, snapped to `step`, and settles onto a notch near the thumb.
 */
export function NotchedSlider({
  label,
  notches,
  value,
  onChange,
  step = 0,
  format = String,
  output,
  markLabel,
  hideLabel = false,
  hideOutput = false,
  isDisabled,
  skeleton,
  className,
}: NotchedSliderProps) {
  const points = useMemo(() => cleanNotches(notches), [notches]);
  const root = useRef<HTMLDivElement>(null);
  const valueText = format(value);
  // The track works in notch units; assistive technology reads the real value.
  useEffect(() => {
    root.current
      ?.querySelector('input[type="range"]')
      ?.setAttribute('aria-valuetext', valueText);
  });
  if (skeleton) {
    return <SkeletonBlock height={44} />;
  }
  if (points.length < 2) {
    return null;
  }
  const last = (points.length - 1) * NOTCH_SPAN;

  return (
    <HeroSlider
      ref={root}
      className={cn(
        'notched-slider',
        hideLabel && hideOutput && 'notched-slider--bare',
        className,
      )}
      aria-label={hideLabel ? label : undefined}
      value={notchPosition(points, value)}
      minValue={0}
      maxValue={last}
      step={1}
      isDisabled={isDisabled}
      onChange={(next) => {
        if (typeof next === 'number') {
          const resolved = notchValue(points, next, step);
          if (resolved !== value) {
            onChange(resolved);
          }
        }
      }}
    >
      {!hideLabel && <HeroLabel>{label}</HeroLabel>}
      {!hideOutput && <HeroSlider.Output>{output ?? valueText}</HeroSlider.Output>}
      <HeroSlider.Track className="notched-slider__track">
        <HeroSlider.Fill />
        {points.map((point, index) => (
          <span
            key={point}
            aria-hidden="true"
            className="notched-slider__notch"
            data-filled={value >= point - 1e-9}
            style={{ left: `${(index / (points.length - 1)) * 100}%` }}
          />
        ))}
        <HeroSlider.Thumb />
      </HeroSlider.Track>
      <HeroSlider.Marks>
        {points.map((point, index) => (
          <HeroSlider.Mark
            key={point}
            value={index * NOTCH_SPAN}
          >
            {markLabel ? markLabel(point, index, points.length) : format(point)}
          </HeroSlider.Mark>
        ))}
      </HeroSlider.Marks>
    </HeroSlider>
  );
}
