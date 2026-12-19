import React from 'react';
import { isTextInput } from '../../synth/common/modules/keyboard-controller';

// the arrows: a step back or on through the list
const STEPS: Record<string, 1 | -1> = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 };
// those that step from the search too (a line: they move no caret in it), never from another field (the value typed
// into a knob of the card)
const LINE_STEPS = new Set(['ArrowUp', 'ArrowDown']);
// the attribute of the field of the search of a list
export const BROWSER_SEARCH_ATTR = 'data-browser-search';
const isSearch = (target: EventTarget | null) =>
  target instanceof Element && target.hasAttribute(BROWSER_SEARCH_ATTR);

// the keys of what is over the browser are its own: the Report confirm of the card (a popover), a dialog (Save, Edit
// info)
const skipped = ({ target }: KeyboardEvent) =>
  target instanceof Element && target.closest('.ant-popover, [role="dialog"]') !== null;

// a box focused (one of Mine: a row chosen, all of them): Space is its own, it checks it
const onCheckbox = ({ target }: KeyboardEvent) =>
  target instanceof Element && target.closest('[role="checkbox"]') !== null;

// a popover open (the Report confirm of the card): antd closes it on an Escape wherever the focus is (the key on its
// flag) and prevents no default, that Escape is its alone
const popoverOpen = () => document.querySelector('.ant-popover:not(.ant-popover-hidden)') !== null;

interface Keys {
  // Space: Play of the selected preset on or off
  onToggle: () => void;
  // an arrow: the preset after the selected one (1) or before it (-1)
  onStep: (direction: 1 | -1) => void;
  // Escape: the browser closes
  onClose: () => void;
}

// the keys of the presets browser while it is open (`on`), wherever the focus is: Space (never typed into a field nor
// a box focused: it checks it) and the arrows (the up and down ones from the search too), taken before the page (the
// Space of the track, the octave of the keyboard: they skip a key whose default is prevented) and a focused key (Space
// doesn't press it), one step a press, not its auto-repeat (each step opens a sound); Escape closes it once nothing
// else took it (a menu, a wait of MIDI Learn, a popover open). The keys of the notes play on. A dialog over it has its
// keys, so has an input method composing in the search (its arrows choose a candidate, its Escape drops them)
export const useBrowserKeys = (on: boolean, { onToggle, onStep, onClose }: Keys) => {
  const keyDown = React.useEffectEvent((e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing || skipped(e)) return;
    const field = isTextInput(e.target);
    if (e.key === ' ') {
      if (field || onCheckbox(e)) return;
      e.preventDefault();
      if (!e.repeat) onToggle();
      return;
    }
    const direction = STEPS[e.key];
    if (!direction) return;
    if (field && !(LINE_STEPS.has(e.key) && isSearch(e.target))) return;
    e.preventDefault();
    if (!e.repeat) onStep(direction);
  });
  const escape = React.useEffectEvent((e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented || skipped(e) || popoverOpen()) return;
    e.preventDefault();
    onClose();
  });

  React.useEffect(() => {
    if (!on) return;
    const down = (e: KeyboardEvent) => keyDown(e);
    // after the page: what took Escape before (a menu, MIDI Learn) prevents its default
    const close = (e: KeyboardEvent) => escape(e);
    // the release of a Space that played: a focused key isn't pressed by it
    const up = (e: KeyboardEvent) => {
      if (e.key === ' ' && !isTextInput(e.target) && !skipped(e) && !onCheckbox(e)) e.preventDefault();
    };
    window.addEventListener('keydown', down, true);
    window.addEventListener('keydown', close);
    window.addEventListener('keyup', up, true);
    return () => {
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keydown', close);
      window.removeEventListener('keyup', up, true);
    };
  }, [on]);
};
