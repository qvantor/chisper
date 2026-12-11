import React from 'react';
import { singlePointerTracker } from '../common/utils';
import { LONG_PRESS, STILL } from '../amount-dot';

// a press of a control from its pointerdown, followed while it is held (one pointer, the main button), that a long
// press or a right click may take: `track` it with `onMove` while it moves the control and `onEnd` when it is let go
// or lost (`tapped`: a finger let go where it was pressed, the press not taken; then whether it was lost and the event
// that ended it, as `trackPointer` tells them). A finger (`waits`) moves it only once past STILL px; held still
// LONG_PRESS ms the press is taken (`onLongPress`). A press taken moves the control no more. `take` takes the press
// held now (a right click: Ctrl+click, the menu of Android after a long press): false when it was taken already
export const useLongPress = () => {
  const [trackPointer] = React.useState(singlePointerTracker);
  const held = React.useRef<{ taken: boolean } | null>(null);

  const take = React.useCallback(() => {
    const press = held.current;
    if (press?.taken) return false;
    if (press) press.taken = true;
    return true;
  }, []);

  // false when the press isn't followed
  const track = (
    e: React.PointerEvent,
    {
      waits,
      onLongPress,
      onMove,
      onEnd,
    }: {
      waits: boolean;
      onLongPress: () => void;
      onMove: (move: PointerEvent) => void;
      onEnd?: (tapped: boolean, lost: boolean, e?: PointerEvent) => void;
    }
  ) => {
    const { clientX, clientY } = e;
    const press = { taken: false };
    let still = waits;
    let timer: number | undefined;
    const tracked = trackPointer(
      e,
      (move) => {
        if (press.taken) return;
        if (still && Math.hypot(move.clientX - clientX, move.clientY - clientY) > STILL) {
          still = false;
          window.clearTimeout(timer);
        }
        if (!still) onMove(move);
      },
      (lost, end) => {
        window.clearTimeout(timer);
        if (held.current === press) held.current = null;
        onEnd?.(!lost && still && !press.taken, lost, end);
      }
    );
    if (!tracked) return false;
    held.current = press;
    if (waits)
      timer = window.setTimeout(() => {
        if (still && take()) onLongPress();
      }, LONG_PRESS);
    return true;
  };

  return { track, take };
};
