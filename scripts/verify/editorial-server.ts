// Bundled by scripts/verify/editorial.mjs into a temporary package root beside a temporary renderer build, so the walk
// runs the integrated server in its own process with a FakeRuntime. Nothing reaches T3,
// an agent or the network: every start and send is recorded on the bridge for the walk to read.
import { startServer } from "../../src/server/index";
import { FakeRuntime } from "../../test/fakeRuntime";

export async function serve(home: string) {
  process.env.REVIEW_RUNTIME = "private";
  const bridge = new FakeRuntime();
  const logged: string[] = [];
  const server = await startServer({ home, bridge, trackerMs: 0, openEditor: async () => ({ ok: false, error: { code: "unavailable", message: "The editorial walk opens no editor." } }) as never, log: (line) => logged.push(line) });
  return { server, bridge, logged };
}
