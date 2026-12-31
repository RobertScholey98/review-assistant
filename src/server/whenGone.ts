import type { ServerResponse } from "node:http";

/**
 * Calls `gone` once, when the response has closed or its connection has. A response queued behind an event stream on
 * the same connection hasn't been given that connection, and on an older Node, 24.11 among them, it never says `close`
 * when the connection drops.
 */
export function whenGone(res: ServerResponse, gone: () => void): void {
  const { socket } = res.req;
  // One that has already gone will never say so again.
  if (res.destroyed || socket.destroyed) return gone();
  let over = false;
  const once = (): void => {
    // The connection's close can bring on the response's own while both are being told, so taking a listener off isn't
    // enough to hear of it once.
    if (over) return;
    over = true;
    // A connection outlives many responses, so nothing of this one is left on it.
    res.off("close", once);
    socket.off("close", once);
    gone();
  };
  res.once("close", once);
  socket.once("close", once);
}
