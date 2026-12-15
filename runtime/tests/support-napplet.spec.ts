import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

test('bundled Support napplet reads its packaged profile, filters, expands and has no file/media authority', async ({page}, testInfo) => {
  await page.addInitScript(() => {
    if (window !== window.top) return;
    (window as any).HypergolicHost = {postMessage: () => undefined};
  });
  await page.goto('/assets/runtime/index.html?sessionId=support-test&fixture=nap-support');
  const frame = page.frameLocator('#napplet');
  await expect(frame.locator('#host')).toContainText('Hypergolic');
  await expect(frame.locator('#naps > li')).toHaveCount(36);
  await expect(frame.locator('li[data-domain="count"] .support')).toHaveText('✓Available');
  await expect(frame.locator('li[data-domain="gamepad"] .support')).toHaveText('✓Available');
  await expect(frame.locator('li[data-domain="fs"] .support')).toHaveText('✓Available');
  await expect(frame.locator('li[data-domain="media"] .support')).toHaveText('✓Available');
  await expect(frame.locator('li[data-domain="resource"] .support')).toHaveText('✓Available');
  await expect(frame.locator('li[data-domain="outbox"] .support')).toHaveText('✓Available');
  await expect(frame.locator('.legend')).toContainText('not full conformance');
  await frame.locator('li[data-domain="relay"] summary').click();
  await expect(frame.locator('li[data-domain="relay"] .detail')).toContainText('encrypt NIP-04 and NIP-44 kind 4 messages');
  await expect(frame.locator('li[data-domain="relay"] .detail')).toContainText('Packaged availability');
  for (const [domain, detail] of [['identity', 'received zap receipts need separate approval'],
      ['lists', 'add or remove batches of public napplet recommendations'], ['outbox', 'retry the same signed event']] as const) {
    const row = frame.locator(`li[data-domain="${domain}"]`);
    await row.locator('summary').click();
    await expect(row.locator('.detail')).toContainText(detail);
  }
  await frame.getByLabel('Find a NAP').fill('fs');
  await expect(frame.locator('#naps > li')).toHaveCount(1);
  await frame.locator('summary').click();
  await expect(frame.locator('details')).toHaveAttribute('open', '');
  await expect(frame.locator('.detail')).toContainText('b640cf337c0481f0f9a0216c00843f797a5c6df6');
  await page.screenshot({path: testInfo.outputPath('fs.png')});
  await frame.getByLabel('Find a NAP').fill('');
  await frame.getByRole('button', {name: 'Available', exact: true}).click();
  await expect(frame.locator('li[data-domain="fs"]')).toHaveCount(1);
  await frame.getByRole('button', {name: 'All', exact: true}).click();
  await page.screenshot({path: testInfo.outputPath('catalogue.png')});
  const result = await frame.locator('body').evaluate(async () => {
    const target = window as any;
    await target.napplet.shell.ready();
    return {fs: target.napplet.shell.supports('fs'), media: target.napplet.shell.supports('media'),
      identity: target.napplet.shell.supports('identity'), bridge: typeof target.HypergolicHost,
      hasReportAPI: 'hypergolicSupportReport' in window};
  });
  expect(result).toEqual({fs: false, media: false, identity: false, bridge: 'undefined', hasReportAPI: false});
});

test('the bundled support page follows appearance changes and keeps filters reachable at large text', async ({page}) => {
  await page.addInitScript(() => {
    if (window === window.top) (window as any).HypergolicHost = {postMessage: () => undefined};
  });
  await page.emulateMedia({colorScheme: 'dark'});
  await page.goto('/assets/runtime/index.html?sessionId=support-appearance&fixture=nap-support');
  const frame = page.frameLocator('#napplet');
  const selected = frame.getByRole('button', {name: 'All', exact: true});
  await expect(selected).toHaveCSS('background-color', 'rgb(245, 160, 75)');
  await page.emulateMedia({colorScheme: 'light'});
  await expect(selected).toHaveCSS('background-color', 'rgb(170, 71, 8)');
  await frame.locator('html').evaluate(root => { root.style.fontSize = '150%'; });
  await frame.getByLabel('Find a NAP').fill('relay');
  await expect(frame.locator('#naps > li').first()).toBeVisible();
  await frame.locator('#naps summary').first().click();
  await expect(frame.locator('#naps details[open] .detail').first()).toBeVisible();
  const overflow = await frame.locator('html').evaluate(root => root.scrollWidth > root.clientWidth);
  expect(overflow).toBe(false);
});

