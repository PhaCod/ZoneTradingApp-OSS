import { useMemo } from 'react';
import {
  chartTimeZoneOptions,
  chartUtcOffset,
  resolveChartTimeZone,
  utcOffsetLabel,
} from '../chartTimeZone.ts';
import { ReplayDropdown } from '../replay-dropdown/ReplayDropdown.tsx';

export function ChartTimeZoneSelect({
  value = 'UTC',
  onChange,
  exchangeZone,
  compact = false,
  referenceTime,
}: {
  value: string;
  onChange: (zone: string) => void;
  exchangeZone?: string;
  compact?: boolean;
  referenceTime?: number | null;
}) {
  // Refresh displayed offsets across daylight-saving changes, not every tick.
  const now = referenceTime ?? Date.now();
  const hour = Math.floor(now / 3_600_000);
  const options = useMemo(() => {
    const items = chartTimeZoneOptions(now, exchangeZone);
    if (!items.some((item) => item.value === value)) {
      items.push({ value, label: value, group: 'Other' });
    }
    const caption =
      value === 'exchange'
        ? 'Exchange'
        : utcOffsetLabel(chartUtcOffset(resolveChartTimeZone(value, exchangeZone), now));

    return items.map((item) => ({
      ...item,
      caption: compact && item.value === value ? caption : item.label,
    }));
  }, [value, exchangeZone, compact, hour]);

  return (
    <ReplayDropdown
      label="Chart time zone"
      value={value}
      options={options}
      onChange={onChange}
      showChevron={!compact}
      className={
        compact
          ? 'h-full min-h-0 rounded-none! border-0! bg-transparent px-2 text-[10px]! hover:bg-transparent data-[state=open]:bg-transparent'
          : 'w-[240px] max-w-[46vw]'
      }
    />
  );
}
