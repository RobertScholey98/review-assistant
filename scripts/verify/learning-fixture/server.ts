// Bundled with the real server so production routes, SQLite and the session poller all run in-process.
import { localSignature } from "../../../src/server/authoring";
import { FakeRuntime } from "../../../test/fakeRuntime";
import { QUIET_POLLS } from "../../../src/core/machines";
import type { ThreadId } from "../../../src/core/types";
import { startServer } from "../../../src/server";

class OfflineBridge extends FakeRuntime {
  override defaultAgent() {
    return { provider: "codex" as const, model: "offline-fixture", effort: "low" as const };
  }

}

export async function launch(home: string, bridge = new OfflineBridge()) {
  const server = await startServer({ home, bridge, trackerMs: 0 });
  const { service } = server;
  return {
    ...server,
    sign: (path: string, body: unknown) => localSignature(home, path, body),
    origin: new URL(server.url).origin,
    bridge,
    async respond(thread: ThreadId, answer: string | object) {
      bridge.finish(thread, false, typeof answer === "string" ? answer : JSON.stringify(answer));
      for (let i = 0; i <= QUIET_POLLS; i++) {
        await service.pollAsks();
        await service.idle();
      }
    },
  };
}
