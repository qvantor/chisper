// follows one pointer (mouse, finger) from pointerdown until it is released or cancelled, or lost (`onEnd(true)`): a
// move without a button (its pointerup went outside the window) or the window losing focus (Cmd+Tab: its pointerup
// goes to another app). Else the control would stay held, follow the mouse and take no press. `onEnd` gets the event
// that ended it where one did (its keys held: a drop that copies with Alt)
export const trackPointer = (
  { pointerId }: { pointerId: number },
  onMove?: (e: PointerEvent) => void,
  onEnd?: (lost: boolean, e?: PointerEvent) => void
) => {
  const stop = (lost: boolean, e?: PointerEvent) => {
    document.removeEventListener('pointermove', move);
    document.removeEventListener('pointerup', end);
    document.removeEventListener('pointercancel', end);
    window.removeEventListener('blur', blur);
    onEnd?.(lost, e);
  };
  const move = (e: PointerEvent) => {
    if (e.pointerId !== pointerId) return;
    if (e.buttons === 0) stop(true);
    else onMove?.(e);
  };
  const end = (e: PointerEvent) => {
    if (e.pointerId === pointerId) stop(false, e);
  };
  const blur = () => stop(true);
  document.addEventListener('pointermove', move);
  document.addEventListener('pointerup', end);
  document.addEventListener('pointercancel', end);
  window.addEventListener('blur', blur);
};

// lets a control follow one pointer at a time: extra fingers and mouse buttons other than `button` (the main one
// unless another is given: the right one, 2) are ignored while it is held. Returns false when the pointer is not
// tracked.
export const singlePointerTracker = () => {
  let active = false;
  return (
    e: { pointerId: number; button: number },
    onMove?: (e: PointerEvent) => void,
    onEnd?: (lost: boolean, e?: PointerEvent) => void,
    button = 0
  ) => {
    if (active || e.button !== button) return false;
    active = true;
    trackPointer(e, onMove, (lost, end) => {
      active = false;
      onEnd?.(lost, end);
    });
    return true;
  };
};
