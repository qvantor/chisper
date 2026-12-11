import { EDIT_KEYS, modKey, type ShortcutGroup } from '../../../common/components';

// the keys of the edits, in the tooltips of their keys and in the list
export const KEYS = {
  ...EDIT_KEYS,
  draw: `${modKey}B`,
  quantize: 'Shift+Q',
  legato: `${modKey}L`,
  play: 'Space',
  record: 'Shift+R',
  follow: 'F',
  zoomIn: '+',
  zoomOut: '−',
  fit: 'Shift+F',
};

// what the roll does by the keys and the pointer, by group
export const ROLL_SHORTCUTS: ShortcutGroup[] = [
  {
    group: 'Notes',
    items: [
      ['Double-click', 'Select mode: add a note, or take one away'],
      [KEYS.draw, 'Draw or select (draw: click and drag)'],
      ['Right click', 'Draw mode: take a note away (dragged: those it passes)'],
      ['Drag the right edge', 'Longer or shorter'],
      ['Alt + drag', 'Off the grid'],
      ['Shift + click', 'Add to the selection'],
      ['Delete', 'Take the selected notes away'],
      ['Esc', 'Give a drag up, clear the selection'],
    ],
  },
  {
    group: 'Edit',
    items: [
      ['↑ ↓', 'A semitone (Shift: an octave)'],
      ['← →', 'A step of the grid (Shift: longer, shorter)'],
      [`${modKey}A`, 'Select all'],
      [`${modKey}C  ${modKey}X  ${modKey}V`, 'Copy, cut, paste at the pointer'],
      [`${modKey}D`, 'Duplicate after them'],
      [KEYS.quantize, 'Quantize to the grid'],
      [KEYS.legato, 'Legato'],
      [`${KEYS.undo}  ${KEYS.redo}`, 'Undo, redo'],
    ],
  },
  {
    group: 'Lines of the macros',
    items: [
      ['+ under the notes', 'A line of a macro (right click its tab: copy, paste, clear, remove)'],
      ['Double-click', 'Select mode: add a point, or take one away'],
      ['Drag a point, a segment', 'Move it (Alt: off the grid)'],
      ['Drag the middle of a segment', 'Curve it (right click: Line, Curve, Hold)'],
      ['Draw', 'A line on the grid (Shift: steps, Alt: off the grid)'],
      [`${modKey}drag`, 'Draw mode: a straight line'],
      ['Right click', 'Draw mode: take the points away'],
      ['A macro turned while REC records', 'Into its line: a knob while you hold it, a CC until it rests'],
      ['↑ ↓  ← →', 'The selected points: a percent (Shift: ten), a step of the grid'],
      ['Drag the separator', 'The height of the lane (double-click: back)'],
    ],
  },
  {
    group: 'Play and view',
    items: [
      [KEYS.play, 'Play, stop'],
      [KEYS.record, 'Record the keys and MIDI into the loop'],
      ['Click the ruler', 'Play from that bar'],
      [KEYS.follow, 'Follow the playhead'],
      [`${KEYS.zoomIn}  ${KEYS.zoomOut}`, 'Zoom in, out'],
      [KEYS.fit, 'Fit the loop and a bar after it'],
      ['Wheel', 'Scroll (Shift: across)'],
      [`${modKey}wheel  Alt+wheel`, 'Zoom across, the rows'],
      [KEYS.shortcuts, 'This list'],
    ],
  },
];