for (const fixture of ['napplet-discovery', 'nap-support']) {
  test(`bundled ${fixture} retires when it uses the window after connecting`, async ({page}) => {
    await page.addInitScript(() => {
      if (window === window.top) (window as any).HypergolicHost = {postMessage: () => undefined};
    });
    await page.goto(`/assets/runtime/index.html?sessionId=bundled-port&fixture=${fixture}`);
    const body = page.frameLocator('#napplet').locator('body');
    const services = await body.evaluate(async () => (await (window as any).napplet.shell.ready()).services);
    expect(services).toContain('hypergolic.close-check.v2');
    expect(services).not.toContain('hypergolic.close-check.v1');
    await body.evaluate(() => parent.postMessage({type: 'fixture.finished'}, '*'));
    await expect(page.locator('#napplet')).toHaveCount(0);
  });
}

test('fallback discovery reports scoped availability without claiming global absence', async ({page}) => {
  await page.addInitScript(() => {
    (window as any).napplet = {shell: {ready: () => Promise.resolve({}), supports: (domain: string) => domain === 'theme'}};
  });
  await page.goto('about:blank');
  await page.setContent(readFileSync('../napplets/nap-support/dist/index.html', 'utf8'));
  await expect(page.locator('#host')).toContainText('Availability for this napplet');
  await expect(page.locator('li[data-domain="theme"] .support')).toHaveText('✓Available');
  await expect(page.locator('li[data-domain="shell"] .support')).toHaveText('✓Available');
  await expect(page.locator('li[data-domain="fs"] .support')).toHaveText('✕Not offered');
  await page.locator('li[data-domain="fs"] summary').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('li[data-domain="fs"] details')).toHaveAttribute('open', '');
  await expect(page.locator('li[data-domain="fs"] .detail')).toContainText('may not have granted');
  await page.getByRole('button', {name: 'Not offered', exact: true}).click();
  await expect(page.locator('li[data-domain="theme"]')).toHaveCount(0);
});

test('missing or failed discovery is Unknown and never grouped as unavailable', async ({page}) => {
  await page.setContent(readFileSync('../napplets/nap-support/dist/index.html', 'utf8'));
  await expect(page.locator('#host')).toContainText('No shell environment');
  await expect(page.locator('li[data-domain="fs"] .support')).toHaveText('?Unknown');
  await page.getByRole('button', {name: 'Unavailable', exact: true}).click();
  await expect(page.locator('#naps > li')).toHaveCount(0);
  await page.getByRole('button', {name: 'Unknown', exact: true}).click();
  await expect(page.locator('#naps > li')).toHaveCount(36);
  await page.addInitScript(() => {
    (window as any).napplet = {shell: {ready: () => Promise.reject(new Error('no environment')), supports: () => false}};
  });
  await page.goto('about:blank');
  await page.setContent(readFileSync('../napplets/nap-support/dist/index.html', 'utf8'));
  await expect(page.locator('#host')).toContainText('discovery failed');
  await expect(page.locator('li[data-domain="fs"] .support')).toHaveText('?Unknown');
});

test('a late handshake replaces Unknown rather than leaving a false absence result', async ({page}) => {
  await page.addInitScript(() => {
    (window as any).finishSupportDiscovery = undefined;
    (window as any).napplet = {shell: {ready: () => new Promise(resolve => {(window as any).finishSupportDiscovery = resolve;}), supports: () => false}};
  });
  await page.goto('about:blank');
  await page.setContent(readFileSync('../napplets/nap-support/dist/index.html', 'utf8'));
  await expect(page.locator('li[data-domain="fs"] .support')).toHaveText('?Unknown');
  await expect(page.locator('#host')).toContainText('has not completed', {timeout: 6000});
  await page.evaluate(() => (window as any).finishSupportDiscovery({}));
  await expect(page.locator('li[data-domain="fs"] .support')).toHaveText('✕Not offered');
});
