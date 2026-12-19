// Bundled at seed time by scripts/seed-reading.mjs into a temporary folder beside this file, never into dist. It opens
// the review service on a home the way the app does, with a bridge that refuses every start, so seeding can never
// reach an agent, a T3 server or the network.
import { Reviews } from "../../src/core/reviews";
import { blobsDir, checkReviewHome, dbFile } from "../../src/server/appData";
import type { AgentBridge } from "../../src/core/types";

const refuse = "The reading seed starts no agents.";

/** Registers checkouts like the private runtime, so the review is stored as a private one, but never starts a thread. */
const inert: AgentBridge = {
  registersCheckout: true,
  start: async () => ({ kind: "failed", error: refuse }),
  show: async () => null,
  send: async () => ({ kind: "failed", error: refuse }),
  status: async () => ({ kind: "unreachable", error: refuse }),
};

export function openService(home: string): Reviews {
  checkReviewHome(home, "private", true);
  return Reviews.open({ dbPath: dbFile(home), blobsDir: blobsDir(home), bridge: inert, cli: null, agentHome: home, log: () => {} });
}
