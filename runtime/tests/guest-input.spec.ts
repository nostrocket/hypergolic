import {expect, test, type Frame, type Page} from '@playwright/test';

type Probe = Window & {drags: string[]; pageTouches: string[]};

/** Any napplet: the routing lab, with neutral controls that no shell code knows about. */
async function openGuest(page: Page): Promise<Frame> {
  await page.addInitScript(() => {
    if (window !== top) return;
    const listeners = new Set<(event: {data: string}) => void>();
    Object.defineProperty(window, 'HypergolicHost', {value: {
      addEventListener: (_type: string, callback: (event: {data: string}) => void) => listeners.add(callback),
      removeEventListener: (_type: string, callback: (event: {data: string}) => void) => listeners.delete(callback),
      postMessage(raw: string) {
        const envelope = JSON.parse(raw);
        if (envelope.type !== 'capability') return;
        const request = JSON.parse(envelope.message);
        const data = JSON.stringify({type: 'capability.result', sessionId: envelope.sessionId, sequence: envelope.sequence,
          response: JSON.stringify({type: 'routing.call.result', id: request.id, response: null})});
        for (const listener of listeners) listener({data});
      },
    }});
  });
  await page.goto('/assets/runtime/index.html?sessionId=guest-input&fixture=routing-lab');
  await expect(page.frameLocator('#napplet').locator('#lab')).toHaveAttribute('data-ready', 'true');
  const frame = page.frames().find(item => item.parentFrame())!;
  await frame.evaluate(() => {
    const probe = window as unknown as Probe;
    probe.drags = [];
    probe.pageTouches = [];
    document.body.innerHTML = `<textarea id="text">hello there</textarea><input id="mail" type="email" value="a@b.example">
      <div id="rich" contenteditable="true">rich words</div><input id="fixed" readonly value="fixed"><button id="other">Other</button>
      <div id="area" style="position:fixed;left:20px;top:300px;width:300px;height:300px;background:#444;cursor:crosshair"></div>`;
    const area = document.getElementById('area')!;
    const note = (event: MouseEvent) => probe.drags.push([event.type, event.clientX, event.clientY, event.buttons].join(' '));
    area.addEventListener('mousedown', note);
    window.addEventListener('mousemove', note);
    window.addEventListener('mouseup', note);
  });
  return frame;
}
const cover = (page: Page, covered: boolean) =>
  page.evaluate(allowed => (window as any).__hypergolicInputActive(allowed), !covered);
const focused = (frame: Frame) => frame.evaluate(() => document.activeElement?.id ?? '');

test('a covered text field gets focus and its caret back in any napplet', async ({page}) => {
  const frame = await openGuest(page);
  const text = frame.locator('#text');
  await text.click();
  await text.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(2, 7, 'backward'));
  for (let sheet = 0; sheet < 2; sheet++) {
    await cover(page, true);
    await expect(text).not.toBeFocused();
    await cover(page, false);
    await expect(text).toBeFocused();
    expect(await text.evaluate((field: HTMLTextAreaElement) => [field.selectionStart, field.selectionEnd])).toEqual([2, 7]);
  }
  await page.keyboard.insertText('y');
  await expect(text).toHaveValue('heyhere');
  await expect(frame.locator('[data-hypergolic-restored-editor]')).toHaveCount(0);
});

test('fields without a readable caret and rich text fields also get focus back', async ({page}) => {
  const frame = await openGuest(page);
  await frame.locator('#mail').click();
  await cover(page, true);
  await cover(page, false);
  await expect(frame.locator('#mail')).toBeFocused();
  const rich = frame.locator('#rich');
  await rich.click();
  await rich.evaluate(node => getSelection()!.setBaseAndExtent(node.firstChild!, 5, node.firstChild!, 10));
  await cover(page, true);
  await expect(rich).not.toBeFocused();
  await cover(page, false);
  await expect(rich).toBeFocused();
  expect(await frame.evaluate(() => getSelection()!.toString())).toBe('words');
});

