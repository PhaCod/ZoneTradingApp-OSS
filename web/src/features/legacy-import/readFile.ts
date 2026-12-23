import { isJsonObject } from '../../shared/types/json.ts';
import type { Timeframe } from '../../shared/types/market.ts';
import type { MessageKey } from '../../shared/i18n/types.ts';
import { importLegacyTemplate } from './template.ts';
import { importLegacyAnalysis } from './analysis.ts';

export async function readLegacyFile(
  file: File,
  context: { symbol: string; timeframe: Timeframe },
  translate: (key: MessageKey) => string,
) {
  if (file.size > 5 * 1024 * 1024) {
    throw new Error(translate('legacyFileTooLarge'));
  }
  let contents: string;
  try {
    contents = await file.text();
  } catch {
    throw new Error(translate('legacyFileReadFailed'));
  }
  let value: unknown;
  try {
    value = JSON.parse(contents);
  } catch {
    throw new Error(translate('legacyFileInvalid'));
  }
  const candidate =
    isJsonObject(value) &&
    value.format === 'opencharts-chart-template' &&
    value.version === 1
      ? value.template
      : value;
  const converted =
    importLegacyTemplate(candidate, context) ?? importLegacyAnalysis(candidate);
  if (!converted) {
    throw new Error(translate('legacyFileInvalid'));
  }

  return converted;
}
