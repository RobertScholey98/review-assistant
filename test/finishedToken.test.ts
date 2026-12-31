import { describe, expect, it } from "vitest";
import { decisionDigest, decisionToken } from "../src/core/coverage";
import type { Comparison } from "../src/core/decisions/ranges";
import type { GitState, ItemId } from "../src/core/types";

// A finished review saves a token that hashes this digest for each of its items, and compares it for as long as the
// review lasts. These values are what the formula gave before the decision token had parts: one SHA-256 over the JSON of
// the eight values. If one changes, every review finished earlier reads as unfinished.
describe("the digest a finished review's token rests on", () => {
  const git = { kind: "ok", baseSha: "b".repeat(40), mergeBase: "m".repeat(40), tipSha: "t".repeat(40) } as GitState;
  const item = { id: "app-constants" as ItemId, revision: 3, hash: "h".repeat(64) };

  it("is the one hash it was before the token had parts", () => {
    expect(decisionDigest(git, item, 7, "f".repeat(64))).toBe("fcee6e08b3e3d3871dbc8c8736a2790d307cbca9a5248fb726cab0c618724b4d");
    expect(decisionDigest(git, item)).toBe("6317679c70fe87218d3de614088837d96a0a3b43d0995d48a27eaae3cf373caa");
  });

  it("is not the token a client sends, and has none where git cannot be read", () => {
    expect(decisionToken({ git } as Comparison, item, 7, "f".repeat(64))).not.toBe(decisionDigest(git, item, 7, "f".repeat(64)));
    expect(decisionDigest({ kind: "unavailable", reason: "gone" } as GitState, item)).toBeUndefined();
  });
});
