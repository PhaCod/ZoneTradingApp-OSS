import { Upload } from 'lucide-react';

import { Button, Tooltip } from '../../../../shared/ui/index.ts';
import { useTerminalText } from '../../../terminal/i18n/useTerminalText.ts';
import { openMt5Import } from '../mt5-import-dialog/events.ts';

/** Header action of the indicator menu: opens the MT5 import dialog. */
export function Mt5ImportButton({
  paneId,
  className,
  onOpen,
}: {
  paneId: string;
  className?: string;
  /** Called first, for example to close the menu. */
  onOpen?: () => void;
}) {
  const text = useTerminalText();

  return (
    <Tooltip
      content={text('Import MT5 indicator (.ex5 / .set)')}
      inline
    >
      <Button
        variant="ghost"
        className={className}
        aria-label={text('Import MT5 indicator (.ex5 / .set)')}
        onPress={() => {
          onOpen?.();
          openMt5Import(paneId);
        }}
      >
        <Upload size={14} />
        MT5
      </Button>
    </Tooltip>
  );
}
