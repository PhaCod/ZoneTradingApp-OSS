import type { DrawingTool, ElliottPattern } from '../../../pages/trading/constants.ts';

export const ELLIOTT_PATTERNS = {
  impulse: {
    label: 'Elliott Impulse Wave (1·2·3·4·5)',
    labels: ['0', '1', '2', '3', '4', '5'],
  },
  correction: { label: 'Elliott Correction Wave (A·B·C)', labels: ['0', 'A', 'B', 'C'] },
  triangle: {
    label: 'Elliott Triangle Wave (A·B·C·D·E)',
    labels: ['0', 'A', 'B', 'C', 'D', 'E'],
  },
  'double-combo': {
    label: 'Elliott Double Combo Wave (W·X·Y)',
    labels: ['0', 'W', 'X', 'Y'],
  },
  'triple-combo': {
    label: 'Elliott Triple Combo Wave (W·X·Y·X·Z)',
    labels: ['0', 'W', 'X', 'Y', 'X', 'Z'],
  },
} as const;
export function elliottPatternForTool(tool: DrawingTool): ElliottPattern | undefined {
  const key = tool.startsWith('elliott-') ? (tool.slice(8) as ElliottPattern) : undefined;

  return key && key in ELLIOTT_PATTERNS ? key : undefined;
}
