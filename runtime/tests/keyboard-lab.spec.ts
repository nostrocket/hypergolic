import {test, expect} from '@playwright/test';

test('Keyboard Lab routes K from a focused link while preserving browser activation and editing', async ({page}) => {
  await page.addInitScript(() => {
    if (window === window.top) Object.defineProperty(window, 'HypergolicHost', {
      value: {postMessage() {}, addEventListener() {}, removeEventListener() {}},
    });
  });
  await page.goto('/assets/runtime/index.html?sessionId=keyboard-lab-check&fixture=keyboard-lab');
  const lab = page.frameLocator('#napplet');
  const link = lab.getByRole('link', {name:'Show action counts'});
  const actions = lab.locator('#shortcuts'), activations = lab.locator('#activations');
  const setInput = (active:boolean) => page.evaluate(value => (window as any).__hypergolicInputActive(value), active);
  await lab.getByRole('button',{name:'Register K',exact:true}).click();
  await expect(lab.locator('#status')).toHaveText('Registered shortcut · K');
  await setInput(true);
  await link.focus();
  await page.keyboard.press('k');
  await expect(actions).toHaveText('Shortcut actions · 1');
  await expect(activations).toHaveText('Link activations · 0');
  await page.keyboard.press('Enter');
  await expect(activations).toHaveText('Link activations · 1');
  await page.keyboard.press('Space');
  await page.keyboard.press('Tab');
  await expect(lab.getByLabel('Text entry')).toBeFocused();
  await page.keyboard.press('k');
  await expect(lab.getByLabel('Text entry')).toHaveValue('k');
  await expect(actions).toHaveText('Shortcut actions · 1');
  await setInput(false);
  await link.focus();
  await page.keyboard.press('k');
  await expect(actions).toHaveText('Shortcut actions · 1');
  await setInput(true);
  await lab.getByRole('button',{name:'Unregister K'}).click();
  await expect(lab.locator('#status')).toHaveText('Shortcut unregistered.');
  await link.focus();
  await page.keyboard.press('k');
  await expect(actions).toHaveText('Shortcut actions · 1');
  await expect(activations).toHaveText('Link activations · 1');
});
