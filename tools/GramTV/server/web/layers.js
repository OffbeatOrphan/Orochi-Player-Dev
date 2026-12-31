// What opens on the page closes with Esc and with a click beside it. The one that was opened last goes first.
const open = [];
let isClosing = false;

/** `isInside(target, event)` tells of places elsewhere on the page that belong to it. */
export function opened(element, close, isInside = () => false) {
  closed(element);
  open.push({ element, close, isInside });
}

export function closed(element) {
  const at = open.findIndex((layer) => layer.element === element);
  if (at >= 0) open.splice(at, 1);
}

/** Whether the click that is under way closed something, and so should do nothing else on an empty place. */
export const hasJustClosed = () => isClosing;

document.addEventListener('keydown', (event) => {
  // A dialog of the browser's own closes by itself.
  if (event.key !== 'Escape' || !open.length || document.querySelector('dialog[open]')) return;
  event.preventDefault();
  open.at(-1).close();
});

document.addEventListener(
  'pointerdown',
  (event) => {
    const { target } = event;
    isClosing = false;
    const last = open.at(-1);
    if (!last || last.element.contains(target) || last.isInside(target, event) || target.closest('dialog, #said')) return;
    isClosing = true;
    last.close();
  },
  true,
);