test('focus stays where the user or the napplet put it', async ({page}) => {
  const frame = await openGuest(page);
  // Nothing was being typed.
  await frame.locator('#fixed').click();
  await cover(page, true);
  await cover(page, false);
  await expect.poll(() => focused(frame)).toBe('');
  // The user moved on before the next sheet.
  await frame.locator('#text').click();
  await cover(page, true);
  await cover(page, false);
  await frame.locator('#other').focus();
  await cover(page, true);
  await cover(page, false);
  await expect(frame.locator('#text')).not.toBeFocused();
  // The field went away under the sheet.
  await frame.locator('#text').click();
  await cover(page, true);
  await frame.locator('#text').evaluate(field => field.remove());
  await cover(page, false);
  await expect.poll(() => focused(frame)).toBe('');
});

test('leaving the card does not bring the keyboard back later', async ({page}) => {
  const frame = await openGuest(page);
  await frame.locator('#text').click();
  await cover(page, true);
  await page.evaluate(() => (window as any).__hypergolicMediaActive(false));
  await page.evaluate(() => (window as any).__hypergolicMediaActive(true));
  await cover(page, false);
  await expect(frame.locator('[data-hypergolic-restored-editor]')).toHaveCount(0);
  await expect(frame.locator('#text')).not.toBeFocused();
});

test.describe('single-finger drag', () => {
  test.use({hasTouch: true});
  test.skip(({browserName}) => browserName !== 'chromium', 'Chromium CDP sends browser-dispatched touch input');
  const from = {x: 100, y: 400, id: 1}, to = {x: 160, y: 470, id: 1};
  async function finger(page: Page) {
    const cdp = await page.context().newCDPSession(page);
    return (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', ...touchPoints: (typeof from)[]) =>
      cdp.send('Input.dispatchTouchEvent', {type, touchPoints});
  }
  const drags = (frame: Frame) => frame.evaluate(() => (window as unknown as Probe).drags.splice(0));

  test('becomes a mouse drag on a crosshair area in any napplet', async ({page}) => {
    const frame = await openGuest(page), touch = await finger(page);
    await touch('touchStart', from);
    await touch('touchMove', to);
    await touch('touchEnd');
    expect(await drags(frame)).toEqual(['mousedown 100 400 1', 'mousemove 160 470 1', 'mouseup 160 470 0']);
  });

  test('ends where it started after a second finger, a cancelled touch or a review sheet', async ({page}) => {
    const frame = await openGuest(page), touch = await finger(page);
    const ended = ['mousedown 100 400 1', 'mousemove 160 470 1', 'mouseup 100 400 0'];
    await touch('touchStart', from); await touch('touchMove', to); await touch('touchCancel');
    expect(await drags(frame)).toEqual(ended);
    await touch('touchStart', from); await touch('touchMove', to);
    await touch('touchStart', to, {x: 200, y: 500, id: 2});
    await touch('touchEnd');
    expect(await drags(frame)).toEqual(ended);
    await touch('touchStart', from); await touch('touchMove', to);
    await cover(page, true);
    await expect.poll(() => drags(frame)).toEqual(ended);
    await touch('touchEnd');
    await cover(page, false);
    expect(await drags(frame)).toEqual([]);
  });

  test('leaves other areas and pages that handle touch alone', async ({page}) => {
    const frame = await openGuest(page), touch = await finger(page), area = frame.locator('#area');
    const drag = async () => { await touch('touchStart', from); await touch('touchMove', to); await touch('touchEnd'); };
    await area.evaluate(node => { (node as HTMLElement).style.cursor = 'grab'; });
    await drag();
    expect(await drags(frame)).toEqual([]);
    await area.evaluate(node => {
      (node as HTMLElement).style.cursor = 'crosshair';
      node.addEventListener('touchmove', event => {
        event.preventDefault();
        (window as unknown as Probe).pageTouches.push('move');
      }, {passive: false});
    });
    await drag();
    expect(await drags(frame)).toEqual([]);
    expect(await frame.evaluate(() => (window as unknown as Probe).pageTouches.length)).toBeGreaterThan(0);
  });
});
