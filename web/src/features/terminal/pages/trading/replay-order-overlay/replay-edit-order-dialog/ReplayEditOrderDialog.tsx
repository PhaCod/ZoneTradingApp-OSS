import { OrderEditDialog } from '../../order-edit-dialog/OrderEditDialog.tsx';
import type { Props } from './types.ts';

export function ReplayEditOrderDialog({
  editItem,
  book,
  symbol,
  setEditItem,
  execution,
  execute,
}: Props) {
  return (
    <OrderEditDialog
      item={editItem?.item ?? null}
      open={!!editItem}
      pending={editItem?.pending}
      referencePrice={
        editItem?.item
          ? editItem.item.side === 'BUY'
            ? book?.quotes[symbol]?.ask
            : book?.quotes[symbol]?.bid
          : undefined
      }
      partialAllowed
      onOpenChange={(open) => {
        if (!open) {
          setEditItem(null);
        }
      }}
      onSave={async (changes) => {
        if (changes.partialTakeProfits && execution) {
          const { partialTakeProfits, ...levels } = changes;
          if (Object.keys(levels).length) {
            await execute({
              type: 'modify',
              id: editItem!.item.id,
              changes: levels,
            });
          }
          await execute({
            type: 'modify',
            id: editItem!.item.id,
            changes: { partialTakeProfits },
          });
        } else {
          await execute({ type: 'modify', id: editItem!.item.id, changes });
        }
      }}
    />
  );
}
