import { Children, cloneElement, isValidElement } from 'react';
import type { HTMLAttributes, ReactElement, Ref } from 'react';

/** Compose a trigger onto its existing shared control without nested buttons. */
export function Slot({
  children,
  ref,
  ...props
}: HTMLAttributes<HTMLElement> & { ref?: Ref<HTMLElement> }) {
  const child = Children.only(children);
  if (!isValidElement<HTMLAttributes<HTMLElement>>(child)) {
    return null;
  }
  const merged = { ...props, ...child.props, ...(ref ? { ref } : {}) };
  for (const key of ['onClick', 'onPointerDown', 'onKeyDown'] as const) {
    const outer = props[key];
    const inner = child.props[key];
    if (outer && inner) {
      Object.assign(merged, {
        [key]: (event: never) => {
          inner(event);
          outer(event);
        },
      });
    }
  }

  return cloneElement(child as ReactElement, merged);
}
