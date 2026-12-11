import React from 'react';
import { focusTakesKeys } from '../../common/modules/keyboard-controller';
import { useTrack } from '../modules/track';
import { clamp, snapTick } from '../track-edit';
import { RollEditor } from './use-roll-editor';

// the letter of a key in any layout: its own when it is a Latin one (QWERTY, AZERTY, Dvorak), else the one of its
// place on QWERTY (Cyrillic, Greek…: Cmd+Я is Cmd+Z)
export const letterOf = (e: KeyboardEvent) => {
  if (/^[a-z]$/i.test(e.key)) return e.key.toLowerCase();
  return /^Key[A-Z]$/.test(e.code) ? e.code.slice(3).toLowerCase() : '';
};

// a key taken that does nothing
const NOTHING = () => undefined;

// the letters the roll takes with Cmd/Ctrl, and its keys without (below; F, a note too, is not one: a cover over the
// roll, the wavetable editor, leaves it the view)
const ROLL_COMMANDS = new Set(['z', 'a', 'c', 'x', 'v', 'd', 'l', 'b']);
const ROLL_KEYS = new Set([
  'Delete',
  'Backspace',
  'Escape',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  '?',
  '+',
  '-',
  '_',
]);
export const isRollKey = (e: KeyboardEvent) => {
  if (e.metaKey || e.ctrlKey) return ROLL_COMMANDS.has(letterOf(e));
  if (e.altKey) return false;
  const letter = letterOf(e);
  return ROLL_KEYS.has(e.key) || (e.shiftKey && (letter === 'q' || letter === 'r' || e.code === 'Slash'));
};

// the keys of the roll while it is open, wherever the focus is but on a control that takes them (a text field: its
// name, the tempo; a select, a dialog; a value that took the arrows): Delete, the arrows (a semitone, an octave with
// Shift; a step of the grid, longer or shorter with Shift: the roll takes them, the octave of the computer keyboard
// stays), Cmd/Ctrl with A, C, X (with notes selected), V, D, L (legato), Z (undo, with Shift redo), B (draw mode);
// Shift+Q quantizes, Shift+R records, F follows the playhead, + and − zoom, Shift+F fits, ? lists them, Escape closes
// the list or clears the selection (Space: the track's, as anywhere). The letters by their place in a layout of
// other letters. None of them is a note of the computer keyboard but those it takes with Shift (+, ?, R, Q, which it
// stops): the others play on. Listened on the body: after the controls (they take a key first), before the notes of
// the computer keyboard and Space (the document's and the window's). On the line of a lane pressed last (lineFocused)
// Delete, Escape, the arrows (a step of the grid across, a percent up or down, ten with Shift) and A, C, X, V, D act on
// its points; the edits of the notes alone (Quantize, Legato) do nothing there; the undo, the view, REC are the same
export const useRollKeys = (editor: RollEditor) => {
  const [, { toggleRecording }] = useTrack();
  const { selected, step, snap, lineFocused, pointsSelected } = editor;
  const onKeyDown = (e: KeyboardEvent) => {
    if (focusTakesKeys(e)) return undefined;
    const command = e.metaKey || e.ctrlKey;
    const letter = letterOf(e);
    const run = (action: () => unknown) => {
      e.preventDefault();
      e.stopPropagation();
      action();
    };
    const at = () => snapTick(clamp(editor.pointerTick.current, 0, editor.workspace - 1), step, snap);
    // the edits of the panel the keys act on: of the points of the line (no Legato, no Quantize), else of the notes
    const edits = lineFocused
      ? {
          chosen: pointsSelected.length,
          all: editor.selectAllPoints,
          copy: editor.copyPoints,
          cut: editor.cutPoints,
          paste: editor.pastePoints,
          duplicate: editor.duplicatePoints,
          legato: NOTHING,
          quantize: NOTHING,
          remove: editor.removePoints,
          deselect: () => editor.setPointsSelected([]),
        }
      : {
          chosen: selected.length,
          all: editor.selectAll,
          copy: editor.copy,
          cut: editor.cut,
          paste: editor.paste,
          duplicate: editor.duplicate,
          legato: editor.legato,
          quantize: editor.quantize,
          remove: editor.remove,
          deselect: editor.clearSelection,
        };
    if (command) {
      if (letter === 'z') return run(e.shiftKey ? editor.redo : editor.undo);
      if (letter === 'a') return run(edits.all);
      // (nothing selected: the copy of the page)
      if (letter === 'c' && edits.chosen) return run(edits.copy);
      if (letter === 'x' && edits.chosen) return run(edits.cut);
      if (letter === 'v') return run(() => edits.paste(at()));
      if (letter === 'd') return run(edits.duplicate);
      if (letter === 'l') return run(edits.legato);
      if (letter === 'b') return run(editor.toggleDraw);
      return undefined;
    }
    if (e.altKey) return undefined;
    if (e.key === 'Delete' || e.key === 'Backspace') return run(edits.remove);
    if (e.key === 'Escape' && editor.shortcutsOpen) return run(() => editor.setShortcutsOpen(false));
    if (e.key === 'Escape' && edits.chosen) return run(edits.deselect);
    if (e.key === '?' || (e.shiftKey && e.code === 'Slash'))
      return run(() => editor.setShortcutsOpen(!editor.shortcutsOpen));
    if (e.key === '+') return run(editor.zoomIn);
    if (e.key === '-' || e.key === '_') return run(editor.zoomOut);
    if (e.shiftKey && letter === 'r') return run(toggleRecording);
    if (e.shiftKey && letter === 'q') return run(edits.quantize);
    if (letter === 'f') return run(e.shiftKey ? editor.fit : () => editor.setFollow(!editor.follow));
    if (lineFocused && e.key.startsWith('Arrow')) {
      const values = e.shiftKey ? 10 : 1;
      if (e.key === 'ArrowUp') return run(() => editor.nudgePoints(0, values));
      if (e.key === 'ArrowDown') return run(() => editor.nudgePoints(0, -values));
      if (e.key === 'ArrowRight') return run(() => editor.nudgePoints(1, 0));
      if (e.key === 'ArrowLeft') return run(() => editor.nudgePoints(-1, 0));
    }
    // the roll takes the arrows (the octave of the computer keyboard stays), they move what is selected
    if (e.key.startsWith('Arrow') && !selected.length) return run(NOTHING);
    if (e.key === 'ArrowUp') return run(() => editor.transpose(e.shiftKey ? 12 : 1));
    if (e.key === 'ArrowDown') return run(() => editor.transpose(e.shiftKey ? -12 : -1));
    if (e.key === 'ArrowRight') return run(() => (e.shiftKey ? editor.stretch(1) : editor.nudge(1)));
    if (e.key === 'ArrowLeft') return run(() => (e.shiftKey ? editor.stretch(-1) : editor.nudge(-1)));
    return undefined;
  };
  const latest = React.useRef(onKeyDown);
  latest.current = onKeyDown;
  React.useEffect(() => {
    const listener = (e: KeyboardEvent) => latest.current(e);
    document.body.addEventListener('keydown', listener);
    return () => document.body.removeEventListener('keydown', listener);
  }, []);
};
