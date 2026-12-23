import { useMemo, useState } from 'react';
import {
  brokerDrawingPrices,
  displayDrawingPrices,
} from '../../../../lib/chart-plugins/priceDisplay.ts';
import { type DrawingLine } from '../../constants.ts';
import { DrawingFloatingToolbar } from '../../drawing-floating-toolbar/DrawingFloatingToolbar.tsx';
import { DrawingSettingsDialog } from '../../drawing-settings-dialog/DrawingSettingsDialog.tsx';
import { ObjectTreePanel } from '../../object-tree-panel/ObjectTreePanel.tsx';

// Floating toolbar / settings dialog for the currently selected drawing.
// Extracted so the selection branching doesn't inflate ChartPanel's CC.
export function DrawingOverlays({
  drawing,
  priceOffset,
  accountEquity,
  accentColor,
  toolbarDock,
  toolbarStick,
  showSettings,
  currentTf,
  onUpdate,
  onClone,
  onRemove,
  onOpenSettings,
  onCloseSettings,
}: {
  drawing: DrawingLine | null;
  priceOffset: number;
  accountEquity: number;
  accentColor: string;
  toolbarDock: 'left' | 'right' | 'top' | 'bottom';
  toolbarStick: boolean;
  showSettings: boolean;
  currentTf: string;
  onUpdate: (d: DrawingLine) => void;
  onClone: () => void;
  onRemove: () => void;
  onOpenSettings: () => void;
  onCloseSettings: () => void;
}) {
  const [initialTab, setInitialTab] = useState<
    'Style' | 'Text' | 'Coordinates' | undefined
  >();
  const displayed = useMemo(
    () => (drawing ? displayDrawingPrices(drawing, priceOffset) : null),
    [drawing, priceOffset],
  );
  if (!drawing) {
    return null;
  }
  const update = (edited: DrawingLine) =>
    onUpdate(brokerDrawingPrices(edited, drawing, priceOffset));
  if (showSettings) {
    return (
      <DrawingSettingsDialog
        drawing={displayed!}
        accountEquity={accountEquity}
        accentColor={accentColor}
        currentTf={currentTf}
        initialTab={initialTab}
        onUpdate={update}
        onRemove={onRemove}
        onClose={() => {
          setInitialTab(undefined);
          onCloseSettings();
        }}
      />
    );
  }

  return (
    <DrawingFloatingToolbar
      drawing={displayed!}
      accentColor={accentColor}
      toolbarDock={toolbarDock}
      toolbarStick={toolbarStick}
      onUpdate={update}
      onClone={onClone}
      onRemove={onRemove}
      onOpenSettings={() => {
        setInitialTab('Style');
        onOpenSettings();
      }}
      onOpenTextSettings={() => {
        setInitialTab('Text');
        onOpenSettings();
      }}
    />
  );
}

// Object-tree toggle button + panel. Extracted so the open/close branching
// doesn't inflate ChartPanel's cognitive complexity.
export function ObjectTreeOverlay({
  drawings,
  priceOffset,
  selectedIds,
  pipDigits,
  currentTf,
  open,
  onToggle,
  onSelect,
  onUpdate,
  onRemove,
  onReorder,
}: {
  drawings: DrawingLine[];
  priceOffset: number;
  selectedIds: string[];
  pipDigits: number;
  currentTf: string;
  open: boolean;
  onToggle: () => void;
  onSelect: (d: DrawingLine) => void;
  onUpdate: (d: DrawingLine) => void;
  onRemove: (id: string) => void;
  onReorder: (d: DrawingLine, dir: 'front' | 'back') => void;
}) {
  return (
    <>
      {open && (
        <ObjectTreePanel
          drawings={drawings}
          priceOffset={priceOffset}
          selectedIds={selectedIds}
          pipDigits={pipDigits}
          currentTf={currentTf}
          onSelect={onSelect}
          onUpdate={onUpdate}
          onRemove={onRemove}
          onReorder={onReorder}
          onClose={onToggle}
        />
      )}
    </>
  );
}
