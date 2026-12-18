import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GitReadError, PlanningGit } from "../src/core/planning/repository";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));

/** Script the filter query and, if requested, a clean status result. No Git programs run. */
function gitResult(code: number | null, output = "") {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() });
  child.stdin.on("finish", () => {
    child.stdout.end(output);
    child.emit("close", code);
  });
  return child;
}

describe("file filters before inspecting a checkout", () => {
  const read = () => new PlanningGit().uncommitted("checkout", new Set());
  beforeEach(() => {
    spawn.mockReset().mockImplementation(() => gitResult(0));
  });

  it.each([
    { code: null, output: "" },
    { code: 128, output: "" },
    { code: 1, output: "filter.test.clean\ntool\0" },
    { code: 0, output: "filter.test.clean\ntool" },
    { code: 0, output: "" },
  ])("stops before status if the filter read is unreliable ($code, $output)", async ({ code, output }) => {
    spawn.mockImplementationOnce(() => gitResult(code, output));
    await expect(read()).rejects.toThrow(GitReadError);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0]?.[1]).toContain("--get-regexp");
  });

  it("reads status when Git reports no matching filters", async () => {
    spawn.mockImplementationOnce(() => gitResult(1));
    await expect(read()).resolves.toMatchObject({ clean: true });
    expect(spawn.mock.calls[1]?.[1]).toContain("status");
  });
});
