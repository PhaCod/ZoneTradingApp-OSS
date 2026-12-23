import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { useI18n } from '../../i18n/useI18n.ts';
import { cn } from '../../lib/cn.ts';
import { useScopedTheme } from '../../theme/theme-scope/useScopedTheme.ts';
import { Button } from '../button/Button.tsx';
import { GuideMascot } from '../guide-mascot/GuideMascot.tsx';
import { placeCard, sameRect, scopeBox, targetRect } from './placement.ts';
import type { GuideLabels, GuideRect, GuideTourProps } from './types.ts';
import './guide-tour.css';

/** The guide's buttons in the chart UI's language. */
function useGuideLabels(): GuideLabels {
  const { t } = useI18n();

  return {
    step: (n, total) =>
      t('guideStep').replace('{n}', String(n)).replace('{total}', String(total)),
    next: t('guideNext'),
    back: t('guideBack'),
    skip: t('guideSkip'),
    done: t('guideDone'),
    doIt: t('guideDoIt'),
  };
}

/**
 * A step-by-step guide with Zoni: each step can highlight a control (the rest is
 * dimmed), explain it and press it ("Do it now"). `scope: 'window'` dims the
 * whole window; an element keeps the guide inside it (for example a modal
 * dialog, whose outside is already dimmed and must not take clicks).
 */
export function GuideTour({
  steps,
  labels: customLabels,
  onClose,
  scope,
  anchor,
  testId = 'guide-tour',
}: GuideTourProps) {
  const theme = useScopedTheme();
  const defaultLabels = useGuideLabels();
  const labels = customLabels ?? defaultLabels;
  const [index, setIndex] = useState(0);
  const [rect, setRect] = useState<GuideRect | null>(null);
  const card = useRef<HTMLDivElement | null>(null);
  const step = steps[index] ?? steps[0];
  const last = index === steps.length - 1;
  const target = step?.target;

  useEffect(() => {
    steps[0]?.onEnter?.();
    // Only the first step: later steps enter through go().
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    target?.()?.scrollIntoView({ block: 'nearest' });
    const update = () =>
      setRect((current) => {
        const next = targetRect(target?.(), scopeBox(scope));

        return sameRect(current, next) ? current : next;
      });
    const frame = window.requestAnimationFrame(update);
    const timer = window.setInterval(update, 200);
    card.current?.focus();

    return () => {
      window.cancelAnimationFrame(frame);
      window.clearInterval(timer);
    };
  }, [scope, target]);

  if (!step) {
    return null;
  }

  const go = (next: number) => {
    const entering = steps[next];
    if (!entering) {
      return;
    }
    entering.onEnter?.();
    setIndex(next);
  };
  const doIt = () => {
    const element = step.target?.();
    onClose();
    element?.click();
  };

  const bounds = scopeBox(scope);
  const position = placeCard(bounds, rect, anchor ? targetRect(anchor, bounds) : null);

  const contained = scope !== 'window';

  return createPortal(
    <div
      className={cn('guide-tour', contained && 'guide-tour--contained')}
      data-spotlight={rect ? 'true' : undefined}
      data-theme={contained ? undefined : theme}
      data-testid={testId}
    >
      {rect && (
        <div
          className="guide-tour__hole"
          style={{
            left: rect.left - 4,
            top: rect.top - 4,
            width: rect.width + 8,
            height: rect.height + 8,
          }}
        />
      )}
      <div
        ref={card}
        className="guide-tour__card zt-popup"
        role="dialog"
        aria-label={step.title}
        tabIndex={-1}
        style={position}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            onClose();
          } else if (event.key === 'ArrowRight' && !last) {
            go(index + 1);
          } else if (event.key === 'ArrowLeft' && index > 0) {
            go(index - 1);
          }
        }}
      >
        <GuideMascot mood={step.mood} />
        <div className="guide-tour__content">
          <p className="guide-tour__step">{labels.step(index + 1, steps.length)}</p>
          <h3>{step.title}</h3>
          <p className="guide-tour__body">{step.body}</p>
        </div>
        <div className="guide-tour__actions">
          {!last && (
            <Button
              size="sm"
              variant="ghost"
              onPress={onClose}
            >
              {labels.skip}
            </Button>
          )}
          <span className="guide-tour__spacer" />
          {index > 0 && (
            <Button
              size="sm"
              variant="secondary"
              onPress={() => go(index - 1)}
            >
              {labels.back}
            </Button>
          )}
          {step.action && rect && (
            <Button
              size="sm"
              variant="secondary"
              onPress={doIt}
            >
              {labels.doIt}
            </Button>
          )}
          <Button
            size="sm"
            variant="primary"
            onPress={last ? onClose : () => go(index + 1)}
          >
            {last ? labels.done : labels.next}
          </Button>
        </div>
      </div>
    </div>,
    contained ? scope : document.body,
  );
}
