export type EditorFocus = Readonly<{hold: () => void; resume: () => void; forget: () => void}>;

/**
 * Runs in every guest. A review sheet takes focus from the napplet it covers. The
 * marked text field gets focus and its selection back when the sheet closes, unless
 * the user has typed, tapped or moved focus since. Leaving the card forgets the field.
 */
export function installEditorFocus(allowed: () => boolean): EditorFocus {
  const marker = 'data-hypergolic-restored-editor';
  const inputs = ['text', 'search', 'email', 'url', 'tel', 'password', 'number'];
  let caret: Range | undefined;
  const held = () => document.querySelector<HTMLElement>(`[${marker}]`);
  const editable = (field: Element | null): field is HTMLElement => {
    if (field instanceof HTMLInputElement) return inputs.includes(field.type) && !field.readOnly && !field.disabled;
    if (field instanceof HTMLTextAreaElement) return !field.readOnly && !field.disabled;
    return field instanceof HTMLElement && field.isContentEditable;
  };
  const forget = () => {
    caret = undefined;
    for (const field of document.querySelectorAll(`[${marker}]`)) field.removeAttribute(marker);
  };
  const hold = () => {
    const field = document.activeElement;
    if (!editable(field)) return;
    forget();
    field.setAttribute(marker, '');
    const selection = getSelection();
    if (field.isContentEditable && selection?.rangeCount && field.contains(selection.anchorNode)) caret = selection.getRangeAt(0).cloneRange();
  };
  const resume = () => {
    const field = held(), current = document.activeElement;
    if (!allowed() || !editable(field) || (current === field && document.hasFocus())) return;
    if (current && current !== field && current !== document.body && current !== document.documentElement) return;
    const text = field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement ? field : null;
    const start = text?.selectionStart ?? null, end = text?.selectionEnd ?? null, direction = text?.selectionDirection ?? 'none';
    field.focus({preventScroll: true});
    if (text && start !== null && end !== null) text.setSelectionRange(start, end, direction);
    if (caret?.startContainer.isConnected && field.contains(caret.startContainer)) {
      const selection = getSelection();
      selection?.removeAllRanges();
      selection?.addRange(caret);
    }
  };
  window.addEventListener('focus', event => { if (event.target === window) resume(); });
  window.addEventListener('focusin', event => {
    if (event.target instanceof HTMLElement && event.target !== held() &&
        event.target !== document.body && event.target !== document.documentElement) forget();
  }, true);
  for (const type of ['compositionstart', 'compositionend']) window.addEventListener(type, forget, true);
  for (const type of ['input', 'pointerdown', 'keydown']) window.addEventListener(type, event => { if (event.isTrusted) forget(); }, true);
  return {hold, resume, forget};
}

/**
 * Runs in every guest. Browsers send no mouse events for a finger drag, so an area
 * tool written for a mouse does nothing on a phone. When one finger drags over an
 * element whose cursor is `crosshair`, and the page does not cancel the first touch
 * event itself, the page receives the matching mouse drag. A second finger, a
 * cancelled touch or lost input ends the drag where it started.
 */
export function installTouchDrag(allowed: () => boolean): () => void {
  type Drag = {id: number; target: Element; x: number; y: number; clientX: number; clientY: number; down: boolean};
  const Mouse = MouseEvent;
  const {dispatchEvent} = EventTarget.prototype;
  const {preventDefault} = Event.prototype;
  let drag: Drag | undefined;
  const emit = (target: Element, type: string, clientX: number, clientY: number) => {
    dispatchEvent.call(target.isConnected ? target : window, new Mouse(type, {bubbles: true, cancelable: true, composed: true,
      view: window, detail: 1, button: 0, buttons: type === 'mouseup' ? 0 : 1, clientX, clientY}));
  };
  const cancel = () => {
    const active = drag;
    drag = undefined;
    if (!active?.down) return;
    if (!active.target.isConnected) { emit(active.target, 'mouseup', active.clientX, active.clientY); return; }
    // The element may have moved. End at the same point on it, so the area is empty.
    const box = active.target.getBoundingClientRect();
    emit(active.target, 'mouseup', box.left + active.x, box.top + active.y);
  };
  const start = (event: TouchEvent) => {
    if (!event.isTrusted) return;
    if (drag) { cancel(); return; }
    const touch = event.touches.item(0), target = event.target;
    if (!allowed() || event.defaultPrevented || event.touches.length !== 1 || !touch || !(target instanceof Element) ||
        getComputedStyle(target).cursor !== 'crosshair') return;
    const box = target.getBoundingClientRect();
    drag = {id: touch.identifier, target, x: touch.clientX - box.left, y: touch.clientY - box.top,
      clientX: touch.clientX, clientY: touch.clientY, down: false};
  };
  const follow = (event: TouchEvent) => {
    const active = drag;
    if (!active || !event.isTrusted || !allowed()) return;
    const move = event.type === 'touchmove', touch = event.changedTouches.item(0);
    // The page handles this gesture itself, or the browser is already scrolling.
    if (!active.down && (!move || event.defaultPrevented || !event.cancelable)) { drag = undefined; return; }
    preventDefault.call(event);
    if (event.type === 'touchcancel' || event.touches.length !== (move ? 1 : 0) || touch?.identifier !== active.id) { cancel(); return; }
    if (!active.down) {
      active.down = true;
      emit(active.target, 'mousedown', active.clientX, active.clientY);
    }
    if (!move) drag = undefined;
    emit(active.target, move ? 'mousemove' : 'mouseup', touch.clientX, touch.clientY);
  };
  const bubble = {passive: false};
  window.addEventListener('touchstart', start, bubble);
  for (const type of ['touchmove', 'touchend', 'touchcancel'] as const) window.addEventListener(type, follow, bubble);
  window.addEventListener('mousedown', event => { if (event.isTrusted) cancel(); }, true);
  window.addEventListener('blur', event => { if (event.isTrusted && event.target === window) cancel(); }, true);
  return cancel;
}
