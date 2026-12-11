// the undo of the edits of a table (the wavetable editor): the states before them and after the undone ones, each
// its frames (the arrays as they were: a frame is never changed in place once it is in the table, so a state
// costs only the frames no other state holds), its morph, the position of the Wave knob and the frames selected

export interface TableSelection {
  selected: readonly number[];
  anchor: number;
}

export interface TableState {
  frames: readonly ArrayLike<number>[];
  morph: boolean;
  position: number;
  selection?: TableSelection;
}

export interface TableHistory {
  past: readonly TableState[];
  future: readonly TableState[];
}

export const EMPTY_HISTORY: TableHistory = { past: [], future: [] };

// steps kept at most, and frames held by them (the oldest go: 4096 frames of 2048 floats are 32 MB)
export const HISTORY_STEPS = 100;
export const HISTORY_FRAMES = 4096;

// the frames the states hold, each array once
const framesHeld = (states: readonly TableState[]) => {
  const held = new Set<ArrayLike<number>>();
  for (const state of states) for (const frame of state.frames) held.add(frame);
  return held.size;
};

// a state before an edit; the steps undone are gone
export const record = (history: TableHistory, state: TableState): TableHistory => {
  const past = [...history.past, state];
  while (past.length > 1 && (past.length > HISTORY_STEPS || framesHeld(past) > HISTORY_FRAMES)) past.shift();
  return { past, future: [] };
};

// the state before the last edit, and the history with `present` to redo
export const undo = (history: TableHistory, present: TableState) => {
  const state = history.past[history.past.length - 1];
  if (!state) return null;
  return { state, history: { past: history.past.slice(0, -1), future: [present, ...history.future] } };
};

export const redo = (history: TableHistory, present: TableState) => {
  const state = history.future[0];
  if (!state) return null;
  return { state, history: { past: [...history.past, present], future: history.future.slice(1) } };
};
