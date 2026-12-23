import { builtinToolsVi } from './builtin.vi.ts';
import { toolDialogVi } from './dialog.vi.ts';
import { fibToolsVi } from './fib.vi.ts';
import { gannPitchforkToolsVi } from './gann-pitchfork.vi.ts';
import { linesRangesToolsVi } from './lines-ranges.vi.ts';
import { shapesAnnotationsToolsVi } from './shapes-annotations.vi.ts';
import { volumeToolsVi } from './volume.vi.ts';

/**
 * Vietnamese labels for geometry-tool settings. Each tool lane owns one file so
 * concurrent work never edits the shared terminal dictionary.
 */
export const drawingToolsVi: Readonly<Record<string, string>> = {
  ...builtinToolsVi,
  ...toolDialogVi,
  ...volumeToolsVi,
  ...fibToolsVi,
  ...gannPitchforkToolsVi,
  ...linesRangesToolsVi,
  ...shapesAnnotationsToolsVi,
};
