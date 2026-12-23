import type { DraftOverlay } from "./types.ts";

export interface BoardHistoryState {
  past: DraftOverlay[];
  present: DraftOverlay;
  future: DraftOverlay[];
}

const DEFAULT_MAX_HISTORY = 50;

export function createBoardHistory(initial: DraftOverlay): BoardHistoryState {
  return {
    past: [],
    present: initial,
    future: [],
  };
}

export function pushBoardHistory(
  state: BoardHistoryState,
  next: DraftOverlay,
  maxSteps = DEFAULT_MAX_HISTORY
): BoardHistoryState {
  if (state.present === next) return state;
  const past = [...state.past, state.present];
  const trimmedPast = past.length > maxSteps ? past.slice(past.length - maxSteps) : past;
  return {
    past: trimmedPast,
    present: next,
    future: [],
  };
}

export function undoBoardHistory(state: BoardHistoryState): BoardHistoryState {
  if (state.past.length === 0) return state;
  const previous = state.past[state.past.length - 1];
  return {
    past: state.past.slice(0, -1),
    present: previous,
    future: [state.present, ...state.future],
  };
}

export function redoBoardHistory(state: BoardHistoryState): BoardHistoryState {
  if (state.future.length === 0) return state;
  const next = state.future[0];
  return {
    past: [...state.past, state.present],
    present: next,
    future: state.future.slice(1),
  };
}
