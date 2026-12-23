import { useEffect, useRef, type RefObject } from 'react';

/** Capture outside clicks before chart drawing/drag handlers stop propagation. */
export function useDismissChartDropdown(
  open: boolean,
  root: RefObject<HTMLElement | null>,
  onClose: () => void,
  content?: RefObject<HTMLElement | null>,
  options: { dismissOnResize?: boolean; dismissOnWindowBlur?: boolean } = {},
): void {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) {
      return;
    }
    const close = () => closeRef.current();
    const outside = (event: PointerEvent) => {
      const path = event.composedPath();
      if (
        root.current &&
        !path.includes(root.current) &&
        (!content?.current || !path.includes(content.current))
      ) {
        close();
      }
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        close();
      }
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', keydown);
    if (options.dismissOnResize !== false) {
      window.addEventListener('resize', close);
    }
    if (options.dismissOnWindowBlur !== false) {
      window.addEventListener('blur', close);
    }

    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', keydown);
      if (options.dismissOnResize !== false) {
        window.removeEventListener('resize', close);
      }
      if (options.dismissOnWindowBlur !== false) {
        window.removeEventListener('blur', close);
      }
    };
  }, [open, root, content, options.dismissOnResize, options.dismissOnWindowBlur]);
}
