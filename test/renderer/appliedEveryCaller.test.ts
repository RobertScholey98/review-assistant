import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Lease } from "../../src/core/coordination/types";
import type { ChangeHistory, Impact } from "../../src/core/history/types";
import { fail, ok, type AgentSetup, type ItemId, type Result, type ReviewId, type ReviewView, type SessionActivity } from "../../src/core/types";
import type { Project } from "../../src/core/verification/projects";
import type { Api } from "../../src/renderer/api";
import type { Progress } from "../../src/renderer/progress/Changes";
import { drawn, partOf, propsOf, undrawn } from "./drawn";

/**
 * The callers of a write that `appliedCallers.test.ts` does not hold, each given the answer `applied`: the host made the
 * write and could not read what it changed to answer with it. Each clears up as after a success, says "Done, but the
 * review couldn't be read again" without a failure's heading or look, and reads again what the answer would have
 * brought. Each is also given a refusal, which it shows as a failure and clears nothing for.
 */
const review = "r_example1" as ReviewId;
const applied = fail("applied", "This was done, but the review couldn't be read afterwards. Read the review again to see how it stands.");
const refused = fail("invalid_action", "The review changed. Look at it before trying again.");
const TITLE = "Done, but the review couldn't be read again";
const LINE = `${TITLE}. ${applied.error.message}`;
const NEWS = { title: TITLE, detail: applied.error.message, tone: "info" };
const view = {
  review: { id: review, tip: "topic", settledAt: null }, project: { id: "p" }, ownership: "mine", agent: { provider: "codex", model: "gpt-5.1-codex", effort: "medium", access: "write" },
  git: { kind: "ok", tipSha: "a", mergeBase: "b" }, chains: [], itemChains: [], items: [], files: [], threads: [], sessions: [],
} as unknown as ReviewView;

type Props = Record<string, unknown>;
type Answer = Result<never>;
const press = (props: Props | undefined) => (props!["onClick"] as () => void)();
const alert = (tree: ReactNode) => propsOf(tree, (props) => props["role"] === "alert")?.["children"];
const status = (tree: ReactNode) => propsOf(tree, (props) => props["role"] === "status")?.["children"];
const marked = (tree: ReactNode, name: string) => propsOf(tree, (props) => name in props);
const turn = () => new Promise((done) => setTimeout(done, 5));
/**
 * Gives a part what it asks of the page it stands in: the document, and whether the window is wide. `drawn` has made
 * the window by the time it loads the part, so a part that needs these is loaded through here.
 */
async function inPage<T>(load: () => Promise<T>): Promise<T> {
  const page = window as unknown as { document: EventTarget & { hidden?: boolean }; matchMedia?: unknown };
  page.matchMedia = () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} });
  vi.stubGlobal("document", page.document);
  return load();
}

afterEach(undrawn);

