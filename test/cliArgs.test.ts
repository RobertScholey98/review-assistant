import { describe, expect, it } from "vitest";
import { asksForJson, parseCommandArgs, type ArgsSpec } from "../src/cli/args";

/** The arguments `review reply` takes, with its own words for an unknown option. */
const REPLY: ArgsSpec = { options: { thread: { type: "string" } }, unknownOption: "Put -- before the reply." };
const ASK: ArgsSpec = { options: { option: { type: "string", multiple: true } }, verbatim: ["option"] };

describe("how the review command reads a command's arguments", () => {
  it("takes a reply that starts with a dash after --, and refuses it before -- with the command's own words", () => {
    expect(parseCommandArgs(["r_1", "2", "--", "- I've named the limit.\n- And the test."], REPLY)).toEqual({ flags: {}, positionals: ["r_1", "2", "- I've named the limit.\n- And the test."] });
    expect(parseCommandArgs(["r_1", "2", "--thread", "t-1", "--", "--thread"], REPLY)).toEqual({ flags: { thread: "t-1" }, positionals: ["r_1", "2", "--thread"] });
    expect(parseCommandArgs(["r_1", "2", "- I've named the limit."], REPLY)).toBe("Put -- before the reply.");
    expect(parseCommandArgs(["r_1", "2", "-x"], REPLY)).toBe("Put -- before the reply.");
  });

  it("keeps parseArgs' own words for a command that has none of its own", () => {
    expect(parseCommandArgs(["r_1", "--item"], { options: { item: { type: "string" } } })).toBe("Option '--item <value>' argument missing");
  });

  it("asks for JSON only from an option before --, and never from an option's text", () => {
    expect([
      asksForJson(["r_1", "2", "--json", "--", "Done."]),
      asksForJson(["r_1", "2", "--", "--json"]),
      asksForJson(["r_1", "--option", "--json", "Why?"], ASK.verbatim),
      asksForJson(["r_1", "Why?", "--json"], ASK.verbatim),
    ]).toEqual([true, false, false, true]);
    expect(parseCommandArgs(["r_1", "2", "--", "--json"], REPLY)).toEqual({ flags: {}, positionals: ["r_1", "2", "--json"] });
  });
});
