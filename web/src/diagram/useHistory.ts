import { useReducer } from "react";

interface History {
  past: string[];
  text: string;
  future: string[];
  /** Typing in one field is one step. */
  key?: string;
  at: number;
}
type Action = { do: "write"; text: string; key?: string; at: number } | { do: "undo" } | { do: "redo" };

const PAUSE = 1500;

export function step(history: History, action: Action): History {
  const { past, text, future } = history;
  if (action.do === "undo") return past.length ? { past: past.slice(0, -1), text: past.at(-1)!, future: [text, ...future], at: 0 } : history;
  if (action.do === "redo") return future.length ? { past: [...past, text], text: future[0]!, future: future.slice(1), at: 0 } : history;
  if (action.text === text) return history;
  const isSameStep = action.key !== undefined && action.key === history.key && action.at - history.at < PAUSE;
  return { past: isSameStep ? past : [...past, text], text: action.text, future: [], key: action.key, at: action.at };
}

export function useHistory(initial: string) {
  const [history, dispatch] = useReducer(step, { past: [], text: initial, future: [], at: 0 });
  return {
    text: history.text,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
    write: (text: string, key?: string) => dispatch({ do: "write", text, key, at: Date.now() }),
    undo: () => dispatch({ do: "undo" }),
    redo: () => dispatch({ do: "redo" }),
  };
}
