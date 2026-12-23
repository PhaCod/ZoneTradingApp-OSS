import { ListTree } from 'lucide-react';
import { Button, Tooltip } from '../../../../../shared/ui/index.ts';
import { cn } from '../../../../../shared/lib/cn.ts';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import { useObjectTreeStore } from '../object-tree-panel/objectTreeStore.ts';
import './object-tree-button.css';

/** Navbar toggle for the object tree; the active chart pane shows the panel. */
export function ObjectTreeButton({ className }: { className?: string }) {
  const text = useTerminalText();
  const open = useObjectTreeStore((state) => state.open);
  const toggle = useObjectTreeStore((state) => state.toggle);

  return (
    <Tooltip
      content={text('Object tree')}
      placement="bottom"
      delay={180}
    >
      <Button
        variant="ghost"
        isIconOnly
        aria-label={text('Object tree')}
        aria-pressed={open}
        className={cn('chart-toolbar-object-tree', className)}
        onPress={toggle}
      >
        <ListTree
          size={14}
          strokeWidth={1.7}
        />
      </Button>
    </Tooltip>
  );
}
