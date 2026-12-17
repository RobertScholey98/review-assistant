/**
 * Check host tool discovery against disposable scripts. The Finder path and the install folders are separate inputs.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, delimiter, join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostToolRunner, inspectPlan, type HostTool } from "../src/core/planning";
import { installFolders } from "../src/core/planning/hostTool";
import { disposeTemps, git, makeReviewedRepo, tempDir, type TestRepo } from "./helpers";

// Exercise the real lookup and command line, but independently guard the last
// call to Node. A regression in PATH or install discovery must never run a
// developer's own signed-in client, including via a symlink.
const standIns = vi.hoisted(() => new Set<string>());
vi.mock("node:child_process", async importOriginal => {
  const real = await importOriginal<typeof import("node:child_process")>();
  return { ...real, execFile: new Proxy(real.execFile, {
    apply(run, receiver, args) {
      const executable = args[0];
      if (typeof executable === "string" && /^(gh|az)(\.exe)?$/i.test(basename(executable))
        && !standIns.has(realpathSync(executable))) {
        throw new Error("The planning test selected a provider outside its disposable fixtures.");
      }
      return Reflect.apply(run, receiver, args);
    },
  }) };
});

afterAll(disposeTemps);
const env = { ...process.env };
afterEach(() => {
  standIns.clear();
  process.env = { ...env };
});

const TOOL = "review-made-up-tool" as HostTool;
/** What launchd gives an app opened from Finder. */
const FINDER = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(delimiter);
const MISSING = { kind: "missing" };

let ran: string;
beforeEach(() => {
  ran = join(tempDir("review-ran-"), "ran");
});
/** Writes a tool that leaves a mark when it runs, and prints who it is and the PATH it was given. */
function tool(folder: string, says: string, name: string = TOOL): string {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, name), `#!/bin/sh\necho ${says} >> "${ran}"\necho "${says}|$PATH"\n`);
  chmodSync(join(folder, name), 0o755);
  standIns.add(realpathSync(join(folder, name)));
  return join(folder, name);
}
const answer = async (repositories: readonly string[], installs: readonly string[]) => {
  const result = await hostToolRunner(repositories, installs)(TOOL, []);
  return result.kind === "ran" ? result.stdout.trim().split("|") : [result.kind];
};

describe.skipIf(process.platform === "win32")("an app opened from Finder", () => {
  it("blocks even a reachable provider if the test did not register it", async () => {
    const outside = tempDir("unregistered-client-");
    const executable = tool(outside, "unexpected", "gh");
    standIns.delete(realpathSync(executable));
    process.env.PATH = [outside, "/usr/bin", "/bin"].join(delimiter);
    await expect(hostToolRunner([], [])("gh", [])).rejects.toThrow("outside its disposable fixtures");
    expect(existsSync(ran)).toBe(false);
  });

  it("finds the tool in the first install folder that has it, and gives the tool that folder after the system's", async () => {
    const [empty, first, second] = [tempDir("review-host-"), tempDir("review-host-"), tempDir("review-host-")];
    tool(first, "first");
    tool(second, "second");
    process.env.PATH = FINDER;
    expect(await answer([], [join(empty, "not-there"), empty, first, second])).toEqual(["first", `${FINDER}${delimiter}${first}`]);
    expect(await answer([], [empty])).toEqual(["missing"]);
  });

  it("runs a tool through the link its installer made", async () => {
    const prefix = tempDir("review-host-");
    tool(join(prefix, "Cellar", "1.0", "bin"), "brewed");
    mkdirSync(join(prefix, "bin"));
    symlinkSync(join("..", "Cellar", "1.0", "bin", TOOL), join(prefix, "bin", TOOL));
    process.env.PATH = FINDER;
    expect((await answer([makeReviewedRepo().root], [join(prefix, "bin")]))[0]).toBe("brewed");
  });

  it("looks nowhere else when someone set the PATH, and prefers what that PATH has", async () => {
    const [installed, own, empty] = [tempDir("review-host-"), tempDir("review-host-"), tempDir("review-host-")];
    tool(installed, "installed");
    for (const path of [empty, `${empty}${delimiter}${FINDER}`, `${FINDER}${delimiter}${empty}`, `node_modules/.bin${delimiter}${FINDER}`, `${delimiter}${FINDER}`, ""]) {
      process.env.PATH = path;
      expect([path, await answer([], [installed])]).toEqual([path, ["missing"]]);
    }
    delete process.env.PATH;
    expect(await answer([], [installed])).toEqual(["missing"]);
    expect(existsSync(ran)).toBe(false);
    tool(own, "own");
    process.env.PATH = `${own}${delimiter}${FINDER}`;
    expect((await answer([], [installed]))[0]).toBe("own");
  });

  it("names the places a Mac's installers use, and none on a system whose apps get the user's PATH", () => {
    expect(installFolders("darwin", "/Users/sam")).toEqual(["/opt/homebrew/bin", "/usr/local/bin", "/Users/sam/.local/bin"]);
    for (const platform of ["linux", "win32"] as const) expect(installFolders(platform, "/home/sam")).toEqual([]);
  });
});

