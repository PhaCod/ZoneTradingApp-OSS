import type { IctValue } from './settings.ts';

/** Native Pine values before the optional per-line appearance overrides. */
export function ictLineDefaults(key: string, inputs: Record<string, IctValue>) {
  let color = `${key}Color`;
  let prefix = 'htf';
  let sizeKey = 'htfTextSizeOpt';
  if (/^(bsl|ssl)$/.test(key)) {
    prefix = 'swing';
    sizeKey = `${key}TextSizeOpt`;
  } else if (/^eq/.test(key)) {
    prefix = 'eq';
    sizeKey = 'eqTextSizeOpt';
  } else if (/^(asia|lon|ny)/.test(key)) {
    color = `${key.replace(/High|Low/, '')}Color`;
    prefix = 'sess';
    sizeKey = 'sessTextSizeOpt';
  } else if (key === 'midnight') {
    color = 'midnightOpenColor';
    prefix = 'midnightOpen';
    sizeKey = 'midnightOpenTextSizeOpt';
  } else if (/^nwog/.test(key)) {
    prefix = 'nwog';
    sizeKey = 'nwogTextSizeOpt';
  } else if (/^smt/.test(key)) {
    color = 'smtColor';
    prefix = 'smt';
    sizeKey = 'smtTextSizeOpt';
  } else if (/^(i?fvg)/.test(key)) {
    color = `${key.endsWith('Bull') ? 'bull' : 'bear'}${key.startsWith('ifvg') ? 'Ifvg' : 'Fvg'}Color`;
    prefix = 'imb';
    sizeKey = 'imbTextSizeOpt';
  } else if (/^ema/.test(key)) {
    color = `colEMA${key.slice(3)}`;
    prefix = 'ema';
  }
  const rawStyle = String(
    inputs[`${prefix}${prefix === 'midnightOpen' ? 'StyleOpt' : 'LineStyleOpt'}`] ?? '',
  );
  const pattern =
    rawStyle === '╌' || rawStyle === 'dashed'
      ? 'dashed'
      : rawStyle === '┈' || rawStyle === 'dotted'
        ? 'dotted'
        : 'solid';
  const textKey =
    key === 'midnight'
      ? 'midnightOpenText'
      : /^smt/.test(key)
        ? 'smtText'
        : /^(i?fvg)/.test(key)
          ? key.startsWith('ifvg')
            ? 'ifvgText'
            : 'fvgText'
          : key + 'Text';

  return {
    color: String(inputs[color] ?? '#000000'),
    width: Number(
      inputs[`${prefix}${prefix === 'midnightOpen' ? 'Width' : 'LineWidth'}`] ?? 1,
    ),
    pattern,
    size: String(inputs[sizeKey] ?? 'tiny'),
    text: String(inputs[textKey] ?? ''),
    textColor: String(
      inputs[key + 'TextColor'] ?? inputs[prefix + 'TextColor'] ?? '#ffffff',
    ),
  };
}
