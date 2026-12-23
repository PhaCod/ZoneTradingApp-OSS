import {
  Checkbox as HeroCheckbox,
  Input as HeroInput,
  TextArea as HeroTextArea,
} from '@heroui/react';
import { Children, forwardRef, isValidElement } from 'react';
import type {
  ButtonHTMLAttributes,
  ChangeEvent,
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from 'react';
import { Button } from '../button/Button.tsx';
import { ColorPicker } from '../color-picker/ColorPicker.tsx';
import { Select } from '../select/Select.tsx';
import { Tooltip } from '../tooltip/Tooltip.tsx';
import { Slider } from '../slider/Slider.tsx';
import { cn } from '../../lib/cn.ts';
import { useI18n } from '../../i18n/useI18n.ts';
import '../checkbox/checkbox.css';
import './control-primitives.css';

/** Native-shaped props let domain components retain their event handlers while
 * all visual controls still come from the shared HeroUI source in shared/ui. */
export const ControlButton = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement>
>(function ControlButton(
  {
    disabled,
    className,
    type = 'button',
    onFocus,
    onBlur,
    onClick,
    role,
    value: _value,
    title,
    ...props
  },
  ref,
) {
  // `title` becomes the shared tooltip, never the browser's native one; icon-only
  // buttons keep it as their accessible name.
  const named =
    props['aria-label'] !== undefined ||
    props['aria-labelledby'] !== undefined ||
    Children.toArray(props.children).some(
      (child) => typeof child === 'string' || typeof child === 'number',
    );
  const button = (
    <Button
      {...props}
      aria-label={title && !named ? title : props['aria-label']}
      ref={(node) => {
        if (node && role) {
          node.setAttribute('role', role);
        }
        if (node) {
          for (const [key, value] of Object.entries(props)) {
            if (key.startsWith('aria-') && value !== undefined) {
              node.setAttribute(key, String(value));
            }
          }
        }
        if (typeof ref === 'function') {
          ref(node);
        } else if (ref) {
          ref.current = node;
        }
      }}
      onClick={
        onClick
          ? (event) => {
              if (event.currentTarget instanceof HTMLButtonElement) {
                onClick(event as React.MouseEvent<HTMLButtonElement>);
              }
            }
          : undefined
      }
      onFocus={
        onFocus
          ? (event) => {
              if (event.currentTarget instanceof HTMLButtonElement) {
                onFocus(event as React.FocusEvent<HTMLButtonElement>);
              }
            }
          : undefined
      }
      onBlur={
        onBlur
          ? (event) => {
              if (event.currentTarget instanceof HTMLButtonElement) {
                onBlur(event as React.FocusEvent<HTMLButtonElement>);
              }
            }
          : undefined
      }
      type={type}
      isDisabled={disabled}
      variant="ghost"
      className={cn('zt-control-button', className)}
    />
  );

  return title ? <Tooltip content={title}>{button}</Tooltip> : button;
});

function inputChange(value: string, checked?: boolean): ChangeEvent<HTMLInputElement> {
  const input = document.createElement('input');
  input.value = value;
  if (checked !== undefined) {
    input.checked = checked;
  }

  return { target: input, currentTarget: input } as ChangeEvent<HTMLInputElement>;
}

export const ControlInput = forwardRef<
  HTMLInputElement,
  InputHTMLAttributes<HTMLInputElement>
>(function ControlInput({ type = 'text', className, onChange, disabled, ...props }, ref) {
  const { t } = useI18n();
  const label = props['aria-label'] ?? props.title ?? props.name ?? t('controlValue');
  if (type === 'color') {
    return (
      <ColorPicker
        label={label}
        value={String(props.value ?? props.defaultValue ?? '#000000')}
        onChange={(value) => onChange?.(inputChange(value))}
        isDisabled={disabled}
        className={cn('zt-control-color', className)}
      />
    );
  }
  if (type === 'checkbox') {
    return (
      <HeroCheckbox
        aria-label={label}
        isSelected={props.checked}
        defaultSelected={props.defaultChecked}
        isDisabled={disabled}
        onChange={(checked) =>
          onChange?.(inputChange(String(props.value ?? 'on'), checked))
        }
        className={className}
      >
        <HeroCheckbox.Content aria-label={label}>
          <HeroCheckbox.Control>
            <HeroCheckbox.Indicator />
          </HeroCheckbox.Control>
        </HeroCheckbox.Content>
      </HeroCheckbox>
    );
  }
  if (type === 'range') {
    return (
      <Slider
        label={label}
        value={Number(props.value ?? props.defaultValue ?? 0)}
        min={Number(props.min ?? 0)}
        max={Number(props.max ?? 100)}
        step={Number(props.step ?? 1)}
        isDisabled={disabled}
        className={cn('zt-control-range', className)}
        onChange={(value) => onChange?.(inputChange(String(value)))}
      />
    );
  }

  const { title, ...inputProps } = props;
  const input = (
    <HeroInput
      {...inputProps}
      aria-label={props['aria-label'] ?? title}
      ref={ref}
      type={type}
      disabled={disabled}
      onChange={onChange}
      className={cn('zt-control-input', className)}
    />
  );

  return title ? (
    <Tooltip
      content={title}
      inline
    >
      {input}
    </Tooltip>
  ) : (
    input
  );
});

interface OptionProps {
  value?: string | number;
  children?: ReactNode;
  label?: string;
  disabled?: boolean;
}

function optionsFromChildren(
  children: ReactNode,
  group?: string,
): Array<{ value: string; label: string; group?: string }> {
  return Children.toArray(children).flatMap((child) => {
    if (!isValidElement<OptionProps>(child)) {
      return [];
    }
    if (child.type === 'option') {
      return [
        {
          value: String(child.props.value ?? child.props.children ?? ''),
          label: String(child.props.children ?? child.props.label ?? ''),
          group,
        },
      ];
    }

    return optionsFromChildren(
      child.props.children,
      child.type === 'optgroup' ? child.props.label : group,
    );
  });
}

export function ControlSelect({
  children,
  value,
  defaultValue,
  onChange,
  disabled,
  className,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement>) {
  const { t } = useI18n();

  return (
    <Select
      label={props['aria-label'] ?? props.title ?? props.name ?? t('controlSelect')}
      labelHidden
      value={String(value ?? defaultValue ?? '')}
      options={optionsFromChildren(children)}
      isDisabled={disabled}
      triggerClassName={cn('zt-control-select', className)}
      onChange={(next) => {
        const select = document.createElement('select');
        select.add(new Option(next, next));
        select.value = next;
        onChange?.({
          target: select,
          currentTarget: select,
        } as ChangeEvent<HTMLSelectElement>);
      }}
    />
  );
}

export const ControlTextArea = forwardRef<
  HTMLTextAreaElement,
  TextareaHTMLAttributes<HTMLTextAreaElement>
>(function ControlTextArea({ className, ...props }, ref) {
  return (
    <HeroTextArea
      {...props}
      ref={ref}
      className={cn('zt-control-input', className)}
    />
  );
});
