import type { JsonObject } from '../../../shared/types/json.ts';
import { withPineDefaults } from './defaults.ts';

/** Assemble self-contained Pine; no runtime import from another project or network. */
export function volumeWatchSource(
  structure: string,
  bubbles: string,
  watch: string,
  inputs: JsonObject,
): string {
  const typeStart = structure.indexOf('type Pivot');
  const stateStart = structure.indexOf('var float rangeSum');
  const drawStart = structure.indexOf('                if qualified and');
  const originStart = structure.indexOf('                Pivot origin', drawStart);
  if ([typeStart, stateStart, drawStart, originStart].some((index) => index < 0)) {
    throw new Error('Unexpected structure Pine source layout.');
  }
  const heading = structure
    .slice(0, typeStart)
    .replace('ICT · Market Structure (MSS / MSB)', 'Volume Watch · Multi-timeframe');
  const types = structure.slice(typeStart, stateStart);
  const state =
    structure.slice(stateStart, drawStart) +
    `                if qualified
                    lastKind := reversal ? side * 2 : side
                    lastStamp := time
` +
    structure.slice(originStart);
  const functionBody = state
    .split('\n')
    .map((line) => `    ${line}`)
    .join('\n');
  const combined =
    heading +
    types +
    `\nf_structure() =>
    var int lastKind = 0
    var int lastStamp = na
` +
    functionBody +
    '\n    [lastKind, lastStamp]\n' +
    bubbles +
    '\n' +
    watch;

  return withPineDefaults(combined, {
    ...inputs,
    structureMode: 'swing',
    mssConfirmation: 'displacement',
    showLabels: false,
    showLines: false,
  });
}
