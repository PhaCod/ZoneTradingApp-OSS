import type { ReactNode } from 'react';

import { Tooltip } from '../../../../shared/ui/index.ts';
import { useOverlayScrollbar } from '../../../../shared/ui/scroll-area/useOverlayScrollbar.ts';
import { useTerminalText } from '../../i18n/useTerminalText.ts';

import './chart-pane-controls.css';

export function PaneControlTooltip({
  content,
  children,
}: {
  content: string;
  children: ReactNode;
}) {
  return (
    <Tooltip
      content={content}
      placement="bottom"
      delay={180}
      closeDelay={0}
      offset={6}
      wrapTrigger
      triggerClassName="chart-pane-controls__tooltip-trigger"
    >
      {children}
    </Tooltip>
  );
}

export function ChartPaneControls({ children }: { children: ReactNode }) {
  const text = useTerminalText();
  const scrollbar = useOverlayScrollbar('horizontal');

  return (
    <header
      ref={scrollbar}
      className="chart-pane-controls"
      role="toolbar"
      aria-label={text('Chart pane controls')}
    >
      <div className="chart-pane-controls__row">{children}</div>
    </header>
  );
}
