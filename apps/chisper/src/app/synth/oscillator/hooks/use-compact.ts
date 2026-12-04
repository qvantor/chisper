import React from 'react';

// px the oscillator takes at full size: the strips of values under the wave (up to 373 px, Wave 256/256), Oct, Semi
// and Fine over it, its knobs (384 px with the plate of the Warp mode: over that, or a root they hold that wide would
// never turn compact); a narrower one (a phone, two oscillators side by side) has the strips smaller, the plate of
// the Warp mode its glyph alone and its knobs in one row
const COMPACT_WIDTH = 390;

// a ref of the root of the oscillator and whether it is narrower than at full size: kept alone, so a new size
// renders the oscillator only when that flips
export const useCompact = <T extends HTMLElement>() => {
  const ref = React.useRef<T>(null);
  const [compact, setCompact] = React.useState(false);
  React.useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width } = entry.contentRect;
      setCompact(width > 0 && width < COMPACT_WIDTH);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, compact] as const;
};
