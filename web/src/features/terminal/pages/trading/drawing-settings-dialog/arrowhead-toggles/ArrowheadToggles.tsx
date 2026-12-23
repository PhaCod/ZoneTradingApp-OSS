import type { DrawingLine } from '../../constants.ts';
import { DrawingSettingsRow as SettingsRow } from '../../drawing-settings-controls/DrawingSettingsControls.tsx';
import { ReplayDropdown } from '../../replay-dropdown/ReplayDropdown.tsx';

export function ArrowheadToggles({
  drawing,
  patch,
}: {
  drawing: DrawingLine;
  patch: (p: Partial<DrawingLine>) => void;
}) {
  const trend = drawing.type === 'trendline';
  const end = drawing.type === 'arrow' ? drawing.arrowEnd !== false : !!drawing.arrowEnd;
  const shape = (label: string, value: boolean, pick: (arrow: boolean) => void) => (
    <SettingsRow label={label}>
      <ReplayDropdown
        label={label}
        value={value ? 'arrow' : 'normal'}
        options={END_SHAPES}
        onChange={(next) => pick(next === 'arrow')}
        restoreFocus
        className="w-28"
      />
    </SettingsRow>
  );

  return (
    <>
      {shape(trend ? 'Left end' : 'Start', drawing.arrowStart ?? false, (arrowStart) =>
        patch({ arrowStart }),
      )}
      {shape(trend ? 'Right end' : 'End', end, (arrowEnd) => patch({ arrowEnd }))}
    </>
  );
}

const END_SHAPES = [
  { value: 'normal', label: 'Normal' },
  { value: 'arrow', label: 'Arrow' },
];
