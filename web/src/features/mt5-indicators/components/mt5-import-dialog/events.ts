export const MT5_IMPORT_EVENT = 'zonetrading:mt5-import';

/** Opens the MT5 import dialog of one pane. */
export function openMt5Import(paneId: string) {
  window.dispatchEvent(new CustomEvent(MT5_IMPORT_EVENT, { detail: { paneId } }));
}
