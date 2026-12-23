export const PAPER_DEFAULT_BALANCE = 100_000;
const MIN_BALANCE = 100;
const MAX_BALANCE = 100_000_000;

/** A paper starting balance typed with optional grouping (100,000 / 100 000), or null. */
export function parsePaperBalance(text: string): number | null {
  const normalized = text.trim().replace(/[\s,_]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) {
    return null;
  }
  const value = Number(normalized);

  return value >= MIN_BALANCE && value <= MAX_BALANCE ? value : null;
}
