import { ArrowUpDown, X } from 'lucide-react';
import { type PointerEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { Button } from '../../../../../shared/ui/index.ts';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import './mobile-order-sheet.css';

/** Drag distance (px) past which releasing the handle dismisses the sheet. */
const DISMISS_DISTANCE = 72;

/**
 * Small-screen order ticket: a floating button opens a bottom sheet that closes from
 * its close button, the dimmed backdrop, Escape, or by dragging the header down.
 */
export function MobileOrderSheet({ children }: { children: ReactNode }) {
  const text = useTerminalText();
  const [open, setOpen] = useState(false);
  const [offset, setOffset] = useState(0);
  const drag = useRef<{ pointerId: number; startY: number } | null>(null);

  const close = () => {
    drag.current = null;
    setOffset(0);
    setOpen(false);
  };

  useEffect(() => {
    if (!open) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        drag.current = null;
        setOffset(0);
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  const startDrag = (event: PointerEvent<HTMLElement>) => {
    if ((event.target as HTMLElement).closest('button')) {
      return;
    }
    drag.current = { pointerId: event.pointerId, startY: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const moveDrag = (event: PointerEvent<HTMLElement>) => {
    if (drag.current?.pointerId === event.pointerId) {
      setOffset(Math.max(0, event.clientY - drag.current.startY));
    }
  };
  const endDrag = (event: PointerEvent<HTMLElement>) => {
    if (drag.current?.pointerId !== event.pointerId) {
      return;
    }
    drag.current = null;
    if (offset > DISMISS_DISTANCE) {
      close();
    } else {
      setOffset(0);
    }
  };

  return (
    <div className="mobile-order-sheet-root">
      {!open && (
        <Button
          isIconOnly
          className="mobile-order-sheet__fab"
          aria-label={text('Open order panel')}
          aria-haspopup="dialog"
          onPress={() => setOpen(true)}
        >
          <ArrowUpDown
            size={18}
            strokeWidth={1.7}
            aria-hidden="true"
          />
        </Button>
      )}
      {open && (
        <>
          <div
            className="mobile-order-sheet__backdrop"
            aria-hidden="true"
            onClick={close}
          />
          <section
            role="dialog"
            aria-modal="true"
            aria-label={text('Order panel')}
            className="mobile-order-sheet"
            data-dragging={offset > 0 || undefined}
            style={offset ? { transform: `translateY(${offset}px)` } : undefined}
          >
            <header
              className="mobile-order-sheet__header"
              onPointerDown={startDrag}
              onPointerMove={moveDrag}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
            >
              <span
                className="mobile-order-sheet__handle"
                aria-hidden="true"
              />
              <Button
                variant="ghost"
                isIconOnly
                className="mobile-order-sheet__close"
                aria-label={text('Close order panel')}
                onPress={close}
              >
                <X
                  size={16}
                  strokeWidth={1.8}
                />
              </Button>
            </header>
            <div className="mobile-order-sheet__body">{children}</div>
          </section>
        </>
      )}
    </div>
  );
}
