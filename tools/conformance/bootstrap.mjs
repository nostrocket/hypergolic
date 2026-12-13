export const bootstrapFixture = 'published-bootstrap.spec.ts';
export const bootstrapBrowserCases = [
  ['published-namespace', 'security-considerations', 'limits published runtime injection to granted NAP APIs and retains the private port',
    ['no grants', 'Outbox only', 'multiple grants'].map(grants =>
      `published NIP-5D bootstrap exposes only approved APIs with ${grants}`)],
];