describe("whether a run may act without asking", () => {
  const policy = { key: "k", run: "run-1", token: "t", enabled: false, paused: false };
  const toggle = async (answer: Answer) => {
    const refresh = vi.fn();
    const part = await drawn(() => import("../../src/renderer/planning/RunApprovals"), ({ RunApprovals }) =>
      RunApprovals({ api: { writerApprovals: async () => answer } as unknown as Api, review, policy: policy as never, refresh }) as ReactNode);
    press(marked(part.again(), "data-run-approval-toggle"));
    return { ...part, refresh };
  };

  it("says a change the host made and could not answer with was done, and reads the setting again", async () => {
    const { again, refresh } = await toggle(applied);
    await vi.waitFor(() => expect(status(again())).toBe(LINE));
    expect(alert(again())).toBeUndefined();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("shows a refusal as a failure", async () => {
    const { again } = await toggle(refused);
    await vi.waitFor(() => expect(alert(again())).toBe(refused.error.message));
    expect(status(again())).toBeUndefined();
  });
});

describe("the writer's settings", () => {
  const setup = { token: "t", blocked: null, retry: null } as unknown as AgentSetup;
  const saved = async (answer: Answer) => {
    const close = vi.fn();
    const refresh = vi.fn();
    const part = await drawn(() => import("../../src/renderer/planning/WriterSettings"), ({ WriterSettings }, showNotice) =>
      WriterSettings({ api: { changeAgent: async () => answer } as unknown as Api, view, setup, close, refresh, showNotice }) as ReactNode);
    press(marked(part.again(), "data-save-agent"));
    return { ...part, close, refresh };
  };

  it("closes over a change the host made and could not answer with, says so for the review, and reads it again", async () => {
    const { again, close, refresh, showNotice } = await saved(applied);
    await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    expect(showNotice).toHaveBeenCalledExactlyOnceWith({ review, ...NEWS });
    expect(alert(again())).toBeUndefined();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("stays open over a refusal, and shows why", async () => {
    const { again, close, showNotice } = await saved(refused);
    await vi.waitFor(() => expect(alert(again())).toBe(refused.error.message));
    expect(close).not.toHaveBeenCalled();
    expect(showNotice).not.toHaveBeenCalled();
  });
});

describe("the approvals a changed file may have touched", () => {
  const impact = {
    key: "k", token: "t", path: "src/lock.ts", since: "a", current: "b",
    groups: [{ reason: "Imports the lock", items: [{ id: "pencil" as ItemId, title: "The pencil" }], files: ["src/pencil.ts"] }],
  } as unknown as Impact;
  const decided = async (answer: Answer) => {
    const onSaved = vi.fn();
    const part = await drawn(() => import("../../src/renderer/history/Impacts"), ({ ImpactButton }, showNotice) =>
      ImpactButton({ api: { reassess: async () => answer }, impact, review, onSaved, showNotice }) as ReactNode);
    press(marked(part.again(), "data-impact"));
    press(marked(part.again(), "data-impact-apply"));
    return { ...part, onSaved, open: () => propsOf(part.again(), (props) => "onOpenChange" in props)!["open"] };
  };

  it("closes over a decision the host took and could not answer with, says so for the review, and has it read again", async () => {
    const { again, onSaved, showNotice, open } = await decided(applied);
    await vi.waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(showNotice).toHaveBeenCalledExactlyOnceWith({ review, ...NEWS });
    expect(open()).toBe(false);
    expect(alert(again())).toBeUndefined();
  });

  it("stays open over a refusal, and shows why", async () => {
    const { again, onSaved, showNotice, open } = await decided(refused);
    await vi.waitFor(() => expect(alert(again())).toBe(refused.error.message));
    expect(open()).toBe(true);
    expect(onSaved).not.toHaveBeenCalled();
    expect(showNotice).not.toHaveBeenCalled();
  });
});

describe("the release of a checkout a session may still hold", () => {
  const lease: Lease = { checkout: "/demo", holder: { kind: "operation", id: 7 }, reason: "A question", since: "2026-01-01T00:00:00.000Z", state: "unknown", session: review };
  const released = async (answer: Answer) => {
    const refresh = vi.fn();
    const nothing = vi.fn();
    const part = await drawn(() => import("../../src/renderer/progress/Checkout"), ({ CheckoutStatus }, showNotice) =>
      partOf(CheckoutStatus({ progress: { api: { coordinate: async () => answer }, review: view, refresh, activity: nothing, showNotice } as unknown as Progress, lease }) as ReactNode, (props) => "lease" in props));
    (propsOf(part.again(), (props) => props["type"] === "checkbox")!["onChange"] as (event: unknown) => void)({ target: { checked: true } });
    press(propsOf(part.again(), (props) => props["children"] === "Release checkout"));
    return { ...part, refresh };
  };

  it("says a release the host made and could not answer with for the review, and reads it again", async () => {
    const { again, refresh, showNotice } = await released(applied);
    await vi.waitFor(() => expect(showNotice).toHaveBeenCalledExactlyOnceWith({ review, ...NEWS }));
    await turn();
    expect(alert(again())).toBeUndefined();
    expect(refresh).toHaveBeenCalledTimes(1);
    // The box is as it was before the press, since the review that is read again decides whether it still stands.
    expect(propsOf(again(), (props) => props["type"] === "checkbox")!["checked"]).toBe(false);
  });

  it("shows a refusal as a failure, and raises no notice", async () => {
    const { again, showNotice } = await released(refused);
    await vi.waitFor(() => expect(alert(again())).toBe(refused.error.message));
    expect(showNotice).not.toHaveBeenCalled();
  });
});

describe("a project's setup", () => {
  const project = { id: "p", name: "Pencils", path: "/demo", environment: null, writerAccess: "auto" } as unknown as Project;
  const edited = async (answer: Result<Project>) => {
    const onSaved = vi.fn();
    const api = { saveProject: async () => answer, setupModel: async () => fail("unavailable", "No model."), cancelSetup: async () => ok(null) } as unknown as Api;
    const part = await drawn(() => import("../../src/renderer/Projects"), ({ ProjectSetup }, showNotice) => {
      const button = ProjectSetup({ api, project, onSaved, showNotice }) as ReactNode;
      return { button, editor: partOf(button, (props) => "saved" in props && "back" in props) };
    });
    press(marked(part.again()!.button, "data-project-settings"));
    press(marked(part.again()!.editor, "data-project-save"));
    return { ...part, onSaved, editor: () => part.again()!.editor };
  };

  it("closes over a setup the host saved and could not answer with, says so, and has the projects read again", async () => {
    const { onSaved, showNotice, editor } = await edited(applied);
    await vi.waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    // For the window: a project belongs to no one review.
    expect(showNotice).toHaveBeenCalledExactlyOnceWith(NEWS);
    expect(editor()).toBeUndefined();
  });

  it("stays open over a refusal, and shows why", async () => {
    const { onSaved, showNotice, editor } = await edited(refused);
    await vi.waitFor(() => expect(alert(editor())).toBe(refused.error.message));
    expect(onSaved).not.toHaveBeenCalled();
    expect(showNotice).not.toHaveBeenCalled();
  });
});

describe("the writer's work in Writer details", () => {
  const assignment = { id: 3, review, round: 1, checkout: "/demo", branch: "topic", state: "working", grouping: "One file", head: "a", versions: {}, sentHead: "a", problem: null, guidance: null, fresh: false, createdAt: "2026-01-01T00:00:00.000Z", endedAt: null, requests: [], attempts: [], expected: "e3" };
  const shown = { ...view, items: [{ id: "pencil" }], coordination: { leases: [], assignments: [assignment], writers: {} }, attention: [] } as unknown as ReviewView;
  const acted = async (answer: Answer) => {
    const refresh = vi.fn();
    const nothing = vi.fn();
    const part = await drawn(() => import("../../src/renderer/progress/Activity"), ({ Activity }) =>
      Activity({ progress: { api: { coordinate: async () => answer }, review: shown, refresh, activity: nothing, item: nothing, chain: nothing, file: nothing, overview: nothing, journal: { effects: [], events: [] } } as unknown as Progress, selected: { kind: "assignment", id: 3 }, turn: 0 }) as ReactNode);
    // The page hands this to the assignment it shows, whose buttons call it.
    (propsOf(part.again(), (props) => "submit" in props)!["submit"] as (action: unknown) => void)({ kind: "check", assignment: 3 });
    return { ...part, refresh, details: () => propsOf(part.again(), (props) => props["aria-label"] === "Writer details")!["children"] as ReactNode };
  };

  it("says a change the host made and could not answer with was done, and reads the review again", async () => {
    const { details, refresh } = await acted(applied);
    await vi.waitFor(() => expect(status(details())).toBe(LINE));
    expect(alert(details())).toBeUndefined();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("shows a refusal as a failure", async () => {
    const { details } = await acted(refused);
    await vi.waitFor(() => expect(alert(details())).toBe(refused.error.message));
    expect(status(details())).toBeUndefined();
  });
});

describe("the independent check of the guide", () => {
  const run = { id: "run-1", at: "2026-01-01T00:00:00.000Z", tip: "a".repeat(40), model: "sonnet", stage: "comparison", state: "running", starts: 1, disagreed: [] };
  const stopped = async (answer: Answer) => {
    let over = false;
    const call = vi.fn(async (_id: ReviewId, action: { kind: string }) => {
      if (action.kind !== "status") {
        over = true;
        return answer;
      }
      return ok({ run: over && answer === applied ? { ...run, state: "stopped" } : run });
    });
    const part = await drawn(() => import("../../src/renderer/progress/AdvisoryPanel"), ({ AdvisoryPanel }) =>
      AdvisoryPanel({ review: { ...view, advisoryAvailable: true } as unknown as ReviewView, call: call as never, onFile: vi.fn() }) as ReactNode);
    const stop = () => propsOf(part.again(), (props) => props["variant"] === "outline" && props["disabled"] === false && typeof props["onClick"] === "function");
    await vi.waitFor(() => expect(stop()).toBeDefined());
    press(stop());
    return { ...part, call, state: () => propsOf(part.again(), (props) => "data-assessment-state" in props)?.["data-assessment-state"] };
  };

  it("says a stop the host made and could not answer with was done, and reads the run again", async () => {
    const { again, call, state, leave } = await stopped(applied);
    await vi.waitFor(() => expect(state()).toBe("stopped"));
    expect(propsOf(again(), (props) => props["role"] === "status" && props["children"] === LINE)).toBeDefined();
    expect(alert(again())).toBeUndefined();
    expect(call.mock.calls.map(([, action]) => action.kind)).toEqual(["status", "stop", "status"]);
    leave();
  });

  it("shows a refusal as a failure", async () => {
    const { again, leave } = await stopped(refused);
    await vi.waitFor(() => expect(propsOf(again(), (props) => props["role"] === "alert")).toBeDefined());
    expect(propsOf(again(), (props) => props["children"] === refused.error.message)).toBeDefined();
    expect(propsOf(again(), (props) => props["children"] === LINE)).toBeUndefined();
    leave();
  });
});

describe("a session's controls", () => {
  const live = {
    thread: { status: "running", model: "gpt-5.1-codex", providerInstanceId: "codex", pendingRequestCount: 0 }, messages: [], error: null,
    session: { activeRun: "run-1", runs: [{ id: "run-1", status: "running" }], requests: [], events: [], agent: { provider: "codex", model: "gpt-5.1-codex", effort: "medium", access: "write" } },
  } as unknown as SessionActivity;
  const interrupted = async (answer: Answer) => {
    const session = vi.fn(async () => ok(live));
    // One object for every drawing: the panel reads the session again for another.
    const api = { session, control: async () => answer } as unknown as Api;
    const part = await drawn(() => inPage(() => import("../../src/renderer/SessionActivity")), ({ SessionPanel }) =>
      SessionPanel({ api, review, target: "s1", title: "The writer" }) as ReactNode, { follow: true });
    const stop = () => marked(part.again(), "data-session-interrupt");
    await vi.waitFor(() => expect(stop()?.["disabled"]).toBe(false));
    press(stop());
    return { ...part, session, stop };
  };

  it("says a stop the host made and could not answer with was done, offers it no more, and reads the session again", async () => {
    const { again, session, stop, leave } = await interrupted(applied);
    await vi.waitFor(() => expect(propsOf(again(), (props) => props["children"] === LINE)).toBeDefined());
    expect(alert(again())).toBeUndefined();
    // The run was stopped, so nothing offers to stop it again, whatever the session still says of it.
    expect(stop()).toBeUndefined();
    await vi.waitFor(() => expect(session).toHaveBeenCalledTimes(2));
    leave();
  });

  it("shows a refusal as a failure, and still offers the stop", async () => {
    const { again, stop, leave } = await interrupted(refused);
    await vi.waitFor(() => expect(alert(again())).toBe(refused.error.message));
    await vi.waitFor(() => expect(stop()?.["disabled"]).toBe(false));
    expect(propsOf(again(), (props) => props["children"] === LINE)).toBeUndefined();
    leave();
  });
});

describe("the undo of a commit from a file's history", () => {
  const path = "src/interval.ts";
  const history = {
    path, base: "base", head: "current", selected: "fix", from: "fix", to: "approved", reverse: true, revert: { token: "checked" },
    points: [{ sha: "current", kind: "block", at: "today" }, { sha: "approved", kind: "item", item: "pencil" as ItemId, at: "yesterday" }],
    commits: [{ sha: "fix", author: "Demo", origin: "fix", paths: [path], chains: [], subject: "Update interval" }],
    files: [{ path, from: null, status: "modified", added: 1, removed: 1, binary: false }],
    diff: { path, from: "fix", to: "approved", text: "@@ -1 +1 @@\n-60\n+120" },
  } as unknown as ChangeHistory;
  const undone = async (answer: Answer) => {
    const onSaved = vi.fn();
    const onClose = vi.fn();
    const read = vi.fn(async () => ok(history));
    const part = await drawn(() => inPage(() => import("../../src/renderer/history/History")), ({ HistoryDialog }) =>
      partOf(HistoryDialog({ api: { history: read, revert: async () => answer } as never, review, path, commit: "fix", onSaved, onClose }) as ReactNode, (props) => "onClose" in props), { follow: true });
    // The user turns the commit round, which is what previews its undo.
    await vi.waitFor(() => expect(propsOf(part.again(), (props) => "select" in props)).toBeDefined());
    (propsOf(part.again(), (props) => "select" in props)!["select"] as (query: unknown) => void)({ path, commit: "fix", reverse: true });
    await vi.waitFor(() => expect(marked(part.again(), "data-history-revert")).toBeDefined());
    press(marked(part.again(), "data-history-revert"));
    return { ...part, onSaved, onClose, read };
  };

  it("stays open to say the host made it and could not answer with it, tells the review, and reads the history again", async () => {
    const { again, onSaved, onClose, read, leave } = await undone(applied);
    await vi.waitFor(() => expect(marked(again(), "data-history-made")?.["children"]).toBe(LINE));
    // No commit to name, so the review is told of a change and reads itself again.
    expect(onSaved).toHaveBeenCalledExactlyOnceWith(null);
    expect(onClose).not.toHaveBeenCalled();
    expect(alert(again())).toBeUndefined();
    // The history is read without the preview, so nothing offers the same undo twice.
    await vi.waitFor(() => expect(read).toHaveBeenLastCalledWith(review, { path, since: undefined, full: false }));
    leave();
  });

  it("shows a refusal as a failure, and tells the review nothing", async () => {
    const { again, onSaved, leave } = await undone(refused);
    await vi.waitFor(() => expect(alert(again())).toBe(refused.error.message));
    expect(onSaved).not.toHaveBeenCalled();
    expect(marked(again(), "data-history-made")).toBeUndefined();
    leave();
  });
});

describe("a decision on a gap in a file", () => {
  const path = "src/lock.ts";
  const shown = {
    ...view, git: { kind: "ok", baseSha: "base", mergeBase: "base", tipSha: "tip" },
    files: [{ path, from: null, fingerprint: "f1", items: [], gap: { blocks: [0], token: "g1" }, coverage: { approved: false, selection: [], changed: false } }],
  } as unknown as ReviewView;
  const decide = async (answer: Answer) => {
    const onSaved = vi.fn();
    const act = vi.fn(async () => answer);
    const api = { act, diff: async () => ok({ path, text: "@@ -1 +1 @@\n-old\n+new\n", from: "main", to: "topic", revision: "tip", fingerprint: "f1" }) } as unknown as Api;
    const [{ NO_TABS, openTab }, { GapDrafts }] = await Promise.all([import("../../src/renderer/viewerTabs"), import("../../src/renderer/inspection/gapDrafts")]);
    const tabs = openTab(NO_TABS, { kind: "diff", path, thread: null, item: null });
    const gapDrafts = new GapDrafts();
    const part = await drawn(() => import("../../src/renderer/Viewer"), ({ Viewer }, showNotice) =>
      Viewer({
        api, review: shown, item: null, tabs, onTabs: vi.fn(), stacked: true, width: 540, onWidth: vi.fn(), onSaved, showNotice,
        positions: { current: new Map() }, gapDrafts, diff: { layout: "unified", wrap: false }, onDiffPrefs: vi.fn(),
      }) as ReactNode, { follow: true });
    // The file's own part draws the decision, and hands what the user chose to this.
    const direct = () => propsOf(part.again(), (props) => props["direct"] !== undefined)?.["direct"] as { save(action: unknown): Promise<void> } | undefined;
    await vi.waitFor(() => expect(direct()).toBeDefined());
    return { ...part, onSaved, act, saved: direct()!.save({ kind: "treatment", path, token: "g1", treatment: "inspected" }) };
  };

  it("says a decision the host recorded and could not answer with for the review, and has it read again", async () => {
    const { saved, onSaved, showNotice, leave } = await decide(applied);
    // Nothing is thrown, so the part that asked clears its draft as after any decision.
    await expect(saved).resolves.toBeUndefined();
    expect(showNotice).toHaveBeenCalledExactlyOnceWith({ review, ...NEWS });
    expect(onSaved).toHaveBeenCalledTimes(1);
    leave();
  });

  it("gives the part that asked a refusal to show, and reads nothing again", async () => {
    const { saved, onSaved, showNotice, leave } = await decide(refused);
    await expect(saved).rejects.toThrow(refused.error.message);
    expect(showNotice).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
    leave();
  });
});

describe("a commit of a file edited in the viewer", () => {
  const path = "src/names.ts";
  const committed = async (answer: Answer) => {
    const onSaved = vi.fn();
    const onConflict = vi.fn();
    const saveSource = vi.fn(async () => answer);
    const api = { saveSource, source: async () => ok({ text: "export const A = 1;\n", revision: "rev-1", tip: "abc1234" }), diff: async () => refused };
    const part = await drawn(() => import("../../src/renderer/inspection/WorkingCopy"), ({ WorkingCopy, draftsOf }, showNotice) => ({
      tree: WorkingCopy({ id: review, path, api: api as never, fingerprint: "f1", line: 1, wrap: true, onClose: () => {}, onSaved, onConflict, showNotice }) as ReactNode,
      drafts: draftsOf(review),
    }));
    // The source has been read once the editor holds it.
    await vi.waitFor(() => expect(propsOf(part.again()!.tree, (props) => "onChange" in props && "large" in props)).toBeDefined());
    (propsOf(part.again()!.tree, (props) => "onChange" in props && "large" in props)!["onChange"] as (value: string) => void)("export const A = 2;\n");
    await vi.waitFor(() => expect(marked(part.again()!.tree, "data-preview-source")?.["disabled"]).toBe(false));
    press(marked(part.again()!.tree, "data-preview-source"));
    expect(part.again()!.drafts.get(path)?.value).toBe("export const A = 2;\n");
    press(marked(part.again()!.tree, "data-commit-source"));
    await vi.waitFor(() => expect(saveSource).toHaveBeenCalledTimes(1));
    await turn();
    return { ...part, onSaved, onConflict, saveSource };
  };

  it("drops the draft of a commit the host made and could not answer with, says so, and has the viewer read the file again", async () => {
    const { again, onSaved, showNotice, saveSource } = await committed(applied);
    expect(saveSource).toHaveBeenCalledExactlyOnceWith(review, path, "rev-1", "export const A = 2;\n", "Update names.ts");
    expect(again()!.drafts.get(path)).toBeUndefined();
    expect(showNotice).toHaveBeenCalledExactlyOnceWith({ ...NEWS, review });
    // No commit to name, so the viewer reads what is there.
    expect(onSaved).toHaveBeenCalledExactlyOnceWith(null);
    expect(alert(again()!.tree)).toBeUndefined();
  });

  it("keeps the draft of a commit the host refused, and says why beside it", async () => {
    const { again, onSaved, onConflict, showNotice } = await committed(refused);
    expect(again()!.drafts.get(path)?.value).toBe("export const A = 2;\n");
    expect(onSaved).not.toHaveBeenCalled();
    expect(showNotice).not.toHaveBeenCalled();
    expect(onConflict).toHaveBeenCalledTimes(1);
    expect(alert(again()!.tree)).toEqual([refused.error.message, " Your draft is still here."]);
  });
});

describe("the start of a new review", () => {
  const plan = { token: "plan-1", title: "topic into main", chapters: [{ key: "c1", title: "Names", files: ["src/names.ts"] }], questions: [], base: { sha: "b".repeat(40) }, tip: { sha: "a".repeat(40) } };
  const started = async (answer: Answer) => {
    const onStarted = vi.fn();
    const onOpenChange = vi.fn();
    const createPlan = vi.fn(async () => answer);
    const api = { createPlan, repo: async () => ok({ current: "topic", defaultBase: "main", branches: ["main", "topic"], writerAccess: "ask" }) };
    const part = await drawn(async () => {
      // The writer and the plan are read by two hooks of their own, which are not what this is about.
      vi.doMock("../../src/renderer/planning/useInspection", () => ({
        useWriter: () => ({ agent: { provider: "codex", model: "gpt-5.1-codex", effort: "medium" }, choose: () => {}, loading: false }),
        useInspection: () => ({ inspection: { kind: "ready", plan }, refresh: () => {} }),
      }));
      return import("../../src/renderer/NewReview");
    }, ({ NewReviewDialog }, showNotice) =>
      NewReviewDialog({ api: api as unknown as Api, open: true, onOpenChange, onStarted, showNotice, initialPath: "/work/repo" }) as ReactNode);
    const title = () => marked(part.again(), "data-review-title-field")!;
    (title()["onChange"] as (event: unknown) => void)({ target: { value: "Names, again" } });
    // The folder is read a moment after it is named.
    await vi.waitFor(() => expect(marked(part.again(), "data-new-review-start")?.["disabled"]).toBe(false), { timeout: 3000 });
    press(marked(part.again(), "data-new-review-start"));
    await vi.waitFor(() => expect(createPlan).toHaveBeenCalledTimes(1));
    await turn();
    return { ...part, onStarted, onOpenChange, title };
  };

  it("closes and empties the form for a review the host started and could not answer with, says so, and has the list read again", async () => {
    const { again, onStarted, onOpenChange, showNotice, title } = await started(applied);
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
    expect(title()["value"]).toBe("");
    expect(showNotice).toHaveBeenCalledExactlyOnceWith(NEWS);
    // No review to open, so the caller reads the list, where the new one is.
    expect(onStarted).toHaveBeenCalledExactlyOnceWith(null);
    expect(marked(again(), "data-new-review-error")).toBeUndefined();
  });

  it("keeps the form of a review the host refused to start, and says why in it", async () => {
    const { again, onStarted, onOpenChange, showNotice, title } = await started(refused);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(title()["value"]).toBe("Names, again");
    expect(showNotice).not.toHaveBeenCalled();
    expect(onStarted).not.toHaveBeenCalled();
    expect(marked(again(), "data-new-review-error")?.["heading"]).toBe("The review didn't start");
  });
});

describe("a message in the chat beside a review", () => {
  const sent = async (answer: Answer) => {
    const refresh = vi.fn();
    const chat = vi.fn(async () => answer);
    const nothing = () => {};
    const part = await drawn(() => import("../../src/renderer/chat/ChatPane"), ({ ChatPane }, showNotice) => {
      // The last message had no reply, which is what offers Retry. Any message takes the same way to the host.
      const turn = { n: 1, key: "k", parts: [{ text: "Why a lock?" }], state: { kind: "failed", error: "It stopped." } };
      return ChatPane({
        api: { chat }, review: { ...view, chats: [{ item: null, turns: [turn] }] }, item: null, memory: { fields: {}, patch: nothing }, handle: { current: null }, open: true,
        width: 400, resize: nothing, show: nothing, refresh, read: nothing, file: nothing, comment: nothing, activity: nothing, act: nothing, showNotice,
      } as unknown as Parameters<typeof ChatPane>[0]) as ReactNode;
    });
    press(propsOf(part.again(), (props) => props["children"] === "Retry"));
    await vi.waitFor(() => expect(chat).toHaveBeenCalledTimes(1));
    await turn();
    return { ...part, refresh };
  };

  it("says a message the host took and could not answer with was taken, and reads the conversation again", async () => {
    const { again, refresh, showNotice } = await sent(applied);
    expect(showNotice).toHaveBeenCalledExactlyOnceWith({ ...NEWS, review });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(alert(again())).toBeUndefined();
  });

  it("says why beside the box for a message the host refused, and reads nothing again", async () => {
    const { again, refresh, showNotice } = await sent(refused);
    expect(showNotice).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    expect((alert(again()) as unknown[])[0]).toBe(refused.error.message);
  });
});

describe("a Learn explanation", () => {
  const doc = { n: 3, current: null, questions: [], revisions: [], suggestions: { kind: "failed", error: "The session stopped." }, source: null, stale: false, canUndo: false };
  const learning = { ...view, learning: [doc] } as unknown as ReviewView;
  const start = { about: { kind: "item", item: "i1" as ItemId }, seen: {} };

  const asked = async (answer: Answer) => {
    const refresh = vi.fn();
    // A read carries no action, and the one write does.
    const learn = vi.fn(async (_id: unknown, _n: unknown, action?: unknown) => (action ? answer : ok(doc)));
    const part = await drawn(() => inPage(() => import("../../src/renderer/learning/Document")), ({ Document }) =>
      Document({ api: { learn } as unknown as Api, review: learning, refresh, target: 3 as never, close: () => {} }) as ReactNode);
    await vi.waitFor(() => expect(learn).toHaveBeenCalledTimes(1));
    press(propsOf(part.again(), (props) => props["children"] === "Retry suggestions"));
    await vi.waitFor(() => expect(learn.mock.calls.some((call) => call[2])).toBe(true));
    await turn();
    return { ...part, refresh, learn };
  };

  it("says a change the host made and could not answer with was done, and reads the explanation and the review again", async () => {
    const { again, refresh, learn } = await asked(applied);
    expect(marked(again(), "data-learn-made")?.["children"]).toBe(LINE);
    expect(alert(again())).toBeUndefined();
    expect(refresh).toHaveBeenCalledTimes(1);
    // The read at opening, the write, and the read that stands in for the write's answer.
    expect(learn.mock.calls.map((call) => call[2])).toEqual([undefined, { kind: "suggest" }, undefined]);
  });

  it("says why for a change the host refused, and reads nothing again", async () => {
    const { again, refresh, learn } = await asked(refused);
    expect((alert(again()) as unknown[])[0]).toBe(refused.error.message);
    expect(marked(again(), "data-learn-made")).toBeUndefined();
    expect(refresh).not.toHaveBeenCalled();
    expect(learn.mock.calls.map((call) => call[2])).toEqual([undefined, { kind: "suggest" }]);
  });

  const opened = async (answer: Answer) => {
    const part = await drawn(() => inPage(() => import("../../src/renderer/learning/Document")), ({ Document }) =>
      Document({ api: {} as Api, review: view, refresh: () => {}, target: start as never, start: Promise.resolve(answer), close: () => {} }) as ReactNode);
    await turn();
    return part;
  };

  it("says an explanation the host opened and could not answer with was opened, and shows no failure", async () => {
    const { again } = await opened(applied);
    expect(marked(again(), "data-learn-made")?.["children"]).toBe(LINE);
    expect(alert(again())).toBeUndefined();
  });

  it("says why for an explanation the host refused to open", async () => {
    const { again } = await opened(refused);
    expect((alert(again()) as unknown[])[0]).toBe(refused.error.message);
    expect(marked(again(), "data-learn-made")).toBeUndefined();
  });

  const begun = async (answer: Answer) => {
    const refresh = vi.fn();
    const openLearn = vi.fn(async () => answer);
    const part = await drawn(() => inPage(() => import("../../src/renderer/learning/Learning")), ({ useLearning }) =>
      useLearning({ api: { openLearn } as unknown as Api, review: view, refresh }).tools);
    part.send.open(start as never);
    await vi.waitFor(() => expect(openLearn).toHaveBeenCalledExactlyOnceWith(review, start));
    await turn();
    return refresh;
  };

  it("reads the review again for an explanation the host opened and could not answer with, so the library lists it", async () => {
    expect(await begun(applied)).toHaveBeenCalledTimes(1);
  });

  it("reads nothing again for an explanation the host refused to open", async () => {
    expect(await begun(refused)).not.toHaveBeenCalled();
  });
});

describe("the app's own window", () => {
  const listing = { id: review, title: "Names", projectName: "p", base: "main", tip: "topic", activeAt: "2026-01-01T00:00:00.000Z", settledAt: "2026-01-02T00:00:00.000Z" };
  const old = { ...listing, id: "v1-names", path: "/work/old" };
  /** The window as it opens, on the list of reviews. Whatever it asks of the host that the test does not answer stays unanswered. */
  const shell = async (given: Record<string, unknown>) => {
    const home = vi.fn(async () => ok({ reviews: [listing], legacy: { reviews: [old] } }));
    const held: Record<string, unknown> = { prefs: async () => ok({ panes: {}, settings: {} }), home, ...given };
    const api = new Proxy(held, { get: (all, name: string) => all[name] ?? (() => new Promise(() => {})) }) as unknown as Api;
    const part = await drawn(async () => {
      const page = window as unknown as { document: object; matchMedia?: unknown };
      page.matchMedia = () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} });
      vi.stubGlobal("document", Object.assign(page.document, { documentElement: { dataset: {}, style: { setProperty: () => {} }, classList: { toggle: () => {}, add: () => {}, remove: () => {} } }, querySelector: () => null, querySelectorAll: () => [], body: {} }));
      return import("../../src/renderer/App");
    }, ({ App }) => {
      const app = App({ api }) as ReactNode;
      const inner = propsOf(app, (props) => "savePrefs" in props);
      return inner && { inner, window: partOf(app, (props) => "savePrefs" in props) };
      // The window is first drawn once the settings have come, so its effects run in a later drawing than the first.
    }, { follow: true });
    const list = () => propsOf(part.again()!.window, (props) => "onBringBack" in props)!;
    const notice = () => propsOf(part.again()!.window, (props) => "notice" in props && "current" in props)?.["notice"];
    return { ...part, home, list, notice };
  };
  const listed = async (given: Record<string, unknown>) => {
    const page = await shell(given);
    await vi.waitFor(() => expect(page.list()["reviews"]).toEqual([listing]));
    return page;
  };

  it("says a review the host brought back and could not answer with was brought back, and reads the list again", async () => {
    const act = vi.fn(async () => applied);
    const { list, notice, home } = await listed({ act });
    (list()["onBringBack"] as (r: unknown) => void)(listing);
    await vi.waitFor(() => expect(home).toHaveBeenCalledTimes(2));
    expect(act).toHaveBeenCalledExactlyOnceWith(review, { kind: "settle", settled: false });
    expect(notice()).toEqual(NEWS);
  });

  it("says why for a review the host refused to bring back, and leaves the list as it read it", async () => {
    const act = vi.fn(async () => refused);
    const { list, notice, home } = await listed({ act });
    (list()["onBringBack"] as (r: unknown) => void)(listing);
    await vi.waitFor(() => expect(notice()).toEqual({ title: "Couldn't bring the review back", detail: refused.error.message }));
    await turn();
    expect(home).toHaveBeenCalledTimes(1);
  });

  it("says a v1 review the host settled and could not answer with was settled, and reads the list again", async () => {
    const settleV1 = vi.fn(async () => applied);
    const { list, notice, home } = await listed({ settleV1 });
    await (list()["legacy"] as { settle(id: string): Promise<void> }).settle(old.id);
    await vi.waitFor(() => expect(home).toHaveBeenCalledTimes(2));
    expect(settleV1).toHaveBeenCalledExactlyOnceWith(old.id);
    expect(notice()).toEqual(NEWS);
  });

  it("says why for a v1 review the host refused to settle, and leaves the list as it read it", async () => {
    const { list, notice, home } = await listed({ settleV1: async () => refused });
    await (list()["legacy"] as { settle(id: string): Promise<void> }).settle(old.id);
    expect(notice()).toEqual({ title: "Couldn’t settle the v1 review", detail: refused.error.message });
    await turn();
    expect(home).toHaveBeenCalledTimes(1);
  });

  type Save = (patch: unknown) => Promise<boolean>;
  const insights = [{ id: "i1", text: "Prefers short summaries." }];

  it("counts a setting the host saved and could not answer with as saved, and reads what was remembered again", async () => {
    // What is remembered is merged by the host, so only a read says how it stands.
    const prefs = vi.fn().mockResolvedValueOnce(ok({ panes: {}, settings: {} })).mockResolvedValue(ok({ panes: {}, settings: { insights } }));
    const setPrefs = vi.fn(async () => applied);
    const { send, again } = await shell({ prefs, setPrefs });
    expect(await (send.inner["savePrefs"] as Save)({ settings: { insights } })).toBe(true);
    expect(setPrefs).toHaveBeenCalledExactlyOnceWith({ settings: { insights }, previousInsights: [] });
    expect(prefs).toHaveBeenCalledTimes(2);
    expect((again()!.inner["prefs"] as { settings: unknown }).settings).toMatchObject({ insights });
    // A plain choice is held as chosen already, and nothing of it is the host's to give back.
    expect(await (again()!.inner["savePrefs"] as Save)({ settings: { textSize: "large" } })).toBe(true);
    expect(prefs).toHaveBeenCalledTimes(2);
    expect((again()!.inner["prefs"] as { settings: unknown }).settings).toMatchObject({ insights, textSize: "large" });
  });

  it("counts a setting the host refused as not saved", async () => {
    const { send } = await shell({ setPrefs: async () => refused });
    expect(await (send.inner["savePrefs"] as Save)({ settings: { textSize: "large" } })).toBe(false);
  });
});
