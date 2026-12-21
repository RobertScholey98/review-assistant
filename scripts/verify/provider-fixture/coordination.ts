/** Two installed-client assignments in one checkout. Only the model responses and initial item prose are scripted. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Page } from "playwright";
import type { ReviewId, ReviewView } from "../../../src/core/types";
import type { RunningServer } from "../../../src/server";
import { git, write, uiClient } from "../../lib/harness.mjs";
import type { startMockModel } from "./model";

// This helper lives only in the fixture's initial commit. Before writing, it verifies the
// exact disposable checkout, app, branch and parent, including the preceding writer's work.
export function addFixFixture(repo: string, home: string) {
  write(repo, "contrast.ts", "export const contrast = 3;\n");
  write(repo, "fixture.json", JSON.stringify({ repo, home, cli: resolve("bin/review.mjs") }));
  write(repo, "fix.mjs", readFileSync(resolve("scripts/verify/provider-fixture/fix.mjs"), "utf8"));
}

export async function publishColours(server: RunningServer, id: ReviewId) {
  const wire = (value: object) => ({ text: JSON.stringify(value) });
  const item = (file: string, title: string, before: string, after: string) => wire({
    chapter: 1, title, summary: title, files: [file], excerpts: [{ file, caption: title, before, after }],
  });
  const pull = await server.service.pull(id, []);
  if (!pull.ok) throw Error(pull.error.message);
  const result = await server.service.commit(id, { thread: null, basis: pull.data.basis, note: null, files: {
    "review.json": wire({ format: 1, review: id, chapters: [{ n: 1, title: "Palette", blurb: "Default colours." }], items: ["colour", "contrast"] }),
    "items/colour/item.json": item("palette.ts", "Switch the default to blue", 'export const colour = "red";', 'export const colour = "blue";'),
    "items/contrast/item.json": item("contrast.ts", "Raise contrast to four", "export const contrast = 3;", "export const contrast = 4;"),
  } }, { thread: null });
  if (!result.ok) throw Error(result.error.message);
}

type Fixture = {
  server: RunningServer;
  page: Page;
  id: ReviewId;
  repo: string;
  tip: string;
  script: string[];
  mock: Awaited<ReturnType<typeof startMockModel>>;
  verify(name: string, observed: unknown, expected: unknown): void;
  capture(name: string, label: string): Promise<void>;
};

export async function exerciseFixes({ server, page, id, repo, tip, script, mock, verify, capture }: Fixture) {
  const { service } = server;
  const { requests, hung } = mock;
  const ui = uiClient({ ...server, origin: new URL(server.url).origin });
  const head = () => git(repo, "rev-parse", "HEAD");
  const view = async (): Promise<ReviewView> => ui.view(id);
  const find = (selector: string) => page.locator(selector);
  const read = async () => {
    await service.idle();
    await service.pollAsks();
    await service.pollRounds();
    await service.idle();
    const result = await view();
    if (!result.coordination) throw Error("No private assignments");
    return { ...result.coordination, sessions: result.sessions, items: result.items };
  };
  const until = async (label: string, ready: (v: Awaited<ReturnType<typeof read>>) => boolean) => {
    const deadline = Date.now() + 45_000;
    for (;;) {
      const state = await read();
      if (ready(state)) return state;
      if (Date.now() >= deadline) {
        throw Error(label + " · " + state.assignments.map(a => [a.state, a.problem]) + " · " + mock.lastResult(0).slice(-800));
      }
      await sleep(240);
    }
  };
  const original = await until("Release the first writer", v => !v.leases.length);
  await page.keyboard.press("Escape");
  await find("[data-review-status]").waitFor({ state: "hidden" });
  for (const item of original.items) await ui.act(id, { kind: "approve", item: item.id, expected: item.decisionToken });
  const request = async (item: string, text: string) => (await ui.call("POST", "/v1/ui/reviews/" + id + "/conversation", {
    about: { kind: "item", item }, text, access: "change",
  })).chain;
  const colour = await request("colour", "Change the colour to green.");
  const contrast = await request("contrast", "Set the contrast to 7.");
  const command = (name: string, chain: number, assignment: number) => ["node fix.mjs", name, id, chain, assignment, tip].join(" ");
  const green = command("palette", colour, 1);
  const darker = command("contrast", contrast, 2);
  const plan = JSON.stringify({groups:[[colour+".1"],[contrast+".1"]],conflicts:[]});
  const start = requests.length + 1;
  // Codex distinguishes authorising the command from allowing it to write in this checkout.
  const edit = (await view()).agent?.provider === "codex" ? "MOCK escalate " : "MOCK shell ";
  script.splice(start-1, script.length, "MOCK tool " + Buffer.from(JSON.stringify({say:plan})).toString("base64url"), edit + green, "MOCK hang", edit + darker, "MOCK say Both colours are ready.");
  await ui.act(id, { kind: "send_round", operation:crypto.randomUUID(), batchToken: (await view()).batchToken });
  const grant = async (number: number, expected: string, parent: string) => {
    const { assignments, sessions, leases } = await until("Wait for a permission on assignment " + number, v =>
      !!v.sessions?.find(s => s.role === "fix" && s.pending > 0));
    const assignment = assignments.find(a => a.id === number)!;
    const writer = sessions!.find(s => s.thread === assignment.attempts[0]?.thread)!;
    const result = await service.session(id, writer.key);
    if (!result.ok || !result.data.session) throw Error("Missing session for the current writer");
    const session = result.data.session;
    const pending = session.requests[0]!;
    const commandLine = pending.summary?.split("\n")[0];
    const matches = commandLine === expected || ["/bin/zsh", "/bin/bash", "/bin/sh"].some(shell => commandLine === shell + " -lc '" + expected + "'");
    verify("Only assignment " + number + " can edit and the precise command needs permission", {
      job: leases.map(l => l.holder), command: pending.kind === "command" && pending.answerable && matches,
      role: writer.role, active: !!session.activeRun && pending.run === session.activeRun, clean: head() === parent,
      queued: assignments.filter(a => a.state === "queued").map(a => a.id),
      own: assignment.requests.map(r => r.chain), batch: assignments.length, othersStarted: assignments.filter(a => a.attempts.length).length,
    }, { job: [{ kind: "assignment", id: number }], command: true, role: "fix", active: true, clean: true,
      queued: number === 1 ? [2] : [], own: [number === 1 ? colour : contrast], batch: 2, othersStarted: number });
    if (await find("[data-review-status]").isVisible()) await page.keyboard.press("Escape");
    await find("[data-review-status]").waitFor({ state: "hidden" });
    await find("[data-activity-open]").click();
    await find("[data-work-details], [data-review-activity]").first().waitFor();
    if(await find("[data-work-details]").isVisible()) await find("[data-work-details]").click();
    await find('[data-review-status] [aria-label="Refresh review"]').click();
    await find('[data-activity-session="' + writer.key + '"]').click();
    const panel = find('[data-session-panel="' + writer.thread + '"]');
    const shown = panel.locator("[data-session-request]");
    await shown.getByText(expected, { exact: false }).waitFor();
    verify("Activity is waiting for the same operation as the runtime", await shown.getAttribute("data-session-request"), pending.id);
    await capture("grant-" + number, "Assignment " + number + " awaits its own grant on the same checkout");
    await shown.locator("[data-session-approve]").click();
    await panel.getByText("Approved once.", { exact: true }).waitFor();
    return { panel, key: writer.key, run: session.activeRun };
  };
  const first = await grant(1, green, tip);
  const waiting = await until("Commit before first reply", () => requests.length === start + 2 && hung.size === 1);
  const saved = head();
  if (saved === tip) throw Error("First fixture edit did not commit · " + mock.lastResult(start + 1).slice(-1400));
  verify("A committed writer waiting on output still excludes the queued assignment", {
    committed: git(repo, "log", "-1", "--format=%s"), only: git(repo, "diff", "--name-only", tip, saved), queued: waiting.assignments.find(a => a.id === 2)!.state,
    sessions: waiting.sessions?.filter(s => s.role === "fix").length, streams: hung.size, calls: requests.length - start,
  }, { committed: "Choose green", only: "contrast.ts\npalette.ts", queued: "queued", sessions: 1, streams: 1, calls: 2 });
  await first.panel.locator("[data-session-interrupt]").click();
  await first.panel.getByText("Run stopped.", { exact: true }).waitFor();
  const stopped = await until("Record the interrupted assignment", v => v.assignments.some(a => a.id === 1 && a.state === "attention"));
  const pending = stopped.assignments.find(a => a.id === 1)!.requests[0]!;
  verify("The first writer stopped with a real commit and no reply", {
    interrupted: stopped.sessions?.find(s => s.key === first.key)?.controls?.some(c => c.action === "interrupt" && c.run === first.run && c.outcome === "stopped"),
    same: head() === saved, noReply: pending.replySeq == null, linked: pending.commits, outcome: pending.outcome,
  }, { interrupted: true, same: true, noReply: true, linked: [saved], outcome: "committed" });
  const second = await grant(2, darker, saved);
  const provenance = requests[start + 2]!.body;
  verify("The waiting writer sees the intervening commit, requested change and new parent", {
    different: first.key !== second.key, parent: provenance.includes(saved), reason: provenance.includes("Change the colour to green"),
    change: provenance.includes("Choose green") && provenance.includes("contrast.ts") && provenance.includes("Changed since"),
  }, { different: true, parent: true, reason: true, change: true });
  const completed = await until("Second writer commits and replies", v => v.assignments.some(a => a.id === 2 && a.state === "done") && !v.leases.length);
  const last = head();
  const replied = completed.assignments.find(a => a.id === 2)!.requests[0]!;
  verify("The second writer kept the first fix and replied through the review CLI", {
    parent: git(repo, "rev-parse", "HEAD^"), changed: git(repo, "diff", "--name-only", saved, last),
    kept: git(repo, "show", "HEAD:contrast.ts"), clean: git(repo, "status", "--porcelain"), outcome: replied.outcome, commits: replied.commits,
    reply: replied.replySeq, recovered: !!replied.recovered, calls: requests.length - start,
  }, { parent: saved, changed: "contrast.ts", kept: "// Contrast for the green palette.\nexport const contrast = 7;", clean: "", outcome: "changed", commits: [last], reply: 2, recovered: false, calls: 4 });
  await find('[data-review-status] [aria-label="Refresh review"]').click();
  await find('[data-activity-assignment="1"]').click();
  const recover = find('[data-assignment-detail="1"] details:has([data-assignment-acknowledge])');
  await recover.locator("summary").waitFor();
  await capture("reply-missing", "The first commit is linked to the stopped writer while the second writer has already replied");
  await recover.locator("summary").click();
  await recover.locator("textarea").fill("I inspected the interrupted change and will review the request separately.");
  await recover.locator("[data-assignment-acknowledge]").click();
  const done = await until("Recover locally", v => v.assignments.every(a => a.state === "done"));
  await ui.act(id, { kind: "check" });
  const after = await view();
  verify("Inspection records no invented reply and leaves both approvals out of date", {
    attempts: done.assignments.map(a => a.attempts.length), replied: done.assignments.map(a => a.requests[0]?.replySeq),
    manual: done.assignments.find(a=>a.id===1)?.requests[0]?.outcome,
    recovered: done.assignments.filter(a => a.requests[0]?.recovered).map(a => a.id),
    states: after.items.map(i => i.approval.state), count: git(repo, "rev-list", "--count", tip + "..HEAD"),
    same: head() === last, calls: requests.length - start, leases: done.leases.length,
  }, { attempts: [1, 1], replied: [null,2], manual: "acknowledged", recovered: [], states: ["stale", "stale"], count: "2", same: true, calls: 4, leases: 0 });
  await recover.waitFor({ state: "hidden" });
  await capture("recovered", "Recovered evidence links the first request to its original commit");
}
