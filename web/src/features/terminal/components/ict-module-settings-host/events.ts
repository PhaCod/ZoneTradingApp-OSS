export const ICT_MODULE_SETTINGS_EVENT = 'zonetrading:ict-module-settings';
export function openIctModuleSettings(
  scope: string,
  definitionId: string,
  instanceId?: string,
) {
  window.dispatchEvent(
    new CustomEvent(ICT_MODULE_SETTINGS_EVENT, {
      detail: { scope, definitionId, instanceId },
    }),
  );
}