describe.skipIf(process.platform === "win32")("a tool the code under review could have put there", () => {
  let repo: TestRepo;
  let side: string;
  beforeEach(() => {
    repo = makeReviewedRepo();
    git(repo.root, "branch", "side", "main");
    side = repo.worktree("side");
    tool(join(repo.root, "bin"), "repository");
    tool(join(side, "bin"), "worktree");
  });
  const link = (target: string, at: string): string => {
    symlinkSync(target, at);
    return at;
  };
  /** Folders outside the repository that each lead into it, or through it, in a different way. */
  function leading(): Record<string, string> {
    const at = tempDir("review-links-");
    const outside = tempDir("review-elsewhere-");
    tool(outside, "elsewhere");
    const folder = (name: string): string => {
      mkdirSync(join(at, name));
      return join(at, name);
    };
    const holding = (name: string, target: string): string => {
      link(target, join(folder(name), TOOL));
      return join(at, name);
    };
    link(join(outside, TOOL), join(repo.root, "relay"));
    link(outside, join(repo.root, "relay-folder"));
    return {
      "the repository's own folder": join(repo.root, "bin"),
      "a linked checkout's folder": join(side, "bin"),
      "a path that climbs back in": `${at}/../${repo.root.split("/").at(-1)}/bin`,
      "a linked folder": link(join(repo.root, "bin"), join(at, "folder")),
      "a linked folder in the other checkout": link(join(side, "bin"), join(at, "side")),
      "a linked parent": join(link(repo.root, join(at, "parent")), "bin"),
      "a linked tool": holding("tool", join(repo.root, "bin", TOOL)),
      "a tool linked in two steps": holding("twice", link(join(side, "bin", TOOL), join(at, "step"))),
      // The tool that would run is outside, but a link in the repository picks which.
      "a tool linked through the repository": holding("relayed", join(repo.root, "relay")),
      "a folder linked through the repository": link(join(repo.root, "relay-folder"), join(at, "relayed-folder")),
      "a tool linked through a folder in the repository": holding("relayed-by-folder", join(repo.root, "relay-folder", TOOL)),
    };
  }

  it("is refused however the path gets there, as an install folder and on a PATH someone set", async () => {
    const repositories = [repo.root, join(repo.root, ".git"), side];
    for (const [how, folder] of Object.entries(leading())) {
      process.env.PATH = FINDER;
      expect([how, await answer(repositories, [folder])]).toEqual([how, ["missing"]]);
      process.env.PATH = `${folder}${delimiter}${FINDER}`;
      expect([how, await answer(repositories, [])]).toEqual([how, ["missing"]]);
      // The same tool runs for a repository it has nothing to do with, so it is the link that is refused.
      expect([how, (await answer([tempDir("review-other-")], []))[0]]).toEqual([how, expect.stringMatching(/^(?:repository|worktree|elsewhere)$/)]);
    }
  });

  it("is passed over for a good one, and hidden from what the good one starts", async () => {
    const good = tempDir("review-host-");
    tool(good, "good");
    const bad = Object.values(leading());
    process.env.PATH = FINDER;
    expect(await answer([repo.root, side], [...bad, good])).toEqual(["good", `${FINDER}${delimiter}${good}`]);
    process.env.PATH = [...bad, good, "/usr/bin", "/bin"].join(delimiter);
    const [says, path = ""] = await answer([repo.root, side], []);
    expect(says).toBe("good");
    expect(path.split(delimiter).filter((folder) => /relayed-folder|\/bin$/.test(folder) && !["/usr/bin", "/bin"].includes(folder))).toEqual([]);
    expect(readFileSync(ran, "utf8")).not.toMatch(/repository|worktree|elsewhere/);
  });

  // This case depends on gh being absent from the system path.
  it.skipIf(FINDER.split(delimiter).some(folder => existsSync(join(folder, "gh"))))("runs nothing from any checkout when a pull request is inspected from the linked one", async () => {
    git(repo.root, "remote", "add", "origin", "https://github.com/acme/fleet.git");
    const good = tempDir("review-host-");
    for (const [folder, says] of [[join(repo.root, "bin"), "planted"], [join(side, "bin"), "planted"], [good, "good"]] as const) tool(folder, says, "gh");
    const through = tempDir("review-links-");
    symlinkSync(join(repo.root, "bin", "gh"), join(through, "gh"));
    const planted = [join(side, "bin"), join(repo.root, "bin"), through];
    const inspect = (installs: readonly string[]) => inspectPlan({ path: side, url: "https://github.com/acme/fleet/pull/12" }, { installs });
    const missing = { ok: false, error: { code: "unavailable", message: expect.stringContaining("isn't installed, or isn't on the PATH") } };
    process.env.PATH = [...planted, "/usr/bin", "/bin"].join(delimiter);
    expect(await inspect([good])).toMatchObject(missing);
    process.env.PATH = FINDER;
    expect(await inspect(planted)).toMatchObject(missing);
    expect(existsSync(ran)).toBe(false);
    // The script answers in words, which is as far as a made-up tool needs to get.
    expect(await inspect([...planted, good])).toMatchObject({ ok: false, error: { message: expect.stringContaining("isn't JSON") } });
    expect(readFileSync(ran, "utf8")).toBe("good\n");
  });
});

