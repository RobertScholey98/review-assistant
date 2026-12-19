// Bundled at seed time by scripts/seed-reading.mjs into a temporary folder beside this file, never into dist. It opens
// the review service on a home the way the app does, with a bridge that refuses every start, so seeding can never
// reach an agent, a T3 server or the network.
import { Reviews } from "../../src/core/reviews";
import { blobsDir, checkReviewHome, dbFile } from "../../src/server/appData";
import { FakeRuntime } from "../../test/fakeRuntime";

export function openService(home: string): Reviews {
  checkReviewHome(home, true);
  const inert = new FakeRuntime();
  inert.startMode = "fail";
  inert.sendMode = "fail";
  inert.status = async () => ({ kind: "unreachable", error: "The reading seed starts no agents." });
  return Reviews.open({ dbPath: dbFile(home), blobsDir: blobsDir(home), bridge: inert, cli: null, agentHome: home, log: () => {} });
}
