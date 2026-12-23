import { Popover as HeroPopover } from '@heroui/react';
import { createContext, useContext, useState, useEffect, useRef } from 'react';
import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode, Ref } from 'react';
import { Slot } from '../slot/Slot.tsx';
import { ControlButton } from '../control-primitives/ControlPrimitives.tsx';
import { useScopedTheme } from '../../theme/theme-scope/useScopedTheme.ts';
import { cn } from '../../lib/cn.ts';
import '../popover/popover.css';

const MenuContext = createContext({ open: false, close: () => {} });
const RadioContext = createContext({ value: '', change: (_value: string) => {} });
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
  const change = (next: boolean) => {
    setInternal(next);
    onOpenChange?.(next);
  };

  return (
    <MenuContext.Provider value={{ open: open ?? internal, close: () => change(false) }}>
      <HeroPopover
        isOpen={open ?? internal}
        onOpenChange={change}
      >
        {children}
      </HeroPopover>
    </MenuContext.Provider>
  );
}
export function Trigger({
  asChild,
  ref,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  asChild?: boolean;
  ref?: Ref<HTMLButtonElement>;
}) {
  return asChild ? (
    <Slot
      {...props}
      ref={ref}
    />
  ) : (
    <ControlButton
      {...props}
      ref={ref}
    />
  );
}
export function Portal({ children }: { children: ReactNode }) {
  return children;
}
interface ContentProps extends HTMLAttributes<HTMLDivElement> {
  side?: 'top' | 'bottom' | 'left' | 'right';
  align?: 'start' | 'end' | 'center';
  sideOffset?: number;
  collisionPadding?: number;
  onCloseAutoFocus?: (event: Event) => void;
  onOpenAutoFocus?: (event: Event) => void;
  onPointerDownOutside?: (event: Event) => void;
  ref?: Ref<HTMLElement>;
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
}
export function Content({
  children,
  className,
  side = 'bottom',
  align = 'start',
  sideOffset = 6,
  collisionPadding = 8,
  onCloseAutoFocus: _closeFocus,
  onOpenAutoFocus: _openFocus,
  onPointerDownOutside: _outside,
  onEscapeKeyDown: _escape,
  ref,
  ...props
}: ContentProps) {
  const theme = useScopedTheme();
  const { open } = useContext(MenuContext);
  const wasOpen = useRef(open);
  const closeFocus = useRef(_closeFocus);
  useEffect(() => {
    closeFocus.current = _closeFocus;
  }, [_closeFocus]);
  useEffect(
    () => () => {
      if (wasOpen.current) {
        requestAnimationFrame(() =>
          closeFocus.current?.(new Event('closeAutoFocus', { cancelable: true })),
        );
      }
    },
    [],
  );
  useEffect(() => {
    if (wasOpen.current && !open) {
      requestAnimationFrame(() =>
        closeFocus.current?.(new Event('closeAutoFocus', { cancelable: true })),
      );
    }
    wasOpen.current = open;
  }, [open]);

  return (
    <HeroPopover.Content
      ref={ref}
      data-theme={theme}
      placement={
        side === 'left' || side === 'right' || align === 'center'
          ? side
          : `${side} ${align}`
      }
      offset={sideOffset}
      containerPadding={collisionPadding}
      className={cn('popover zt-popover', className)}
    >
      <HeroPopover.Dialog
        className="zt-menu-dialog"
        aria-label={props['aria-label'] ?? 'Options'}
      >
        <div
          {...props}
          role="menu"
        >
          {children}
        </div>
      </HeroPopover.Dialog>
    </HeroPopover.Content>
  );
}
export function Item({
  onSelect,
  disabled,
  children,
  ...props
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onSelect'> & {
  onSelect?: (event: Event) => void;
  textValue?: string;
}) {
  const { close } = useContext(MenuContext);

  return (
    <ControlButton
      {...props}
      role="menuitem"
      disabled={disabled}
      onClick={() => {
        const event = new Event('select', { cancelable: true });
        onSelect?.(event);
        if (!event.defaultPrevented) {
          close();
        }
      }}
    >
      {children}
    </ControlButton>
  );
}
export function RadioGroup({
  value,
  onValueChange,
  children,
  ...props
}: HTMLAttributes<HTMLDivElement> & {
  value: string;
  onValueChange: (value: string) => void;
}) {
  return (
    <RadioContext.Provider value={{ value, change: onValueChange }}>
      <div
        {...props}
        role="group"
      >
        {children}
      </div>
    </RadioContext.Provider>
  );
}
export function RadioItem({
  value,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { value: string }) {
  const radio = useContext(RadioContext);
  const { close } = useContext(MenuContext);

  return (
    <ControlButton
      {...props}
      aria-pressed={value === radio.value}
      role="menuitemradio"
      aria-checked={value === radio.value}
      data-state={value === radio.value ? 'checked' : 'unchecked'}
      onClick={() => {
        radio.change(value);
        close();
      }}
    />
  );
}
export function ItemIndicator(props: HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      {...props}
      aria-hidden="true"
    />
  );
}
export function Separator(props: HTMLAttributes<HTMLHRElement>) {
  return <hr {...props} />;
}