describe.skipIf(process.platform === "win32")("what only looks like a tool", () => {
  it("is passed over: a folder, a file that can't run, a link to nothing or to itself, and one anybody can replace", async () => {
    const made = (make: (folder: string) => void): string => {
      const folder = tempDir("review-host-");
      make(folder);
      return folder;
    };
    const closed = {
      folder: made((at) => mkdirSync(join(at, TOOL))),
      plain: made((at) => chmodSync(tool(at, "plain"), 0o644)),
      dangling: made((at) => symlinkSync(join(at, "gone"), join(at, TOOL))),
      loop: made((at) => symlinkSync(TOOL, join(at, TOOL))),
    };
    const open = {
      tool: made((at) => chmodSync(tool(at, "open tool"), 0o777)),
      folder: made((at) => {
        tool(at, "open folder");
        chmodSync(at, 0o777);
      }),
    };
    process.env.PATH = FINDER;
    for (const folder of [...Object.values(closed), ...Object.values(open)]) expect([folder, await answer([], [folder])]).toEqual([folder, ["missing"]]);
    expect(existsSync(ran)).toBe(false);
    process.env.PATH = [...Object.values(closed), "/usr/bin", "/bin"].join(delimiter);
    expect(await hostToolRunner([], [])(TOOL, [])).toEqual(MISSING);
  });
});
