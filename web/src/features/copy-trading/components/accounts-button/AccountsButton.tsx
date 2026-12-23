import { useState } from 'react';
import { Server } from 'lucide-react';

import { Button, Tooltip } from '../../../../shared/ui/index.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import type { MarketSymbol } from '../../../market-data/api.ts';
import type { Workspaces } from '../../../workspaces/useWorkspaces.ts';
import { AccountsPanel } from '../accounts-panel/AccountsPanel.tsx';

/** Navbar entry to the Accounts / MT5 panel. */
export function AccountsButton({
  workspace,
  symbols,
  onPaneSymbol,
}: {
  workspace: Workspaces;
  symbols: readonly MarketSymbol[];
  onPaneSymbol: (symbol: string) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);

  return (
    <>
      <Tooltip
        content={t('copyAccountsTitle')}
        placement="bottom"
      >
        <Button
          isIconOnly
          variant="ghost"
          aria-label={t('copyAccountsTitle')}
          className="navbar-icon-trigger"
          onPress={() => setOpen(true)}
        >
          <Server
            size={14}
            strokeWidth={1.7}
            aria-hidden="true"
          />
        </Button>
      </Tooltip>
      {open && (
        <AccountsPanel
          workspace={workspace}
          symbols={symbols}
          onPaneSymbol={onPaneSymbol}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
