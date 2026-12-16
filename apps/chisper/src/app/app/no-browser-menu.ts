import React from 'react';

// the inputs a text is typed into (not a checkbox, a radio, a range: no menu of the browser on them either)
const TEXT_TYPES = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number']);

// a field of text: its menu of the browser stays (Paste, the spelling)
export const isTextField = (target: EventTarget | null) =>
  target instanceof HTMLTextAreaElement ||
  (target instanceof HTMLInputElement && TEXT_TYPES.has(target.type)) ||
  (target instanceof HTMLElement && target.isContentEditable === true);

const preventMenu = (e: MouseEvent) => {
  if (!isTextField(e.target)) e.preventDefault();
};

// no menu of the browser on a right click anywhere in the synth but in a field of text. Listened on the window as it
// bubbles, after every other listener: a menu of ours (the menu of a knob, of a switch of MIDI Learn: `defaultPrevented`
// tells it no other menu took the click) opens as before
export const useNoBrowserMenu = () =>
  React.useEffect(() => {
    window.addEventListener('contextmenu', preventMenu);
    return () => window.removeEventListener('contextmenu', preventMenu);
  }, []);
