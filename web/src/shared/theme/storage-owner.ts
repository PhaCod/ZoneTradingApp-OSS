/** A cache namespace only. Server authorization always uses the authenticated session. */
export function cachedPreferenceOwner(): string | undefined {
  try {
    const session = JSON.parse(localStorage.getItem('zonetrading.session') ?? 'null');

    return typeof session?.user?.id === 'string' ? session.user.id : undefined;
  } catch {
    return undefined;
  }
}
