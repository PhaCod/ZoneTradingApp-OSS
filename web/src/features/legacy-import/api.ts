import { isJsonObject } from '../../shared/types/json.ts';
import { accountRequest } from '../auth/api.ts';
import { decodeAnalysisMeta, decodeLegacyTemplate } from './decode.ts';
import { importLegacyAnalysis } from './analysis.ts';
import type { LegacyAnalysisMeta, LegacyLibrary } from './types.ts';

export async function getLegacyLibrary(signal: AbortSignal): Promise<LegacyLibrary> {
  const value = await accountRequest<unknown>('/migration/legacy-library', { signal });
  if (
    !isJsonObject(value) ||
    !Array.isArray(value.templates) ||
    !Array.isArray(value.analyses)
  ) {
    throw new Error('Invalid legacy library response');
  }

  return {
    templates: value.templates.map(decodeLegacyTemplate).filter((item) => item !== null),
    analyses: value.analyses.map(decodeAnalysisMeta).filter((item) => item !== null),
  };
}

export async function getLegacyAnalysis(item: LegacyAnalysisMeta, signal: AbortSignal) {
  const value = await accountRequest<unknown>(
    `/sync/drawing-analyses/${encodeURIComponent(item.symbol)}/${encodeURIComponent(item.id)}`,
    { signal },
  );
  const analysis = importLegacyAnalysis(value);
  if (!analysis) {
    throw new Error('Invalid or unsupported saved analysis');
  }

  return analysis;
}
