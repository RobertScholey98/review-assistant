import { describe, expect, it } from "vitest";
import { leadsTo } from "../src/core/browser/pageState";
import { pageState } from "./pageStates";

/** What Electron 44 answered for a page a reviewer had open, whole. */
const REAL = "cAIAACEAAABoAgAAGAAAAAAAAAAQAAAAAAAAABAAAAAAAAAACAAAAAAAAACQAAAABgAAAIgAAAAAAAAAAAAAAAAAAADQAAAAAAAAAAAAAAAAAAAA2AAAAAAAAAAAAAAABgAAANAAAAAAAAAASp2ENvhiBgBLnYQ2+GIGABABAAAAAAAAKAEAAAAAAAAAAAAAAAAAACABAAAAAAAAeAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAgAAAAAAAAASAAAACAAAABoAHQAdABwADoALwAvADEAMgA3AC4AMAAuADAALgAxADoANgAyADkANQA2AC8AaQBuAGIAbwB4AC8AYQBsAGwAEAAAAAAAAAAIAAAAAAAAAAgAAAAAAAAACAAAAAAAAAA4AAAAAQAAADAAAAAAAAAAOAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIAAAAAAAAABAAAAAAAAAACAAAAAAAAABQAAAAJAAAADIAYwA0AGIAZAAzADUAZQAtADAAOQBiADYALQA0ADcAMAAyAC0AYgAzADgAYgAtADkAZgA2ADIAMwA5ADEANgA2ADYAZQBjABAAAAAAAAAACAAAAAAAAABQAAAAJAAAADYAYgBhAGQAYQBkAGIAMQAtAGEAZgAwADcALQA0ADIAZgBiAC0AYgA5AGYAMQAtAGEAMQBkADAAMQA4ADkAMgAzAGIANQAyAA==";
const address = "http://127.0.0.1:62956/inbox/all";

describe("the address inside a page's state", () => {
  it("is read from what Chromium writes", () => {
    expect(leadsTo(REAL, address)).toBe(true);
  });

  it("is told from any other, however like it", () => {
    for (const other of ["", address + "x", address.slice(0, -1), address.replace("all", "alL"), "file:///etc/hosts", "http://127.0.0.1:62956/pane"]) expect(leadsTo(REAL, other), other).toBe(false);
  });

  it("counts for nothing in a state written any other way, which Chromium could read differently", () => {
    const bytes = Buffer.from(REAL, "base64");
    const changed = (at: number, value: number) => { const copy = Buffer.from(bytes); copy.writeUInt32LE(value, at); return copy.toString("base64"); };
    for (const [what, state] of Object.entries({
      "none": "", "not base64": "****", "cut short": bytes.subarray(0, 200).toString("base64"), "another length": changed(0, 8), "another version": changed(4, 32), "another message length": changed(8, 16),
      "no top frame": changed(28, 0), "a pointer past the end": changed(28, 0x7fffffff), "longer than it says": Buffer.concat([bytes, Buffer.alloc(8)]).toString("base64"),
    })) expect(leadsTo(state, address), what).toBe(false);
  });

  it("is read from a state of any length, with its padding", () => {
    for (let more = 0; more < 4; more++) expect(leadsTo(pageState(address, more), address)).toBe(true);
  });
});
