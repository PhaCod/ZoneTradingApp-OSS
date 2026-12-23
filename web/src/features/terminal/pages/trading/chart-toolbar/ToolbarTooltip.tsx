import type { ReactNode } from 'react';
import { Tooltip } from '../../../../../shared/ui/index.ts';

/** Same HeroUI tooltip as the Pine/Object tree/Zone AI buttons; the wrapper keeps
 * menu triggers and custom buttons as the actual interactive elements. */
export function ToolbarTooltip({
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
      triggerClassName="chart-toolbar-tooltip-trigger"
    >
      {children}
    </Tooltip>
  );
}
