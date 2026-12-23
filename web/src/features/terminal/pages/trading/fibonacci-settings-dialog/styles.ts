export const inputClass =
  'h-6 min-h-0 min-w-0 rounded border border-border bg-background px-2 text-[11px] outline-none focus:border-primary';

export const lineStyles = ['solid', 'dashed', 'dotted', 'dash-dot'];

export const fillStyles = ['solid', 'gradient', 'alternating'];

export const tabs = [
  'Levels',
  'Style',
  'Labels',
  'Coordinates',
  'Visibility',
  'Presets',
] as const;

export type Tab = (typeof tabs)[number];
