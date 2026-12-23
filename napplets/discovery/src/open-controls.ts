import type {CatalogEntry} from './catalog.ts';
import {button, glyph, node} from './dom.ts';

export function createOpenControls(
  state: () => {openPending: string | undefined; blocked: boolean},
  requestOpen: (entry: CatalogEntry, control: HTMLButtonElement, feedback: HTMLElement) => Promise<void>,
) {
  function openButton(entry: CatalogEntry, placement: 'row' | 'detail', feedback: HTMLElement): HTMLButtonElement {
    const control = button('', `${placement === 'detail' ? 'primary' : 'secondary'} ${placement}-open open-action`, event =>
      void requestOpen(entry, event.currentTarget as HTMLButtonElement, feedback));
    control.dataset.openVersion = entry.publication.signed.event.id;
    control.dataset.openTitle = entry.publication.title;
    control.dataset.openLabel = placement === 'row' ? 'Open ' + entry.publication.title : 'Open Napplet';
    const spinner = node('span', 'open-spinner');
    spinner.setAttribute('aria-hidden', 'true');
    control.append(spinner, node('span', 'open-label'));
    if (placement === 'detail') {
      control.append(glyph('chevron'));
      control.addEventListener('pointerdown', positionOpenLabel, {passive: true});
      control.addEventListener('pointermove', positionOpenLabel, {passive: true});
      const release = () => { delete control.dataset.pressing; };
      for (const type of ['pointerup', 'pointercancel', 'pointerleave', 'lostpointercapture', 'blur']) {
        control.addEventListener(type, release);
      }
    }
    updateOpenControl(control);
    return control;
  }

  function positionOpenLabel(event: PointerEvent): void {
    if (!event.isPrimary || !event.buttons) return;
    const control = event.currentTarget as HTMLButtonElement;
    if (event.type === 'pointerdown') control.dataset.pressing = '';
    if (!control.hasAttribute('data-pressing')) return;
    const bounds = control.getBoundingClientRect();
    const fraction = Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width));
    control.style.setProperty('--label-shift', (6 * fraction - 3).toFixed(2) + 'px');
  }

  function updateOpenControl(control: HTMLButtonElement): void {
    const {openPending, blocked} = state();
    const pending = openPending === control.dataset.openVersion;
    control.toggleAttribute('data-opening', pending);
    if (pending) control.setAttribute('aria-busy', 'true');
    else control.removeAttribute('aria-busy');
    if (openPending || blocked) control.setAttribute('aria-disabled', 'true');
    else control.removeAttribute('aria-disabled');
    control.setAttribute('aria-label', pending ? `Opening ${control.dataset.openTitle}…` : control.dataset.openLabel!);
    const label = control.classList.contains('detail-open') ? 'Open napplet' : 'Open';
    control.querySelector('.open-label')!.textContent = pending ? 'Opening…' : label;
  }

  function updateOpenControls(): void {
    document.querySelectorAll<HTMLButtonElement>('[data-open-version]').forEach(updateOpenControl);
  }

  return {openButton, updateOpenControls};
}
