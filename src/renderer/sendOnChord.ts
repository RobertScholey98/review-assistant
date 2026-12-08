import type { KeyboardEvent } from "react";

/** Ctrl+Enter (or Cmd+Enter) sends from a text box: a dive's chat and the New review dialog. */
export function sendOnChord(e: KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>, send: () => void): void {
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
    e.preventDefault();
    send();
  }
}
