import { RotateCcw, X } from 'lucide-react';
import type { ReactNode } from 'react';
import * as Dialog from '../../../../shared/ui/dialog-parts/DialogParts.tsx';
import { ControlButton } from '../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { cn } from '../../../../shared/lib/cn.ts';
import { useDragOffset } from '../../../../shared/lib/useDragOffset.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import './indicator-settings-frame.css';
import { Tooltip } from '../../../../shared/ui/tooltip/Tooltip.tsx';

export function IndicatorSettingsFrame({
  title,
  children,
  onClose,
  onReset,
  resetLabel,
  description,
  closeLabel,
  className,
  open = true,
  doneLabel,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  /** Without it the footer has only the Done button. */
  onReset?: () => void;
  resetLabel?: string;
  description?: string;
  closeLabel?: string;
  className?: string;
  open?: boolean;
  doneLabel?: string;
}) {
  const drag = useDragOffset();
  const { t } = useI18n();

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          drag.reset();
          onClose();
        }
      }}
    >
      <Dialog.Content
        style={drag.style}
        className={cn('indicator-settings-frame', className)}
      >
        <header
          className="indicator-settings-frame__header"
          onPointerDown={drag.onPointerDown}
        >
          <Dialog.Title>{title}</Dialog.Title>
          <Dialog.Close
            aria-label={closeLabel ?? `Close ${title} settings`}
            className="indicator-settings-frame__close"
          >
            <X size={14} />
          </Dialog.Close>
        </header>
        <Tooltip
          content={description ?? ''}
          wrapTrigger
          triggerClassName="zt-tooltip-block"
          isDisabled={!description}
        >
          <Dialog.Description
            className={description ? 'indicator-settings-frame__description' : 'sr-only'}
          >
            {description ? description : t('indicatorSettingsDescription')}
          </Dialog.Description>
        </Tooltip>
        {children}
        <footer className="indicator-settings-frame__footer">
          {onReset && (
            <ControlButton
              onClick={onReset}
              className="indicator-settings-frame__reset"
            >
              <RotateCcw size={14} />
              {resetLabel}
            </ControlButton>
          )}
          <Dialog.Close className="indicator-settings-frame__done">
            {doneLabel ?? t('done')}
          </Dialog.Close>
        </footer>
      </Dialog.Content>
    </Dialog.Root>
  );
}
