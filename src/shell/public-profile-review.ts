const labels = new Map([
  ['display_name', 'Display name'], ['name', 'Username'], ['about', 'About'],
  ['picture', 'Avatar URL'], ['banner', 'Banner URL'], ['website', 'Website'],
  ['nip05', 'Nostr address'], ['lud16', 'Lightning address'], ['lud06', 'Lightning URL'],
]);

/** Only summarize an exact round trip of recognized string fields. Other records use the raw review. */
export function publicProfileRows(content: string): {label: string; value: string}[] | null {
  try {
    const metadata: unknown = JSON.parse(content);
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata) || JSON.stringify(metadata) !== content) return null;
    const rows: {label: string; value: string}[] = [];
    for (const [field, value] of Object.entries(metadata)) {
      const label = labels.get(field);
      if (!label || typeof value !== 'string' || !value.trim() || value.length > 512 || /[\u0000-\u001f\u007f]/u.test(value)) return null;
      rows.push({label, value});
    }
    return rows;
  } catch { return null; }
}
