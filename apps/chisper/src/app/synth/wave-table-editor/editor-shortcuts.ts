import { EDIT_KEYS, modKey, type ShortcutGroup } from '../../common/components';

// what the wavetable editor does by the keys and the pointer, by group (the ? key of its header, the ? key)
export const EDITOR_SHORTCUTS: ShortcutGroup[] = [
  {
    group: 'Wave',
    items: [
      ['Drag', 'Draw with the tool: Pencil, Line, Steps, Smooth'],
      ['Alt + drag', 'Off the grid (Steps: any level)'],
      ['Click', 'Curve: add a point (drag it to move it)'],
      ['Drag a ring', 'Curve: bend its segment (off the grid)'],
      ['Double-click a point', 'Curve: remove it'],
      ['Right-drag over points', 'Curve: remove them'],
    ],
  },
  {
    group: 'Harmonics',
    items: [['Drag across the bars', 'Set them (Line: a straight slope)']],
  },
  {
    group: 'Frames',
    items: [
      ['Click', 'Show a frame alone'],
      ['Shift + click', 'Select the frames up to it'],
      [`${modKey}click`, 'One more in the selection, or one less'],
      ['Drag', 'Move the frames (Alt: copies)'],
      ['Right click', 'Copy, Delete, Reverse order, Select all, Resize table (touch: hold a frame)'],
      ['← →', 'On the strip: the frame before, after (Shift: select up to it)'],
      [`${modKey}A`, 'On the strip: select all'],
      ['Delete', 'On the strip: delete the selected frames'],
      ['Wheel', 'Scroll the strip'],
    ],
  },
  {
    group: 'Edit',
    items: [
      [`${EDIT_KEYS.undo}  ${EDIT_KEYS.redo}`, 'Undo, redo'],
      [EDIT_KEYS.shortcuts, 'This list'],
    ],
  },
];
