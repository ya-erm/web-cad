import type { PointerEvent as ReactPointerEvent } from 'react';

/**
 * Follow the pointer from a press on a handle until it is let go. The handle captures the pointer, so the
 * graphics area and the lists under it don't react on the way; the cursor stays the handle's everywhere.
 */
export function drag(e: ReactPointerEvent<HTMLElement>, axis: 'x' | 'y', move: (ev: PointerEvent) => void, done: () => void) {
  const handle = e.currentTarget;
  const cursor = `panel-resizing-${axis}`;
  handle.setPointerCapture(e.pointerId);
  handle.classList.add('dragging');
  document.body.classList.add(cursor);
  const end = () => {
    handle.removeEventListener('pointermove', move);
    handle.removeEventListener('lostpointercapture', end);
    handle.classList.remove('dragging');
    document.body.classList.remove(cursor);
    done();
  };
  handle.addEventListener('pointermove', move);
  // let go, cancelled or taken away: the capture ends in each case
  handle.addEventListener('lostpointercapture', end);
}

export function dragPanelWidth(e: ReactPointerEvent<HTMLDivElement>, side: 'left' | 'right',
  clamp: (width: number, windowWidth: number) => number, set: (width: number) => void, save: (width: number) => void) {
  const panel = e.currentTarget.parentElement;
  if (e.button !== 0 || !panel) return;
  e.preventDefault();
  const start = e.clientX;
  const width = panel.offsetWidth;
  let last = width;
  drag(e, 'x', ev => {
    last = clamp(width + (side === 'left' ? 1 : -1) * (ev.clientX - start), window.innerWidth);
    set(last);
  }, () => { if (last !== width) save(last); });
}
