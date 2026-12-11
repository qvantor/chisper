import React from 'react';
import { styled } from 'styled-components';
import { combineLatest, distinctUntilChanged, map } from 'rxjs';
import { Bar, Dialog, DialogIntro, Key, Spacer } from '../../common/components';
import { useOscillator1, useOscillator2 } from '../common/modules';
import type { OscillatorModule } from '../common/modules/oscillator';
import { fileNameOf } from '../oscillator/hooks';
import { exportTable } from './export-table';

// an oscillator whose table may be drawn: its name (Osc 1)
export interface EditedTable {
  name: string;
  oscillator: OscillatorModule;
}

// the oscillators of the synth (none outside it: nothing to ask before a table or a preset replaces another)
export const EditedTablesContext = React.createContext<readonly EditedTable[]>([]);

const editedOf = (tables: readonly EditedTable[]) =>
  tables.filter(({ oscillator: [osc] }) => osc.$edited.value);

// the warning of the browser before the page closes or reloads while a table is drawn (no preset keeps it)
export const useLeaveWarning = (tables: readonly EditedTable[]) =>
  React.useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    const subscription = combineLatest(tables.map(({ oscillator: [osc] }) => osc.$edited))
      .pipe(
        map((edited) => edited.some(Boolean)),
        distinctUntilChanged()
      )
      .subscribe((edited) => {
        if (edited) window.addEventListener('beforeunload', warn);
        else window.removeEventListener('beforeunload', warn);
      });
    return () => {
      subscription.unsubscribe();
      window.removeEventListener('beforeunload', warn);
    };
  }, [tables]);

export const EditedTablesProvider = ({ children }: React.PropsWithChildren) => {
  const osc1 = useOscillator1();
  const osc2 = useOscillator2();
  const tables = React.useMemo(
    () => [
      { name: 'Osc 1', oscillator: osc1 },
      { name: 'Osc 2', oscillator: osc2 },
    ],
    [osc1, osc2]
  );
  useLeaveWarning(tables);
  return <EditedTablesContext.Provider value={tables}>{children}</EditedTablesContext.Provider>;
};

// the Save dialog: a line for every oscillator playing a drawn table (the preset keeps the table of its path)
export const DrawnTablesNote = () => {
  const tables = editedOf(React.useContext(EditedTablesContext));
  return (
    <>
      {tables.map(({ name, oscillator: [osc] }) => (
        <DialogIntro key={name}>
          {name} plays a drawn table: the preset keeps {fileNameOf(osc.$waveTablePath.value)}. Export .wav
          keeps the drawing
        </DialogIntro>
      ))}
    </>
  );
};

const Keys = styled(Bar)`
  margin-top: 12px;
`;

const names = (tables: readonly EditedTable[]) => tables.map(({ name }) => name).join(' and ');

// a choice that replaces a drawn table (another table, another preset) asks first: Export .wav saves each drawn table
// then replaces, Replace replaces, Cancel does nothing. `only`: the oscillator it replaces the table of (else all).
// What it runs lets the tables go as they are then: a preset that applies later (once loaded) reverts only those, a
// table drawn meanwhile stays
export const useTableReplaceGuard = (only?: OscillatorModule) => {
  const tables = React.useContext(EditedTablesContext);
  // `exported`: the drawn tables saved so far, one a click
  const [pending, setPending] = React.useState<{
    tables: EditedTable[];
    run: () => void;
    exported: number;
  } | null>(null);
  const guarded = React.useMemo(
    () => tables.filter(({ oscillator }) => !only || oscillator[0] === only[0]),
    [tables, only]
  );
  const letGo = React.useCallback(
    (run: () => void) => {
      guarded.forEach(({ oscillator: [, actions] }) => actions.letGoTable());
      run();
    },
    [guarded]
  );
  const guard = React.useCallback(
    (run: () => void) => {
      const edited = editedOf(guarded);
      if (edited.length === 0) return letGo(run);
      setPending({ tables: edited, run, exported: 0 });
    },
    [guarded, letGo]
  );
  const close = () => setPending(null);
  const replace = () => {
    const run = pending?.run;
    close();
    if (run) letGo(run);
  };
  // saves the next drawn table, one a click, and the last click replaces: a browser saves one file a click (Chrome
  // holds a second one of the same click behind its prompt for several downloads, iOS takes only the first), so two
  // in one click and a replace at once lost the drawing of Osc 2
  const exportNext = () => {
    if (!pending) return;
    const [osc] = pending.tables[pending.exported].oscillator;
    exportTable(osc, fileNameOf(osc.$waveTablePath.value));
    if (pending.exported + 1 < pending.tables.length)
      setPending({ ...pending, exported: pending.exported + 1 });
    else replace();
  };
  const several = (pending?.tables.length ?? 0) > 1;
  const saved = pending?.tables.slice(0, pending.exported) ?? [];
  const dialog = (
    <Dialog
      title={`Replace the drawn table of ${pending ? names(pending.tables) : 'Osc 1'}?`}
      open={pending !== null}
      onCancel={close}
      width={420}
      destroyOnHidden
    >
      <DialogIntro>
        {several
          ? "Presets don't keep them: Export saves them one per click, and the last click replaces them."
          : "Presets don't keep it: Export .wav saves it first."}
      </DialogIntro>
      {saved.length > 0 && <DialogIntro>{names(saved)} saved.</DialogIntro>}
      <Keys>
        <Spacer />
        <Key onClick={close}>Cancel</Key>
        <Key onClick={exportNext}>
          {several && pending ? `Export ${pending.tables[pending.exported].name}` : 'Export .wav'}
        </Key>
        <Key onClick={replace}>Replace</Key>
      </Keys>
    </Dialog>
  );
  return { guard, dialog, asking: pending !== null };
};
