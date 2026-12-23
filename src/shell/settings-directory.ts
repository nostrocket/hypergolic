export const roomTitles = {
  'open-napplet': 'Open a napplet',
  identity: 'Identity',
  'device-privacy': 'Device privacy',
  display: 'Display',
  connections: 'Connections',
  diagnostics: 'Shell diagnostics',
  nearby: 'Nearby',
  access: 'Napplet access',
  'saved-data': 'Saved data',
  defaults: 'Default Napplets',
  developer: 'Developer tools',
  about: 'About Hypergolic',
  relays: 'Relays',
  downloads: 'Download servers',
  uploads: 'File uploads',
} as const;

export type SettingsRoom = keyof typeof roomTitles;

export interface RoomLink {
  room: SettingsRoom;
  detail?: string;
  accent?: boolean;
}

export const connectionLinks: readonly RoomLink[] = [
  {room: 'relays', detail: 'Add addresses for network reads, publishing and lookup'},
  {room: 'downloads', detail: 'Set the servers used to find files'},
  {room: 'uploads', detail: 'Choose where to upload files'},
];

export function parentRoom(room: SettingsRoom): 'connections' | 'index' {
  return connectionLinks.some(link => link.room === room) ? 'connections' : 'index';
}

export function settingsLinks({identities, lock, published, developer, version}: {
  identities: number; lock: boolean | undefined; published: boolean; developer: boolean; version: string;
}): RoomLink[] {
  const rows: RoomLink[] = [];
  if (published) rows.push({room: 'open-napplet', detail: 'Named address or snapshot link'});
  const privacy = lock === undefined ? 'Workspace lock and signing confirmation'
    : lock ? 'Lock on · Signing confirmations' : 'Lock off · Signing confirmations';
  rows.push(
    {room: 'identity', detail: `${identities} saved ${identities === 1 ? 'identity' : 'identities'} · Signing and backup`},
    {room: 'device-privacy', detail: privacy, accent: lock === true},
    {room: 'display', detail: 'Portrait layout'},
    {room: 'connections', detail: 'Relays, downloads and file uploads'},
    {room: 'diagnostics', detail: 'Memory, relay activity and renderer recovery'},
    {room: 'nearby', detail: 'Invite phones and manage neighborhoods'},
    {room: 'access', detail: 'Notifications, public lists and updates'},
    {room: 'saved-data', detail: 'See and remove what napplets saved'},
  );
  if (published) rows.push({room: 'defaults', detail: 'Choose which napplet opens each task'});
  if (developer) rows.push({room: 'developer', detail: 'Test napplets and compatibility'});
  rows.push({room: 'about', detail: `Version ${version}`});
  return rows;
}
