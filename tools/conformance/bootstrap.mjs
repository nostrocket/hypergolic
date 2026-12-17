export const bootstrapFixture = 'published-bootstrap.spec.ts';
export const bootstrapBrowserCases = [
  ['published-namespace', 'security-considerations', 'limits published runtime injection to granted NAP APIs and retains the private port',
    ['no grants', 'Outbox only', 'multiple grants'].map(grants =>
      `published NIP-5D bootstrap exposes only approved APIs with ${grants}`)],
  ['theme-delivery', 'shell-behavior', 'delivers Theme updates only to exposed domains and closes listeners independently',
    ['granted', 'withheld'].map(state => `published Theme delivery with domain ${state}`), 'NAP-THEME'],
];

// Each group shares one Playwright report. A missing title or engine fails closed.
const transports = ['private port', 'path compatibility'];
export const isolationFixture = 'guest-isolation.spec.ts';
export const isolationBrowserCases = [
  ['frame-policy', 'transport', 'blocks frame navigation before and after the first guest load', [
    'permissive first parent frame directive refuses even the isolation probe',
    ...['before', 'after'].map(when => 'embedding policy blocks same-host frame navigation ' + when + ' first load'),
  ]],
  ['rtc-restrictions', 'security-considerations', 'locks WebRTC before publisher scripts and stops on failed restrictions',
    transports.flatMap(lane => [
      lane + ' first publisher script sees opaque srcdoc, leading policy and locked WebRTC descriptors',
      ...['accessor', 'nonconfigurable', 'silent failure'].map(fault =>
        lane + ' stops parsing before handoff or publisher script on ' + fault),
    ])],
  ['port-retirement', 'transport', 'retires malformed handoffs, repeated hellos and child contexts', [
    ...[['napplet.hello',0], ['napplet.hello',2], ['shell.ready',1]].map(([type, count]) =>
      'bootstrap fault retires the frame and closes transfers for ' + type + ' with ' + count + ' ports'),
    'second hello closes both bound and fresh ports',
    'presenting a port twice or mixing it with fresh transfers preserves its original owner',
    'child context retires the bound guest before dispatching the exposing port message',
  ]],
];

export const routingFixture = 'routing.spec.ts';
export const routingBrowserCases = [
  ['inc-limits', 'payloads', 'checks INC payload limits before emission and retains channel close reasons', [
    'INC rejects a 32,808-byte topic payload before it reaches the private port',
    'INC size failures send only channel closure controls and retain the delivered reason',
    'INC binding queue overflow reports the reason and retains its accepted messages',
    'INC private limit notifications require the live INC grant and exact fields',
  ]],
];
