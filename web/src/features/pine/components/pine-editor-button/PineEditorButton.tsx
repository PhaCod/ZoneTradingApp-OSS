import { Code2 } from 'lucide-react';
import { useContext, useState } from 'react';
import { Button, Tooltip } from '../../../../shared/ui/index.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import { TerminalIndicatorContext } from '../../../terminal/integration/IndicatorContext.tsx';
import { PineEditor } from '../pine-editor/PineEditor.tsx';
import { cn } from '../../../../shared/lib/cn.ts';
import './pine-editor-button.css';

/** The open editor stays attached to its original pane, even if focus moves. */
export function PineEditorButton({ className }: { className?: string }) {
  const { t } = useI18n();
  const context = useContext(TerminalIndicatorContext);
  const [paneId, setPaneId] = useState<string | null>(null);
  const active = context?.layout.panes.find(
    (pane) => pane.id === context.layout.activePaneId,
  );
  const editing = context?.layout.panes.find((pane) => pane.id === paneId);

  return (
    <>
      <Tooltip
        content={t('pineEditor')}
        placement="bottom"
        delay={180}
      >
        <Button
          variant="ghost"
          isIconOnly
          aria-label={t('pineEditor')}
          aria-haspopup="dialog"
          aria-expanded={!!editing}
          isDisabled={!active}
          className={cn('chart-toolbar-pine', className)}
          onPress={() => setPaneId(active?.id ?? null)}
        >
          <Code2
            size={14}
            strokeWidth={1.7}
          />
        </Button>
      </Tooltip>
      {editing && context && (
        <PineEditor
          contextLabel={`${editing.symbol} · ${editing.timeframe}`}
          onClose={() => setPaneId(null)}
          onApply={(instance) =>
            context.onChange(editing.id, [...editing.indicators, instance])
          }
        />
      )}
    </>
  );
}
