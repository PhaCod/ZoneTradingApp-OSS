import type { IndicatorInstance } from '../../indicators/registry/types.ts';
import type { JsonObject } from '../../../shared/types/json.ts';
import { withPineDefaults } from './defaults.ts';
import { volumeWatchSource } from './study-source.ts';
import { smcPineSource } from './smc-source.ts';

export interface PineSource {
  source: string;
  origin: 'port' | 'reference' | 'native-library';
  inputValues?: JsonObject;
}

const builtin = import.meta.glob<string>('./builtin/*.pine', {
  query: '?raw',
  import: 'default',
});
const originals = import.meta.glob<string>('./original/*.pine', {
  query: '?raw',
  import: 'default',
});
const studies = import.meta.glob<string>('./studies/*.pine', {
  query: '?raw',
  import: 'default',
});

const ictGates: Record<string, string[]> = {
  'ict.swing': ['showSwingLines'],
  'ict.equal': ['showEqhl'],
  'ict.previous-day': ['showPDH_L'],
  'ict.previous-week': ['showPWH_L'],
  'ict.previous-month': ['showPMH_L'],
  'ict.session-liquidity': ['showSessLiqLines'],
  'ict.session-background': ['showAsiaBg', 'showLonBg', 'showNyBg'],
  'ict.midnight': ['showMidnightOpen'],
  'ict.nwog': ['showNWOG'],
  'ict.fvg': ['showFvg'],
  'ict.ifvg': ['showIfvg'],
  'ict.fvg-profile': ['showFvg', 'showIfvg', 'enableFvgVp'],
  'ict.smt': ['showSmt'],
  'ict.ema-1': ['showEMA1'],
  'ict.ema-2': ['showEMA2'],
  'ict.ema-3': ['showEMA3'],
  'ict.ema-4': ['showEMA4'],
  'ict.mtf-bias': ['show_mtf_table'],
};

export function hasPineSource(id: string): boolean {
  return (
    /^builtin\.(sma|ema|vwap|bollinger|rsi|atr|macd|stochastic)$/.test(id) ||
    id in ictGates ||
    [
      'legacy.ICT',
      'legacy.ICT_HTF',
      'legacy.DYNAMIC_PROFILE',
      'zonetrading.trendline-architect',
      'ict.market-structure',
      'zonetrading.volume-watch',
      'legacy.SMC_FUSION',
    ].includes(id)
  );
}

export async function indicatorPineSource(
  instance: IndicatorInstance,
): Promise<PineSource | null> {
  const standard = await builtinPineSource(instance);
  if (standard) {
    return standard;
  }
  if (instance.definitionId === 'legacy.SMC_FUSION') {
    return {
      source: smcPineSource(
        instance.inputs,
        await studies['./studies/smc-presentation.pine']!(),
      ),
      origin: 'native-library',
    };
  }
  if (instance.definitionId === 'ict.market-structure') {
    return {
      source: withPineDefaults(
        await studies['./studies/market-structure.pine']!(),
        instance.inputs,
      ),
      origin: 'port',
    };
  }
  if (instance.definitionId === 'zonetrading.volume-watch') {
    const [structure, bubbles, watch] = await Promise.all([
      studies['./studies/market-structure.pine']!(),
      studies['./studies/bubble-functions.pine']!(),
      studies['./studies/volume-watch.pine']!(),
    ]);

    return {
      source: volumeWatchSource(structure, bubbles, watch, instance.inputs),
      origin: 'port',
    };
  }
  let file = '';
  if (instance.definitionId in ictGates || instance.definitionId === 'legacy.ICT') {
    file = 'ICT';
  } else if (instance.definitionId === 'legacy.ICT_HTF') {
    file = 'htf-candles';
  } else if (instance.definitionId === 'legacy.DYNAMIC_PROFILE') {
    file = 'dynamic-profile';
  } else if (instance.definitionId === 'zonetrading.trendline-architect') {
    file = 'zone-multi-suite';
  }
  if (!file) {
    return null;
  }
  let source = await originals[`./original/${file}.pine`]!();
  if (file === 'zone-multi-suite') {
    const start = source.indexOf('string G_TLD');
    const inputsEnd = source.indexOf(
      '// =============================================================================',
      start,
    );
    const body = source.indexOf('type TLRecord');
    source =
      source.slice(0, source.indexOf('indicator(')) +
      'indicator("Trendline Architect · Quantum Algo", overlay=true, max_lines_count=500, max_labels_count=500)\n' +
      source.slice(start, inputsEnd) +
      '\nfloat atr = ta.atr(14)\n' +
      source.slice(body);
    const aliases: Record<string, string> = {
      pivotLength: 'tlPivotLen',
      geometryTolerance: 'tlGeomTolerance',
      duplicatePrice: 'tlDupPrice',
      duplicateSlope: 'tlDupSlope',
      minimumGrade: 'tlMinGrade',
      showTouches: 'tlShowTouchDots',
    };
    const defaults: JsonObject = {};
    for (const [key, value] of Object.entries(instance.inputs)) {
      const name = aliases[key] ?? `tl${key[0]!.toUpperCase()}${key.slice(1)}`;
      defaults[name] =
        key.endsWith('Style') && typeof value === 'string'
          ? value[0]!.toUpperCase() + value.slice(1)
          : value;
    }
    source = withPineDefaults(source, defaults);
  } else {
    const settings = instance.inputs.settings;
    if (settings && typeof settings === 'object' && !Array.isArray(settings)) {
      const values = settings.inputs ?? settings.values ?? settings;
      if (values && typeof values === 'object' && !Array.isArray(values)) {
        source = withPineDefaults(source, values);
      }
    }
  }
  const gates = ictGates[instance.definitionId];
  if (gates) {
    const selected = new Set(gates);
    for (const key of new Set(Object.values(ictGates).flat())) {
      source = source.replace(
        new RegExp(`(\\b${key}\\s*=\\s*input\\.bool\\()(true|false)`),
        `$1${selected.has(key)}`,
      );
    }
  }

  return { source, origin: 'reference' };
}

export async function builtinPineSource(
  instance: IndicatorInstance,
): Promise<PineSource | null> {
  const name = instance.definitionId.replace('builtin.', '');
  const load = builtin[`./builtin/${name}.pine`];
  if (!instance.definitionId.startsWith('builtin.') || !load) {
    return null;
  }
  let source = await load();
  const defaults: JsonObject = {
    ...instance.inputs,
  };
  for (const [key, value] of Object.entries(defaults)) {
    if (typeof value === 'number') {
      defaults[key] = Math.max(1, Math.min(10000, Math.round(value)));
    }
  }
  if (
    typeof instance.style.color === 'string' &&
    /^#[\da-f]{6}$/i.test(instance.style.color)
  ) {
    defaults.ink = instance.style.color;
    defaults.histInk = instance.style.color;
  }
  if (
    typeof instance.style.signalColor === 'string' &&
    /^#[\da-f]{6}$/i.test(instance.style.signalColor)
  ) {
    defaults.signalInk = instance.style.signalColor;
  }
  if (typeof instance.style.lineWidth === 'number') {
    defaults.width = Math.max(1, Math.min(4, Math.round(instance.style.lineWidth)));
  }
  if (typeof defaults.signal === 'number') {
    defaults.signalLength = defaults.signal;
  }
  source = withPineDefaults(source, defaults);

  return { source, origin: 'port' };
}
