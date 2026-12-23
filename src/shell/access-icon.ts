import { base64 } from '@scure/base';
import {capabilityText} from '../runtime/capability-registry.ts';

export function accessIconPath(domain: string): string {
  return capabilityText(domain)?.icon ?? 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z M9 9a3 3 0 1 1 4.5 2.6C12 12.4 12 13 12 14 M12 17h.01';
}

export function accessIconUri(domain: string, stroke: string): string {
  return outlineIconUri(accessIconPath(domain), stroke);
}

export function outlineIconUri(path: string, stroke: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24">
    <path d="${path}" fill="none" stroke="${stroke}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;
  return 'data:image/svg+xml;base64,' + base64.encode(new TextEncoder().encode(svg));
}
