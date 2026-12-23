import type { SummaryDataSource } from '../types.ts';
import { marketSymbolCode } from '../../market-data/source.ts';

/** Provider of a namespaced market symbol; bare IDs belong to the default MT5 feed. */
export function symbolProvider(symbol: string): string {
  return /^([a-z][a-z0-9-]{1,23}):/i.exec(symbol)?.[1] ?? 'mt5';
}

export function symbolCode(symbol: string): string {
  const separator = symbol.indexOf(':');

  return separator >= 0 ? symbol.slice(separator + 1) : marketSymbolCode(symbol);
}

export function providerSymbolId(providerId: string, code: string): string {
  return providerId === 'mt5' ? code : `${providerId}:${code}`;
}

interface SymbolRow {
  id: string;
  name: string;
  source?: string | null;
}

const fold = (value: string) => value.toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * The same instrument on another granted source. An exact code wins; otherwise a
 * unique broker variant (affixes removed) is accepted. Ambiguous matches return
 * null so the user picks from symbol search instead.
 */
export function switchSymbolSource(
  symbol: string,
  providerId: string | readonly string[],
  symbols: readonly SymbolRow[],
): string | null {
  const providerIds = typeof providerId === 'string' ? [providerId] : providerId;
  const code = symbolCode(symbol);
  const rows = symbols.filter((item) => providerIds.includes(item.source ?? 'mt5'));
  const wanted = new Set(
    providerIds.map((id) => providerSymbolId(id, code).toUpperCase()),
  );
  const exact = rows.find((item) => wanted.has(item.id.toUpperCase()));
  if (exact) {
    return exact.id;
  }
  const base = fold(code);
  const variants = rows.filter((item) => {
    const name = fold(item.name);

    return base !== '' && name.includes(base) && name.length - base.length <= 6;
  });

  return variants.length === 1 ? (variants[0]?.id ?? null) : null;
}

export function sortedSources(sources: readonly SummaryDataSource[]) {
  const grouped = new Map<string, SummaryDataSource>();
  for (const source of sources) {
    const server = source.server?.trim();
    const key = server
      ? `server:${server.toLocaleLowerCase()}`
      : `provider:${source.providerId}`;
    const current = grouped.get(key);
    if (!current) {
      grouped.set(key, {
        ...source,
        providerIds: source.providerIds ?? [source.providerId],
      });
      continue;
    }

    const providerIds = [
      ...new Set([
        ...(current.providerIds ?? [current.providerId]),
        ...(source.providerIds ?? [source.providerId]),
      ]),
    ];
    const sourcePreferred =
      Number(source.default) * 2 + Number(source.connected === true) >
      Number(current.default) * 2 + Number(current.connected === true);
    const representative = sourcePreferred ? source : current;
    const connected =
      current.connected === true || source.connected === true
        ? true
        : current.connected === false && source.connected === false
          ? false
          : null;
    grouped.set(key, {
      ...representative,
      providerIds,
      default: current.default || source.default,
      connected,
    });
  }

  return [...grouped.values()].sort((a, b) => Number(b.default) - Number(a.default));
}
