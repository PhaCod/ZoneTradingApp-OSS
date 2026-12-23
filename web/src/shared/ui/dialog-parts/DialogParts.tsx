import { Modal as HeroModal } from '@heroui/react';
import { createContext, useContext, useState, useId, useEffect, useRef } from 'react';
import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode, Ref } from 'react';
import { Slot } from '../slot/Slot.tsx';
import { ControlButton } from '../control-primitives/ControlPrimitives.tsx';
import { useScopedTheme } from '../../theme/theme-scope/useScopedTheme.ts';
import { cn } from '../../lib/cn.ts';
import '../popup-surface/popup-surface.css';

const DialogContext = createContext({
  open: false,
  headingId: '',
  setOpen: (_open: boolean) => {},
});
export function Root({
  open,
  defaultOpen = false,
  onOpenChange,
  children,
}: {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
  modal?: boolean;
}) {
  const [internal, setInternal] = useState(defaultOpen);
  const headingId = useId();

  return (
    <DialogContext.Provider
      value={{
        open: open ?? internal,
        headingId,
        setOpen: (next) => {
          setInternal(next);
          onOpenChange?.(next);
        },
      }}
    >
      {children}
    </DialogContext.Provider>
  );
}
export function Portal({ children }: { children: ReactNode }) {
  return children;
}
export function Overlay({ children }: HTMLAttributes<HTMLDivElement>) {
  return children;
}
type TriggerProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  asChild?: boolean;
  ref?: Ref<HTMLButtonElement>;
};
export function Trigger({ asChild, ref, ...props }: TriggerProps) {
  const { setOpen } = useContext(DialogContext);

  return asChild ? (
    <Slot
      {...props}
      ref={ref}
      onClick={() => setOpen(true)}
    />
  ) : (
    <ControlButton
      {...props}
      ref={ref}
      onClick={() => setOpen(true)}
    />
  );
}
export function Close({ asChild, ...props }: TriggerProps) {
  const { setOpen } = useContext(DialogContext);

  return asChild ? (
    <Slot
      {...props}
      onClick={() => setOpen(false)}
    />
  ) : (
    <ControlButton
      {...props}
      onClick={() => setOpen(false)}
    >
      {props.children}
    </ControlButton>
  );
}
interface ContentProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  onOpenAutoFocus?: (event: Event) => void;
  onCloseAutoFocus?: (event: Event) => void;
  onPointerDownOutside?: (event: Event) => void;
  onInteractOutside?: (event: Event) => void;
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  forceMount?: boolean;
}
export function Content({
  children,
  className,
  ref,
  onOpenAutoFocus: _openFocus,
  onCloseAutoFocus: _closeFocus,
  onPointerDownOutside: _outside,
  onInteractOutside: _interact,
  onEscapeKeyDown: _escape,
  forceMount: _force,
  role: _role,
  ...props
}: ContentProps) {
  const { open, setOpen, headingId } = useContext(DialogContext);
  const theme = useScopedTheme();
  const wasOpen = useRef(open);
  const closeFocus = useRef(_closeFocus);
  useEffect(() => {
    closeFocus.current = _closeFocus;
  }, [_closeFocus]);
  useEffect(() => {
    if (wasOpen.current && !open) {
      closeFocus.current?.(new Event('closeAutoFocus', { cancelable: true }));
    }
    wasOpen.current = open;
  }, [open]);
  useEffect(() => {
    if (!open || !_openFocus) {
      return;
    }
    const frame = requestAnimationFrame(() =>
      _openFocus(new Event('openAutoFocus', { cancelable: true })),
    );

    return () => cancelAnimationFrame(frame);
  }, [open, _openFocus]);

  return (
    <HeroModal.Backdrop
      isOpen={open}
      onOpenChange={setOpen}
    >
      <HeroModal.Container>
        <HeroModal.Dialog
          style={{
            ...props.style,
            position: 'relative',
            inset: 'auto',
          }}
          data-theme={theme}
          aria-label={props['aria-label'] ?? 'Settings'}
          aria-labelledby={headingId}
          className={cn(
            'zt-popup zt-terminal-dialog',
            className,
            'relative left-auto top-auto translate-x-0 translate-y-0',
          )}
        >
          <div
            {...props}
            ref={ref}
            style={{ display: 'contents' }}
          >
            {children}
          </div>
        </HeroModal.Dialog>
      </HeroModal.Container>
    </HeroModal.Backdrop>
  );
}
export function Title(props: React.ComponentProps<typeof HeroModal.Heading>) {
  const { headingId } = useContext(DialogContext);

  return (
    <HeroModal.Heading
      {...props}
      id={headingId}
    />
  );
}
export function Description(props: HTMLAttributes<HTMLParagraphElement>) {
  return <p {...props} />;
}
