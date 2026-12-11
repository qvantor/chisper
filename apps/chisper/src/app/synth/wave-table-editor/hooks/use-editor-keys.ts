import React from 'react';
import { focusTakesKeys } from '../../common/modules/keyboard-controller';
import { isRollKey, letterOf } from '../../track/components/use-roll-keys';
import { TrackContext } from '../../track/modules/track';
import type { TableEditorModule } from '../modules/table-editor';

// the keys of the editor while it is open, wherever the focus is but in a text field or a dialog: ⌘Z (Ctrl+Z) its
// undo, with Shift the redo; ? opens or closes the list of its keys, Escape closes it; on the strip ⌫ deletes the
// frames selected, ⌘A selects all, ← → show the frame before or after (⇧ selects up to it). Listened before the keys
// of the page: the roll under the editor (listened on the body) takes none of the keys of its notes meanwhile (nor ?:
// the list of the editor's), a letter alone stays a note. On the strip of a table of an audio file (read only) ← →
// alone
export const useEditorKeys = (
  [model, actions]: TableEditorModule,
  { shortcutsOpen, setShortcutsOpen }: { shortcutsOpen: boolean; setShortcutsOpen: (open: boolean) => void }
) => {
  const track = React.useContext(TrackContext);
  React.useEffect(() => {
    const listener = (e: KeyboardEvent) => {
      if (focusTakesKeys(e)) return;
      const command = e.metaKey || e.ctrlKey;
      const letter = letterOf(e);
      const run = (action: () => void) => {
        e.preventDefault();
        e.stopPropagation();
        action();
      };
      if (command && !e.altKey && letter === 'z') return run(e.shiftKey ? actions.redo : actions.undo);
      if (!command && !e.altKey) {
        if (e.key === 'Escape' && shortcutsOpen) return run(() => setShortcutsOpen(false));
        if (e.key === '?' || (e.shiftKey && e.code === 'Slash'))
          return run(() => setShortcutsOpen(!shortcutsOpen));
      }
      const strip = e.target instanceof Element ? e.target.closest('[data-frame-strip]') : null;
      if (strip) {
        const edits = strip.getAttribute('data-frame-strip') !== 'read';
        if (edits && (e.key === 'Delete' || e.key === 'Backspace')) return run(actions.deleteSelected);
        if (edits && command && letter === 'a') return run(actions.selectAll);
        if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !command) {
          const count = actions.frameCount();
          const to = Math.max(
            0,
            Math.min(count - 1, model.$current.value + (e.key === 'ArrowLeft' ? -1 : 1))
          );
          return run(() => actions.clickFrame(to, { shift: edits && e.shiftKey }));
        }
      }
      // the keys of the roll under the editor are not its (the others of the browser stay: reload, zoom, find…)
      if (track?.[0].$rollOpen.value && isRollKey(e)) e.preventDefault();
    };
    document.addEventListener('keydown', listener, true);
    return () => document.removeEventListener('keydown', listener, true);
  }, [model, actions, track, shortcutsOpen, setShortcutsOpen]);
};
