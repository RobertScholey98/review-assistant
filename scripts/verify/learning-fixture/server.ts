// Bundled with the real server so production routes, SQLite and the session poller all run in-process.
import { FakeBridge } from "../../../test/fakeBridge";
import { QUIET_POLLS } from "../../../src/core/machines";
import type { ThreadId } from "../../../src/core/types";
import { startServer } from "../../../src/server";

class OfflineBridge extends FakeBridge {
  readonly registersCheckout = true;
  readonly answers = new Map<ThreadId, string>();

  defaultAgent() {
    return { provider: "codex" as const, model: "offline-fixture", effort: "low" as const };
  }

  async final(thread: ThreadId) {
    const text = this.answers.get(thread);
    return text === undefined ? null : { kind: "text" as const, text };
  }
}

export async function launch(home: string) {
  const bridge = new OfflineBridge();
  const server = await startServer({ home, bridge, trackerMs: 0 });
  const { service } = server;
  return {
    ...server,
    origin: new URL(server.url).origin,
    bridge,
    async respond(thread: ThreadId, answer: string | object) {
      bridge.answers.set(thread, typeof answer === "string" ? answer : JSON.stringify(answer));
      bridge.finish(thread);
      for (let i = 0; i <= QUIET_POLLS; i++) {
        await service.pollAsks();
        await service.idle();
      }
    },
  };
}
