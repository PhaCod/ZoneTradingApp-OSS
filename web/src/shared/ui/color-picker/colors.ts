/* ========================================
   Default color palette
   10 columns × 8 rows
   ======================================== */

export const DEFAULT_COLOR_PALETTE = [
  // Grayscale
  '#ffffff',
  '#ebebeb',
  '#c2c2c2',
  '#a3a3a3',
  '#858585',
  '#666666',
  '#474747',
  '#292929',
  '#141414',
  '#000000',

  // Very light
  '#ffebee',
  '#fce4ec',
  '#f3e5f5',
  '#ede7f6',
  '#e3f2fd',
  '#e0f7fa',
  '#e0f2f1',
  '#e8f5e9',
  '#fffde7',
  '#fff3e0',

  // Light
  '#ffcdd2',
  '#f8bbd0',
  '#e1bee7',
  '#d1c4e9',
  '#bbdefb',
  '#b2ebf2',
  '#b2dfdb',
  '#c8e6c9',
  '#fff9c4',
  '#ffe0b2',

  // Soft
  '#ef9a9a',
  '#f48fb1',
  '#ce93d8',
  '#b39ddb',
  '#90caf9',
  '#80deea',
  '#80cbc4',
  '#a5d6a7',
  '#fff59d',
  '#ffcc80',

  // Medium
  '#ef5350',
  '#ec407a',
  '#ab47bc',
  '#7e57c2',
  '#42a5f5',
  '#26c6da',
  '#26a69a',
  '#66bb6a',
  '#ffee58',
  '#ffa726',

  // Primary trading colors
  '#f23645',
  '#e91e63',
  '#9c27b0',
  '#673ab7',
  '#2962ff',
  '#00bcd4',
  '#089981',
  '#4caf50',
  '#fdd835',
  '#ff9800',

  // Dark
  '#c62828',
  '#ad1457',
  '#6a1b9a',
  '#4527a0',
  '#1565c0',
  '#00838f',
  '#00695c',
  '#2e7d32',
  '#f9a825',
  '#ef6c00',

  // Very dark
  '#880e0e',
  '#880e4f',
  '#4a148c',
  '#311b92',
  '#0d47a1',
  '#006064',
  '#004d40',
  '#1b5e20',
  '#827717',
  '#e65100',
] as const;

/* ========================================
   Storage configuration
   ======================================== */

const RECENT_COLORS_KEY = 'zt-recent-colors';

const MAX_STORED_COLORS = 30;

/* ========================================
   Normalize HEX
   ======================================== */

export function normalizeHex(color: string): string | null {
  const value = color.trim().toLowerCase();

  // #RGB -> #RRGGBB
  if (/^#[0-9a-f]{3}$/.test(value)) {
    return `#${value
      .slice(1)
      .split('')
      .map((character) => character.repeat(2))
      .join('')}`;
  }

  if (/^#[0-9a-f]{6}$/.test(value)) {
    return value;
  }

  return null;
}

/* ========================================
   Get contrast color
   ======================================== */

export function getContrastColor(color: string): '#000000' | '#ffffff' {
  const hex = normalizeHex(color);

  if (!hex) {
    return '#ffffff';
  }

  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);

  const channels = [r, g, b].map((channel) => {
    const normalized = channel / 255;

    return normalized <= 0.04045
      ? normalized / 12.92
      : Math.pow((normalized + 0.055) / 1.055, 2.4);
  });

  const luminance = 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;

  return luminance > 0.179 ? '#000000' : '#ffffff';
}

/* ========================================
   Read recent colors
   ======================================== */

export function getRecentColors(limit = 10): string[] {
  if (typeof window === 'undefined') {
    return [];
  }

  try {
    const raw = window.localStorage.getItem(RECENT_COLORS_KEY);

    if (!raw) {
      return [];
    }

    const parsed: unknown = JSON.parse(raw);

    if (!Array.isArray(parsed)) {
      return [];
    }

    const colors = parsed
      .filter((color): color is string => typeof color === 'string')
      .map(normalizeHex)
      .filter((color): color is string => color !== null);

    return [...new Set(colors)].slice(0, Math.max(0, Math.min(limit, MAX_STORED_COLORS)));
  } catch {
    return [];
  }
}

/* ========================================
   Save recent colors
   ======================================== */

export function saveRecentColors(colors: readonly string[]): void {
  if (typeof window === 'undefined') {
    return;
  }

  try {
    const normalizedColors = colors
      .map(normalizeHex)
      .filter((color): color is string => color !== null);

    const uniqueColors = [...new Set(normalizedColors)].slice(0, MAX_STORED_COLORS);

    window.localStorage.setItem(RECENT_COLORS_KEY, JSON.stringify(uniqueColors));
  } catch {
    // Storage có thể bị chặn bởi browser.
    // Không làm gián đoạn chức năng chọn màu.
  }
}

/* ========================================
   Clear recent colors
   ======================================== */

export function clearRecentColors(): void {
  if (typeof window === 'undefined') {
    return;
  }

  try {
    window.localStorage.removeItem(RECENT_COLORS_KEY);
  } catch {
    // Ignore unavailable storage.
  }
}
