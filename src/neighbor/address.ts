export function isNeighborhoodAddress(value: unknown): value is string {
  return typeof value === 'string' && /^neighborhood:\/\/[0-9a-f]{64}$/.test(value);
}
