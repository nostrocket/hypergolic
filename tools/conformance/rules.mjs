import {bootstrapBrowserCases, isolationBrowserCases, routingBrowserCases} from './bootstrap.mjs';
import {relayBrowserCases} from './relay.mjs';
import {mediaBrowserCases} from './media.mjs';
import {browserCases} from './neighbor.mjs';
import {componentCases} from './component-cases.mjs';

// Stable IDs identify individual observations. An issue may cover additional requirements.
export const rules = [
  ...componentCases.map(([id, domain, , name, section = '']) => [id, domain === 'NIP-5D' ? domain : 'NAP-' + domain, section, name]),
  ['neighbor-isolation','NAP-NEIGHBOR','addresses','Replay 128 Lean cases for account, napplet, group and direct address isolation, including leaving and rejoining'],
  ['neighbor-encounter','NAP-NEIGHBOR','proximity-extension','Shell-issued proximity invitations bind to the authenticated peer, expire, spend once and require consent to join'],
  ['neighbor-policy','NAP-NEIGHBOR','shell-behavior','Replay 64 Lean cases for room offers, own content and independently chosen update sharing and receipt'],
  ['resource-svg-output', 'NAP-RESOURCE', 'default-resource-policy', 'Return raster image bytes for an SVG illustration in a mixed batch'],
  ['keys-registration', 'NAP-KEYS', 'wire-protocol', 'Acknowledge a keyboard action and report its authorized default binding'],
  ['media-destroy', 'NAP-MEDIA', 'wire-protocol', 'Preserve the target session when requesting playback teardown'],
  ['modern-manifest', 'NIP-5D', 'identity', 'Open a signed single-hash manifest'],
  ['implied-html-wrappers', 'NIP-5D', 'manifest', 'Verify signed HTML with an implied root, head and body'],
  ['artifact-integrity', 'NIP-5D', 'identity', 'Reject changed artifact bytes'],
  ['legacy-manifest', 'NIP-5D', 'manifest', 'Require the x tag on a legacy-shaped named manifest', 104],
  ['launch-icon-format', 'NIP-5D', 'icon', 'Use generic launch artwork for an unsupported GIF icon'],
  ['inc-peer', 'NAP-INC', 'schemas', 'Distinguish two running instances of the same named application'],
  ['relay-continuity', 'NAP-RELAY', 'shell-behavior', 'Keep public feed delivery independent of private messages'],
  ['config-default', 'NAP-CONFIG', 'core-subset', 'Follow a changed default until the user saves a value'],
  ['config-user-choice', 'NAP-CONFIG', 'core-subset', 'Retain an explicitly saved setting across default changes'],
  ['identity-connected', 'NAP-IDENTITY', 'shell-behavior', 'Keep a transient owner failure distinct from sign-out'],
  ['intent-action', 'NAP-INTENT', 'wire-protocol', 'Require an explicit action in a normalized invocation'],
  ['theme-reply', 'NAP-THEME', 'error-handling', 'Return the correlated Theme result on quota refusal'],
  ['cleartext-publication', 'NIP-5D', 'security-considerations', 'Refuse ciphertext submitted through generic Relay and Outbox publication'],
  ...['chromium', 'webkit'].flatMap(engine => [
    ...[...bootstrapBrowserCases, ...isolationBrowserCases].map(([id,section,title,,spec = 'NIP-5D'])=>[engine+'-'+id,spec,section,engine+' '+title]),
    ...routingBrowserCases.map(([id,section,title])=>[engine+'-'+id,'NAP-INC',section,engine+' '+title]),
    ...relayBrowserCases.map(([id,section,title])=>[engine+'-'+id,'NAP-RELAY',section,engine+' '+title]),
    ...mediaBrowserCases.map(([id,section,title])=>[engine+'-'+id,'NAP-MEDIA',section,engine+' '+title]),
    ...browserCases.map(([id,section,title])=>[engine+'-'+id,'NAP-NEIGHBOR',section,engine+' '+title]),
    [engine + '-count-oracle', 'NAP-COUNT', 'operation-rules', engine + ' returns exact, estimated and unavailable counts through the published Count binding'],
    [engine + '-gamepad-trace', 'NAP-GAMEPAD', 'shell-behavior', engine + ' replays the local Lean focus, disconnect and subscription trace'],
    [engine + '-gamepad-native-trace', 'NAP-GAMEPAD', 'shell-behavior', engine + ' replays the Lean trace through the native controller subscription bridge'],
    [engine + '-gamepad-admission', 'NAP-GAMEPAD', 'shell-behavior', engine + ' refuses to run publisher code when the frame retains direct device access'],
    [engine + '-gamepad-focus-pair', 'NAP-GAMEPAD', 'shell-behavior', engine + ' isolates two retained subscribers as focus and controller connections change'],
    [engine + '-gamepad-isolation', 'NAP-GAMEPAD', 'web-projection-guidance', engine + ' isolates native input and preserves focus-aware browser game support'],
    [engine + '-first-domain-call', 'NAP-SHELL', 'shell-behavior', engine + ' answers a granted Theme request before Shell readiness'],
    [engine + '-early-discovery', 'NAP-SHELL', 'schemas', engine + ' reports exposed domains before receiving the Shell environment'],
    [engine + '-environment', 'NAP-SHELL', 'api-surface', engine + ' reports Shell and granted Theme in its scoped environment'],
    [engine + '-sandbox', 'NIP-5D', 'transport', engine + ' uses the scripts-only iframe sandbox'],
    [engine + '-srcdoc', 'NIP-5D', 'identity', engine + ' mounts the fixture with srcdoc'],
    [engine + '-hello', 'NIP-5D', 'transport', engine + ' transfers one port and carries startup NAP traffic off the window'],
  ]),
].map(([id, spec, section, title, issue]) => ({id, spec, section, title, issue}));
