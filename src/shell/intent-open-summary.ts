/** Describe only a foreground open whose entire payload is a single public key. */
export function singlePublicKeyToOpen(request: {action: string; payload?: unknown; behavior?: {focus?: boolean}}): string | null {
  if (request.action !== 'open' || request.behavior?.focus === false) return null;
  const value = request.payload;
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 1) return null;
  const key = 'pubkey' in value ? value.pubkey : null;
  return typeof key === 'string' && /^[a-f0-9]{64}$/.test(key) ? key : null;
}

export function profileToOpen(request: Parameters<typeof singlePublicKeyToOpen>[0] & {archetype: string; convention: string}): string | null {
  return request.archetype === 'profile' && request.convention === 'napplet:profile/open' ? singlePublicKeyToOpen(request) : null;
}
