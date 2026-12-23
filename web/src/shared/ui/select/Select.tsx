import {
  ListBox as HeroListBox,
  Label as HeroLabel,
  Select as HeroSelect,
  Header as HeroHeader,
  Virtualizer,
  ListLayout,
} from '@heroui/react';
import { useEffect, useMemo, useRef, useState } from 'react';

import { useOverlayScrollbar } from '../scroll-area/useOverlayScrollbar.ts';
import { useScopedTheme } from '../../theme/theme-scope/useScopedTheme.ts';
import { SkeletonBlock } from '../skeleton-block/SkeletonBlock.tsx';
import { Tooltip } from '../tooltip/Tooltip.tsx';
import type { SelectOption, SelectProps } from './types.ts';
import { cn } from '../../lib/cn.ts';

import './select.css';
import '../popover/popover.css';

export function Select({
  label,
  value,
  options,
  onChange,
  skeleton,
  isDisabled,
  labelHidden = false,
  className = '',
  triggerIcon,
  triggerClassName,
  popoverClassName,
  showIndicator = true,
  restoreFocus = true,
  onArrowStep,
}: SelectProps) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const scrollbarRef = useOverlayScrollbar();
  const theme = useScopedTheme();
  const groups = useMemo(() => {
    const result = new Map<string, SelectOption[]>();
    for (const item of options) {
      const name = item.group ?? '';
      const group = result.get(name) ?? [];
      group.push(item);
      result.set(name, group);
    }

    return [...result];
  }, [options]);
  const virtual = options.length > 60;
  useEffect(() => {
    const trigger = triggerRef.current;
    if (!trigger || !onArrowStep) {
      return;
    }
    const step = (event: KeyboardEvent) => {
      if (open || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) {
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      onArrowStep(event.key === 'ArrowLeft' ? -1 : 1);
      trigger.blur();
    };
    trigger.addEventListener('keydown', step, true);

    return () => trigger.removeEventListener('keydown', step, true);
  }, [open, onArrowStep, skeleton]);
  if (skeleton) {
    return (
      <SkeletonBlock
        width={triggerIcon ? 36 : undefined}
        height={triggerIcon ? 36 : labelHidden ? 36 : 66}
      />
    );
  }
  const option = (item: SelectOption) => (
    <HeroListBox.Item
      id={item.value}
      key={item.value}
      textValue={item.label}
      data-value={item.value}
    >
      <HeroLabel>{item.label}</HeroLabel>
      <HeroListBox.ItemIndicator />
    </HeroListBox.Item>
  );
  const list = (
    <HeroListBox
      aria-label={label}
      ref={virtual ? scrollbarRef : undefined}
      className={virtual ? 'zt-select-virtual-list' : undefined}
      items={groups.some(([name]) => name) ? undefined : options}
    >
      {groups.some(([name]) => name)
        ? groups.map(([group, items]) =>
            group ? (
              <HeroListBox.Section key={group}>
                <HeroHeader>{group}</HeroHeader>
                {items.map(option)}
              </HeroListBox.Section>
            ) : (
              items.map(option)
            ),
          )
        : option}
    </HeroListBox>
  );

  const trigger = (
    <HeroSelect.Trigger
      ref={triggerRef}
      aria-label={label}
      className={cn(triggerIcon && 'zt-icon-trigger', triggerClassName)}
    >
      {triggerIcon && <span aria-hidden="true">{triggerIcon}</span>}
      <HeroSelect.Value className={triggerIcon ? 'sr-only' : undefined}>
        {options.find((item) => item.value === value)?.caption ? (
          <HeroLabel>{options.find((item) => item.value === value)?.caption}</HeroLabel>
        ) : undefined}
      </HeroSelect.Value>
      {!triggerIcon && showIndicator && <HeroSelect.Indicator />}
    </HeroSelect.Trigger>
  );

  return (
    <HeroSelect
      isOpen={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next && !restoreFocus) {
          requestAnimationFrame(() => triggerRef.current?.blur());
        }
      }}
      aria-label={label}
      className={cn('zt-select', className)}
      value={options.some((item) => item.value === value) ? value : null}
      onChange={(key) => {
        if (key !== null) {
          onChange(String(key));
        }
      }}
      isDisabled={isDisabled || !options.length}
      placeholder="—"
    >
      {!labelHidden && <HeroLabel>{label}</HeroLabel>}
      {triggerIcon ? (
        <Tooltip
          content={`${label}: ${options.find((item) => item.value === value)?.label ?? ''}`}
          placement="left"
        >
          {trigger}
        </Tooltip>
      ) : (
        trigger
      )}
      <HeroSelect.Popover
        ref={virtual ? undefined : scrollbarRef}
        data-theme={theme}
        className={cn(
          'popover zt-popover',
          triggerIcon && 'zt-select-icon-popover',
          virtual && 'zt-select-virtual-popover',
          popoverClassName,
        )}
        placement={triggerIcon ? 'left top' : 'bottom start'}
      >
        {virtual ? (
          <Virtualizer
            layout={ListLayout}
            layoutOptions={{ rowSize: 30, headingSize: 26, gap: 2, padding: 4 }}
          >
            {list}
          </Virtualizer>
        ) : (
          list
        )}
      </HeroSelect.Popover>
    </HeroSelect>
  );
}
