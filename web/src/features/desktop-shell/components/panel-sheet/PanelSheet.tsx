import { X } from 'lucide-react';
import { useContext, useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import { Button, ScrollArea } from '../../../../shared/ui/index.ts';
import { PanelSheetHost } from './sheetHost.ts';
import './panel-sheet.css';

/**
 * A dialog inside the app panel (the panel stays the app's only window). It
 * covers the panel body, keeps focus inside and closes with Escape.
 */
export function PanelSheet({
  title,
  closeLabel,
  onClose,
  children,
  footer,
  wide = false,
}: {
  title: string;
  closeLabel: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  const host = useContext(PanelSheetHost);
  const root = useRef<HTMLElement>(null);
  useEffect(() => {
    root.current?.focus();
  }, []);

  const sheet = (
    <div className="panel-sheet">
      <section
        ref={root}
        className={
          wide ? 'panel-sheet__dialog panel-sheet__dialog--wide' : 'panel-sheet__dialog'
        }
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            onClose();
          }
        }}
      >
        <header className="panel-sheet__header">
          <h3>{title}</h3>
          <Button
            isIconOnly
            size="sm"
            variant="ghost"
            aria-label={closeLabel}
            onPress={onClose}
          >
            <X size={14} />
          </Button>
        </header>
        <ScrollArea
          label={title}
          className="panel-sheet__body"
        >
          <div className="panel-sheet__content">{children}</div>
        </ScrollArea>
        {footer && <footer className="panel-sheet__footer">{footer}</footer>}
      </section>
    </div>
  );

  return host ? createPortal(sheet, host) : sheet;
}
