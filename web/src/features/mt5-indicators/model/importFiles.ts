import type { IndicatorInstance } from '../../indicators/registry/types.ts';
import { mt5IndicatorInputs, uploadMt5Indicator, type Mt5LibraryItem } from './api.ts';
import {
  createMt5Instance,
  isMt5Indicator,
  mt5LibraryId,
  withMt5Values,
  type Mt5Value,
} from './instances.ts';
import { decodeMt5Text, parseSetFile, presetValues } from './setFile.ts';

const stem = (name: string) =>
  name
    .replace(/\.[^.]+$/, '')
    .trim()
    .toLowerCase();

export const isMt5File = (name: string) => /\.(ex5|set)$/i.test(name);

/**
 * Pairs dropped presets with dropped indicators by file name; with one
 * indicator every preset belongs to it. Unpaired presets target the pane.
 */
export function pairDroppedFiles(files: readonly File[]) {
  const indicators = files.filter((file) => /\.ex5$/i.test(file.name));
  const presets = files.filter((file) => /\.set$/i.test(file.name));
  const pairs = indicators.map((indicator) => ({
    indicator,
    preset: null as File | null,
  }));
  const loose: File[] = [];
  for (const preset of presets) {
    const name = stem(preset.name);
    const match =
      pairs.find((pair) => !pair.preset && stem(pair.indicator.name) === name) ??
      pairs.find(
        (pair) =>
          !pair.preset &&
          (name.startsWith(stem(pair.indicator.name)) ||
            stem(pair.indicator.name).startsWith(name)),
      ) ??
      (pairs.length === 1 && !pairs[0]!.preset ? pairs[0] : undefined);
    if (match) {
      match.preset = preset;
    } else {
      loose.push(preset);
    }
  }

  return { pairs, loose };
}

async function readPreset(
  file: File,
  libraryId: string,
): Promise<Record<string, Mt5Value>> {
  const preset = parseSetFile(decodeMt5Text(await file.arrayBuffer()));
  // Known inputs give typed values; before discovery the raw strings are kept.
  const inputs = await mt5IndicatorInputs(libraryId)
    .then((result) => result.inputs)
    .catch(() => null);

  return presetValues(preset, inputs);
}

export type DropResult = {
  instances: IndicatorInstance[];
  added: Mt5LibraryItem[];
  presets: number;
  ignored: string[];
};

/**
 * Uploads the dropped .ex5 files (all in parallel), adds one instance per
 * indicator with its paired preset, and applies loose presets to the pane's
 * matching MT5 instance (by name, else the only one).
 */
export async function importDroppedFiles(
  files: readonly File[],
  current: readonly IndicatorInstance[],
  library: readonly Mt5LibraryItem[],
): Promise<DropResult> {
  const { pairs, loose } = pairDroppedFiles(files);
  const ignored = files.filter((file) => !isMt5File(file.name)).map((file) => file.name);
  const created = await Promise.all(
    pairs.map(async ({ indicator, preset }) => {
      const item = await uploadMt5Indicator(indicator);
      const values = preset ? await readPreset(preset, item.id) : {};

      return { item, instance: createMt5Instance(item, values) };
    }),
  );
  let instances = [...current, ...created.map((entry) => entry.instance)];
  let presets = pairs.filter((pair) => pair.preset).length;
  const names = new Map(library.map((item) => [item.id, item.name]));
  for (const entry of created) {
    names.set(entry.item.id, entry.item.name);
  }
  for (const preset of loose) {
    const mt5 = instances.filter(isMt5Indicator);
    const name = stem(preset.name);
    const target =
      mt5.find((instance) => stem(names.get(mt5LibraryId(instance)) ?? '') === name) ??
      mt5.find((instance) =>
        name.startsWith(stem(names.get(mt5LibraryId(instance)) ?? '-')),
      ) ??
      (mt5.length === 1 ? mt5[0] : undefined);
    if (!target) {
      ignored.push(preset.name);
      continue;
    }
    const values = await readPreset(preset, mt5LibraryId(target));
    instances = instances.map((instance) =>
      instance.id === target.id ? withMt5Values(instance, values) : instance,
    );
    presets += 1;
  }

  return { instances, added: created.map((entry) => entry.item), presets, ignored };
}
