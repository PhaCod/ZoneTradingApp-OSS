/** Wingdings codes used by MQL arrows (PLOT_ARROW, OBJPROP_ARROWCODE) as text. */
const WINGDINGS: Readonly<Record<number, string>> = {
  74: '☺',
  76: '☹',
  108: '●',
  110: '■',
  113: '❑',
  115: '◆',
  116: '◆',
  117: '◆',
  119: '◆',
  158: '·',
  159: '•',
  161: '○',
  162: '◎',
  164: '◉',
  167: '▪',
  168: '□',
  171: '★',
  181: '✪',
  221: '⬆',
  222: '⬇',
  223: '⬅',
  224: '➡',
  225: '⬆',
  226: '⬇',
  231: '⬅',
  232: '➡',
  233: '⬆',
  234: '⬇',
  239: '⬅',
  240: '➡',
  241: '⬆',
  242: '⬇',
  251: '✖',
  252: '✔',
  253: '☒',
  254: '☑',
};

export function wingdings(code: number | null | undefined): string {
  if (code === null || code === undefined) {
    return '●';
  }
  if (code === 128) {
    return '⓪';
  }
  if (code >= 129 && code <= 137) {
    return String.fromCodePoint(0x2460 + code - 129);
  }
  if (code >= 140 && code <= 149) {
    return String.fromCodePoint(0x2776 + code - 140);
  }

  return WINGDINGS[code] ?? '●';
}

/** Glyphs of the fixed arrow objects (OBJ_ARROW_THUMB_UP … OBJ_ARROW_SELL). */
export const ARROW_OBJECTS: Readonly<Record<number, string>> = {
  23: '👍',
  24: '👎',
  25: '⬆',
  26: '⬇',
  27: '⛔',
  28: '✔',
  31: '▲',
  32: '▼',
};
