import { useLayoutEffect, useRef, useState } from 'react';
import { workspaceTabPath } from './path.ts';
import './workspace-tab-outline.css';

export function WorkspaceTabOutline() {
  const ref = useRef<SVGSVGElement | null>(null);
  const [size, setSize] = useState({ width: 206, height: 34 });
  useLayoutEffect(() => {
    const svg = ref.current;
    if (!svg) {
      return;
    }
    const measure = () => {
      const { width, height } = svg.getBoundingClientRect();
      setSize((previous) =>
        previous.width === width && previous.height === height
          ? previous
          : { width, height },
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(svg);
    measure();

    return () => observer.disconnect();
  }, []);

  return (
    <svg
      ref={ref}
      className="workspace-tab-outline"
      viewBox={`0 0 ${size.width} ${size.height}`}
      preserveAspectRatio="none"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d={workspaceTabPath(size.width, size.height)}
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
