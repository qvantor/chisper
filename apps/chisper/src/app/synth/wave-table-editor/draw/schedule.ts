import React from 'react';
import type { Observable } from 'rxjs';

// the drawings of the editor wait for the next frame, all of them in one: a canvas told several times between two
// frames (a stroke, the frames a process changed) draws once
const pending = new Set<() => void>();
let frame = 0;

const flush = () => {
  frame = 0;
  const draws = Array.from(pending);
  pending.clear();
  draws.forEach((draw) => draw());
};

export const scheduleDraw = (draw: () => void) => {
  pending.add(draw);
  if (!frame) frame = window.requestAnimationFrame(flush);
};

// a canvas drawn at the next frame each time `source` tells (and as it is subscribed), never once it is gone
export const useDrawOn = (source: Observable<unknown>, draw: () => void) =>
  React.useEffect(() => {
    const subscription = source.subscribe(() => scheduleDraw(draw));
    return () => {
      subscription.unsubscribe();
      pending.delete(draw);
    };
  }, [source, draw]);

// the strip: a frame every PITCH px from PAD, its thumbnail THUMB px square
export const PAD = 3;
export const PITCH = 60;
export const THUMB = 56;
export const thumbX = (index: number) => PAD + index * PITCH;
// the gap before frame `slot` (0..count) nearest to a point of the strip
export const slotAt = (x: number, count: number) =>
  Math.max(0, Math.min(count, Math.round((x - PAD) / PITCH)));
