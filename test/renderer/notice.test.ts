import { describe, expect, it } from "vitest";
import { worktreeNotice } from "../../src/renderer/notice";

describe("worktreeNotice", () => {
  const SETTING =
    "T3's defaultThreadEnvMode setting is worktree, so it starts every thread in a new one. Set it to local, for this project or for every project in T3's preferences, and threads like this start in the project folder.";
  const TALK = `The app asked for no worktree, since this thread changes no code, and the thread works anyway. ${SETTING}`;
  const TIP = `The app asked for no worktree, so this thread would work where the tip branch is checked out. Its commits may be on the worktree's branch and not on the tip, so look for them there. ${SETTING}`;

  it.each([
    ["ask", "T3 gave an Ask's thread a worktree", TALK, "info"],
    ["disposable", "T3 gave a discussion thread a worktree", TALK, "info"],
    ["dive", "T3 gave a dive's thread a worktree", TALK, "info"],
    ["author", "T3 gave the thread making your requested changes a worktree", TIP, "warning"],
    ["tip", "T3 gave a thread on the tip branch a worktree", TIP, "warning"],
  ] as const)("names a %s thread, the setting at both of its levels and the value that stops it, and stands until it is closed", (thread, title, detail, tone) => {
    expect(worktreeNotice(thread)).toEqual({ title, detail, tone });
  });
});
