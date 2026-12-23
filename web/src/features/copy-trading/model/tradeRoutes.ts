import { symbolCode, symbolProvider } from './dataSource.ts';
import type { MappingRules, TradeRoute } from '../types.ts';

const fold = (value: string) => value.toLocaleUpperCase();

export function resolveTradeSymbol(
  routes: readonly TradeRoute[],
  targetInstanceId: string,
  chartSymbol: string,
): string | null {
  const sourceId = symbolProvider(chartSymbol);
  const route =
    routes.find(
      (item) => item.sourceId === sourceId && item.targetInstanceId === targetInstanceId,
    ) ??
    routes.find(
      (item) => item.sourceId === '*' && item.targetInstanceId === targetInstanceId,
    );
  if (!route) {
    return null;
  }
  const code = symbolCode(chartSymbol);
  const pair = Object.entries(route.rules.pairs).find(
    ([source]) => fold(source) === fold(code),
  );
  if (pair?.[1]) {
    return pair[1];
  }

  const { prefix, suffix } = route.rules;

  return prefix || suffix ? `${prefix}${code}${suffix}` : null;
}

export function routeRules(
  routes: readonly TradeRoute[],
  sourceId: string,
  targetInstanceId: string,
): MappingRules | null {
  return (
    routes.find(
      (item) => item.sourceId === sourceId && item.targetInstanceId === targetInstanceId,
    )?.rules ??
    routes.find(
      (item) => item.sourceId === '*' && item.targetInstanceId === targetInstanceId,
    )?.rules ??
    null
  );
}
