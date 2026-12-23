import type { ChartPreferences } from '../../../../hooks/useChartPreferences.ts';
import type { ChartColors } from '../../constants.ts';
import { ReplayDropdown } from '../../replay-dropdown/ReplayDropdown.tsx';
import { useUpdateChartPreferences } from '../context.ts';
import {
  ColorRow,
  NumberSetting,
  Row,
  Section,
  ToggleRow,
} from '../fields/ChartSettingsFields.tsx';
import { ControlInput } from '../../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';

export function QuoteLineSettings({
  side,
  prefs,
  theme,
}: {
  side: 'bid' | 'ask';
  prefs: ChartPreferences;
  theme: ChartColors;
}) {
  const set = useUpdateChartPreferences();
  const bid = side === 'bid';
  const name = bid ? 'Bid' : 'Ask';
  const lineColor = bid ? 'colorBidLine' : 'colorAskLine';
  const labelBackground = bid ? 'colorBidLabelBg' : 'colorAskLabelBg';
  const labelText = bid ? 'colorBidLabelText' : 'colorAskLabelText';
  const style = bid ? 'bidLineStyle' : 'askLineStyle';
  const width = bid ? 'bidLineWidth' : 'askLineWidth';
  const visible = bid ? 'bidLabelVisible' : 'askLabelVisible';
  const title = bid ? 'bidLabelTitle' : 'askLabelTitle';

  return (
    <Section
      title={`${name} line`}
      guide="quote"
    >
      <ToggleRow
        label={`${name} line`}
        checked={bid ? prefs.showBidLine : prefs.showAskLine}
        onChange={(value) => set({ [bid ? 'showBidLine' : 'showAskLine']: value })}
      />
      <ColorRow
        label={`${name} line color`}
        pref={lineColor}
        value={prefs[lineColor]}
        fallback={bid ? theme.bidLine : theme.askLine}
      />
      <NumberSetting
        label={`${name} line width`}
        value={prefs[width]}
        min={1}
        max={4}
        onChange={(value) => set({ [width]: value })}
      />
      <Row label={`${name} line style`}>
        <ReplayDropdown
          showChevron
          label={`${name} line style`}
          value={prefs[style]}
          options={['solid', 'dashed', 'dotted'].map((value) => ({
            value,
            label: value[0]!.toUpperCase() + value.slice(1),
          }))}
          onChange={(value) => set({ [style]: value })}
          className="w-28"
          restoreFocus
        />
      </Row>
      <ToggleRow
        label={`${name} price label`}
        checked={prefs[visible]}
        onChange={(value) => set({ [visible]: value })}
      />
      <Row label={`${name} label title`}>
        <ControlInput
          aria-label={`${name} label title`}
          value={prefs[title]}
          maxLength={40}
          className="chart-settings-dialog__text-input"
          onChange={(event) => set({ [title]: event.target.value })}
        />
      </Row>
      <ColorRow
        label={`${name} label background`}
        pref={labelBackground}
        value={prefs[labelBackground]}
        fallback={bid ? theme.bidLabelBg : theme.askLabelBg}
      />
      <ColorRow
        label={`${name} label text`}
        pref={labelText}
        value={prefs[labelText]}
        fallback="#ffffff"
      />
    </Section>
  );
}
