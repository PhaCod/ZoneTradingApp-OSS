export type ChartLayout =
  | '1'
  | '2-columns'
  | '2-rows'
  | '3-columns'
  | '3-rows'
  | '3-left'
  | '3-right'
  | '3-top'
  | '3-bottom'
  | '4';

export const CHART_LAYOUTS: Array<{
  id: ChartLayout;
  count: number;
  label: string;
  areas: string;
  columns: string;
  rows: string;
}> = [
  { id: '1', count: 1, label: 'Single chart', areas: '"a"', columns: '1fr', rows: '1fr' },
  {
    id: '2-columns',
    count: 2,
    label: 'Two charts side by side',
    areas: '"a b"',
    columns: '1fr 1fr',
    rows: '1fr',
  },
  {
    id: '2-rows',
    count: 2,
    label: 'Two charts stacked',
    areas: '"a" "b"',
    columns: '1fr',
    rows: '1fr 1fr',
  },
  {
    id: '3-columns',
    count: 3,
    label: 'Three columns',
    areas: '"a b c"',
    columns: '1fr 1fr 1fr',
    rows: '1fr',
  },
  {
    id: '3-rows',
    count: 3,
    label: 'Three rows',
    areas: '"a" "b" "c"',
    columns: '1fr',
    rows: '1fr 1fr 1fr',
  },
  {
    id: '3-left',
    count: 3,
    label: 'Large chart on the left',
    areas: '"a b" "a c"',
    columns: '1fr 1fr',
    rows: '1fr 1fr',
  },
  {
    id: '3-right',
    count: 3,
    label: 'Large chart on the right',
    areas: '"a b" "c b"',
    columns: '1fr 1fr',
    rows: '1fr 1fr',
  },
  {
    id: '3-top',
    count: 3,
    label: 'Large chart on top',
    areas: '"a a" "b c"',
    columns: '1fr 1fr',
    rows: '1fr 1fr',
  },
  {
    id: '3-bottom',
    count: 3,
    label: 'Large chart on bottom',
    areas: '"a b" "c c"',
    columns: '1fr 1fr',
    rows: '1fr 1fr',
  },
  {
    id: '4',
    count: 4,
    label: 'Four charts',
    areas: '"a b" "c d"',
    columns: '1fr 1fr',
    rows: '1fr 1fr',
  },
];

export function getChartLayoutCount(layout: ChartLayout): number {
  return CHART_LAYOUTS.find((option) => option.id === layout)?.count ?? 1;
}

export function getChartLayout(layout: ChartLayout) {
  return CHART_LAYOUTS.find((option) => option.id === layout) ?? CHART_LAYOUTS[0]!;
}

export function parseChartLayout(value: string | null): ChartLayout {
  if (value === '2') {
    return '2-columns';
  }
  if (value === '4') {
    return '4';
  }

  return CHART_LAYOUTS.some((option) => option.id === value)
    ? (value as ChartLayout)
    : '1';
}
