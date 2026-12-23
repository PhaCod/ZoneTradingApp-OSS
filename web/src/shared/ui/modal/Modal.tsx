import { Modal as HeroModal } from '@heroui/react';

import { useOverlayScrollbar } from '../scroll-area/useOverlayScrollbar.ts';
import { useScopedTheme } from '../../theme/theme-scope/useScopedTheme.ts';
import { SkeletonBlock } from '../skeleton-block/SkeletonBlock.tsx';
import { Button } from '../button/Button.tsx';
import type { ModalProps } from './types.ts';
import { cn } from '../../lib/cn.ts';
import '../popup-surface/popup-surface.css';

export function Modal({
  label,
  title,
  children,
  closeLabel,
  skeleton,
  className,
  triggerClassName,
  bodyClassName,
  isOpen,
  onOpenChange,
  hideTrigger,
  hideFooter,
  titleHidden,
  containerClassName,
  backdropClassName,
  footer,
  isDismissable = true,
}: ModalProps) {
  const scrollbarRef = useOverlayScrollbar();
  const theme = useScopedTheme();

  if (skeleton) {
    return <SkeletonBlock width={120} />;
  }
  const content = (
    <HeroModal.Backdrop
      className={backdropClassName}
      isOpen={hideTrigger ? isOpen : undefined}
      onOpenChange={hideTrigger ? onOpenChange : undefined}
      isDismissable={isDismissable}
      isKeyboardDismissDisabled={!isDismissable}
    >
      <HeroModal.Container className={containerClassName}>
        <HeroModal.Dialog
          data-theme={theme}
          className={cn('zt-popup zt-modal', className)}
        >
          <HeroModal.CloseTrigger
            aria-label={closeLabel}
            isDisabled={!isDismissable}
          />
          <HeroModal.Header className={titleHidden ? 'sr-only' : undefined}>
            <HeroModal.Heading>{title}</HeroModal.Heading>
          </HeroModal.Header>
          <HeroModal.Body
            ref={scrollbarRef}
            className={cn(bodyClassName)}
          >
            {children}
          </HeroModal.Body>
          {!hideFooter && (
            <HeroModal.Footer>
              {footer ?? (
                <Button
                  slot="close"
                  variant="secondary"
                >
                  {closeLabel}
                </Button>
              )}
            </HeroModal.Footer>
          )}
        </HeroModal.Dialog>
      </HeroModal.Container>
    </HeroModal.Backdrop>
  );
  if (hideTrigger) {
    return content;
  }

  return (
    <HeroModal
      isOpen={isOpen}
      onOpenChange={onOpenChange}
    >
      {!hideTrigger && (
        <Button
          variant="secondary"
          className={triggerClassName}
        >
          {label}
        </Button>
      )}
      {content}
    </HeroModal>
  );
}
