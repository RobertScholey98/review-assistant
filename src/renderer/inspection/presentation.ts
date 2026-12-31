import { useLayoutEffect, useState } from "react";
import type { ViewerState } from "../Viewer";
import { tabKey } from "../viewerTabs";
import type { Layout } from "./model";
import type { Positions } from "./position";

type Mode = Layout | "plain";
const MODES: readonly Mode[] = ["file", "unified", "split", "plain"];

/** Each open file keeps its layout. New files inherit the last comparison layout, never plain mode. */
export function usePresentation(positions: Positions, state: ViewerState, comparison: string, shared: boolean, defaultLayout: Layout, restores = 0) {
  const key = "mode:" + comparison;
  const focusKey = "focus:" + tabKey(state);
  const line = state.kind === "diff" ? state.focusLine : undefined;
  const request = state.kind === "diff" ? state.focusRequest : undefined;
  const seen = positions.current.get(focusKey);
  const focusLine = line && (seen?.[0] !== (request ?? 0) || seen[1] !== line) ? line : undefined;
  const saved = positions.current.get(key);
  const stored = MODES[saved?.[0] ?? positions.current.get("layout")?.[0] ?? MODES.indexOf(defaultLayout)] ?? "file";
  // Compact diffs can omit the entire cited passage. A fresh citation needs full context.
  const changes = state.kind === "diff" && state.showChanges && request && seen?.[0] !== request;
  const initial = changes ? (stored === "split" ? "split" : "unified") : focusLine && stored !== "plain" ? "file" : stored;
  // Places that were put back count as opening the file anew: its rows are drawn from them, in the layout they were in.
  const address = JSON.stringify([comparison, line, request, restores]);
  const [choice, setChoice] = useState<{ address: string; mode: Mode; previous: Mode; line?: number }>();
  const current = choice?.address === address ? choice : undefined;
  const mode = shared ? "plain" : current?.mode ?? initial;

  useLayoutEffect(() => {
    if (changes) positions.current.set(focusKey, [request, 0]);
    if (state.kind === "diff" && saved?.[0] !== MODES.indexOf(mode)) positions.current.set(key, [MODES.indexOf(mode), 0]);
  }, [positions, key, mode, saved, state.kind, changes, focusKey, request]);

  function choose(next: Mode, line?: number) {
    if (next !== "plain") positions.current.set("layout", [MODES.indexOf(next), 0]);
    setChoice({ address, mode: next, previous: mode, line });
  }

  return { mode, choose, previous: current?.previous, sourceLine: current?.line, focusLine, focusKey, viewKey: address + mode };
}
