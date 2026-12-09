import { useCallback, useState, type ReactNode } from "react";

/**
 * What a screen reader is told, and the region that tells it. `attribute` names the region for the verify scripts. The
 * same words said twice differ by a space that is not trimmed, so the second is read out too.
 */
export function useSay(attribute: `data-${string}`): readonly [(text: string) => void, ReactNode] {
  const [said, setSaid] = useState({ text: "", turn: 0 });
  const say = useCallback((text: string) => setSaid((before) => ({ text, turn: before.turn + 1 })), []);
  const region = (
    <p aria-live="polite" className="sr-only" data-no-dive {...{ [attribute]: "" }}>
      {said.text}
      {said.turn % 2 === 1 ? " " : ""}
    </p>
  );
  return [say, region];
}

/** Whether an action is on its way, and the way to send one, so the control that sends it is off until it answers. */
export function useBusy(): readonly [boolean, (action: () => Promise<unknown>) => Promise<void>] {
  const [busy, setBusy] = useState(false);
  const run = useCallback(async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  }, []);
  return [busy, run];
}
