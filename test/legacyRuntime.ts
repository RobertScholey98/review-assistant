/** Only the historical walkthrough bundles import this module. */
import { createFixtureBridge } from "./fixtureBridge";

export function reviewRuntime(): "external" {
  if (!process.env.REVIEW_HOME || !process.env.REVIEW_FAKE_T3_STATE || process.env.REVIEW_RUNTIME !== "fixture")
    throw new Error("The legacy walkthrough requires a disposable fixture profile.");
  return "external";
}

export function createRuntime() {
  return { bridge: createFixtureBridge(), close: async () => {} };
}
