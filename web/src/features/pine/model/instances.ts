import type { IndicatorInstance } from '../../indicators/registry/types.ts';
import type { JsonObject, JsonValue } from '../../../shared/types/json.ts';
import type { PineDeclaration, PineInput, PineResult } from '../runtime/types.ts';

export const PINE_DEFINITION_ID = 'pine.script';
export const DEFAULT_PINE_SOURCE = `//@version=6
indicator("My indicator", overlay=true)
period = input.int(20, "Period", minval=1, maxval=10000)
plot(ta.sma(close, period), "SMA", color=#006fee, linewidth=2)
`;

export function isPineIndicator(instance: IndicatorInstance): boolean {
  return instance.definitionId === PINE_DEFINITION_ID && instance.version === 1;
}

export function pineDocument(instance: IndicatorInstance): {
  source: string;
  title: string;
  overlay: boolean;
  inputs: PineInput[];
} {
  const saved = instance.extensions?.pine;
  const document =
    saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};

  return {
    source: typeof document.source === 'string' ? document.source : '',
    title: typeof document.title === 'string' ? document.title : 'Pine Script',
    overlay: document.overlay !== false,
    inputs: Array.isArray(document.inputs)
      ? (document.inputs.filter(
          (value) =>
            value &&
            typeof value === 'object' &&
            !Array.isArray(value) &&
            typeof value.id === 'string' &&
            typeof value.kind === 'string' &&
            typeof value.title === 'string',
        ) as unknown as PineInput[])
      : [],
  };
}

/** Pine adds data under extensions; IDs, versions and parent persistence are unchanged. */
export function savePineSource(
  source: string,
  result: PineResult,
  instance?: IndicatorInstance,
): IndicatorInstance {
  if (instance && !isPineIndicator(instance)) {
    throw new Error('Native indicators must be added as separate Pine copies.');
  }
  if (!result.ok || !result.decl) {
    throw new Error('Compile the Pine script before applying it.');
  }
  const schema = serializableInputs(result.inputs ?? []);
  const previous = instance ? pineDocument(instance).inputs : [];
  const inputs: JsonObject = { ...(instance?.inputs ?? {}) };
  for (const input of schema) {
    const same = previous.filter(
      (entry) =>
        entry.kind === input.kind &&
        entry.title === input.title &&
        entry.group === input.group,
    );
    const old =
      previous.find(
        (entry) =>
          entry.id === input.id &&
          entry.kind === input.kind &&
          entry.title === input.title &&
          entry.group === input.group,
      ) ?? (same.length === 1 ? same[0] : undefined);
    inputs[input.id] =
      old && instance?.inputs[old.id] !== undefined
        ? instance.inputs[old.id]!
        : (input.defval ?? input.sourceName ?? null);
  }

  return {
    id: instance?.id ?? crypto.randomUUID(),
    definitionId: PINE_DEFINITION_ID,
    version: 1,
    enabled: instance?.enabled ?? true,
    inputs,
    style: { ...(instance?.style ?? {}) },
    extensions: {
      ...(instance?.extensions ?? {}),
      pine: {
        source,
        title: result.decl.title || 'Pine Script',
        overlay: result.decl.overlay,
        kind: result.decl.kind,
        inputs: schema as unknown as JsonValue,
      },
    },
  };
}

export function serializableInputs(inputs: readonly PineInput[]): PineInput[] {
  // enumMembers contains interpreter internals; allow only JSON form descriptors.
  return inputs.map(
    (input) =>
      JSON.parse(
        JSON.stringify({
          id: input.id,
          kind: input.kind,
          title: input.title,
          defval: input.defval,
          sourceName: input.sourceName,
          group: input.group,
          tooltip: input.tooltip,
          min: input.min,
          max: input.max,
          step: input.step,
          options: input.options,
        }),
      ) as PineInput,
  );
}

export function pineDeclaration(instance: IndicatorInstance): PineDeclaration {
  const document = pineDocument(instance);

  return { kind: 'indicator', title: document.title, overlay: document.overlay };
}
