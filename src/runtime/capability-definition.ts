// Generated from config/capabilities.json by scripts/generate-capabilities.mjs. Do not edit.
export const CAPABILITY_DOMAINS = [
  'identity', 'storage', 'theme', 'relay', 'resource', 'upload', 'link', 'intent', 'inc', 'notify', 'config',
  'outbox', 'keys', 'media', 'common', 'cvm', 'lists', 'fs', 'gamepad', 'neighbor', 'count', 'catalog',
  'system',
] as const;
export const REQUIRED_DOMAINS: Readonly<Record<string, readonly string[]>> = {
  lists: ['relay'],
};
export const REQUIRED_PROFILES: Readonly<Record<string, string>> = {
  cvm: 'cvmProfile',
};
export const PUBLISHED_ONLY_DOMAINS: readonly string[] = ['neighbor'];
export const CAPABILITY_PROFILES = {
  dataAccessProfile: {
    values: ['reviewed-data-v1'],
    allOf: [], anyOf: ['identity', 'lists', 'outbox', 'relay'], fixtures: ['published'],
  },
  commonProfile: {
    values: ['social-v1'],
    allOf: ['common', 'identity'], anyOf: ['outbox', 'relay'], fixtures: ['published'],
  },
  cvmProfile: {
    values: ['free-foreground-v1', 'directory-free-v2'],
    allOf: ['cvm'], anyOf: [], fixtures: ['published'],
  },
  mediaProfile: {
    values: ['finite-live-mp3-v1', 'owners-foreground-v1', 'owners-progressive-audio-v1', 'owners-background-audio-v1'],
    allOf: ['media'], anyOf: [], fixtures: ['published'],
  },
  fsProfile: {
    values: ['documents-tree-v1'],
    allOf: ['fs'], anyOf: [], fixtures: ['published'],
  },
  resourceProfile: {
    values: ['hashtree-read-v1'],
    allOf: ['resource'], anyOf: [], fixtures: ['published', 'resource-lab'],
  },
} as const;
export const FIXTURE_DOMAINS = {
  'napplet-discovery': ['relay', 'resource', 'theme', 'link', 'lists'],
  'nap-support': ['link', 'theme'],
  'keyboard-lab': ['keys'],
  'catalog-lab': ['catalog', 'intent'],
  'system-lab': ['storage', 'system'],
  'close-lab': ['theme'],
  'ux-lab': ['theme'],
  'state-lab': ['identity', 'storage', 'theme'],
  'state-lab-peer': ['identity', 'storage', 'theme'],
  'state-lab-v1': ['identity', 'storage', 'theme'],
  'state-lab-peer-v1': ['identity', 'storage', 'theme'],
  'approval-lab': ['identity', 'relay', 'theme'],
  'approval-lab-v1': ['identity', 'relay', 'theme'],
  'approval-lab-v2': ['identity', 'relay', 'theme'],
  'approval-lab-v3': ['identity', 'relay', 'theme'],
  'upload-lab': ['upload', 'theme'],
  'upload-queue-lab': ['upload', 'theme'],
  'resource-lab': ['resource', 'link', 'theme'],
  'resource-lab-v1': ['resource', 'link', 'theme'],
  'routing-lab': ['intent', 'inc', 'notify', 'config', 'theme'],
  'routing-lab-peer': ['intent', 'inc', 'notify', 'config', 'theme'],
  'routing-lab-v1': ['intent', 'inc', 'notify', 'config', 'theme'],
  'routing-lab-peer-v1': ['intent', 'inc', 'notify', 'config', 'theme'],
  'feed-lab': ['identity', 'outbox', 'relay', 'theme'],
  'feed-lab-v1': ['identity', 'outbox', 'relay', 'theme'],
  'feed-lab-v2': ['identity', 'outbox', 'relay', 'theme'],
} as const;
export const CAPABILITY_LIMITS = {
  configurationBytes: 8192,
  messageBytes: 2097152,
  sessionRequests: 1024,
  openSessions: 64,
  activeRequests: 8,
  activeRequestsPerSession: 4,
  activeRequestsForFocused: 2,
  waitingRequests: 16,
  waitingRequestsPerSession: 8,
  waitingRequestsForFocused: 4,
  requestSeconds: 25,
  userSelectionSeconds: 120,
  neighborResourceSeconds: 310,
} as const;
