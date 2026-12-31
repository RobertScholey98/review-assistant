import type { ReactElement, ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RequestPart } from "../../src/core/requests/types";
import type { Topic } from "../../src/core/requests/topics";
import { fail, ok, type ChainN, type ListedChain, type Result, type ReviewId, type ReviewSummary, type ReviewView } from "../../src/core/types";
import type { Completion, VerificationAction } from "../../src/core/verification/types";
import type { Api } from "../../src/renderer/api";
import { converse, type Context } from "../../src/renderer/feedback/conversation";
import type { Progress } from "../../src/renderer/progress/Changes";
import { drawn, propsOf, undrawn } from "./drawn";

/**
 * Each part of the page that makes a write, given the answer `applied`: the write was made, and the host could not read
 * what it changed to answer with it. The part counts the write as made, clears up as after a success, says so without a
 * failure's heading or look, and reads again.
 */
const review = "r_example1" as ReviewId;
const applied = fail("applied", "This was done, but the review couldn't be read afterwards. Read the review again to see how it stands.");
const refused = fail("invalid_action", "The review changed. Look at it before trying again.");
const TITLE = "Done, but the review couldn't be read again";
const LINE = `${TITLE}. ${applied.error.message}`;
const NEWS = { title: TITLE, detail: applied.error.message, tone: "info" };
const view = {
  review: { id: review, tip: "topic", settledAt: null }, project: { id: "p" }, rounds: { open: [{ chain: 1, item: null, words: "Fix the lock." }], underway: [] }, tipCheckout: "/demo",
  git: { kind: "ok", tipSha: "a", mergeBase: "b" }, batchToken: "batch", requestBasis: "basis", chains: [], itemChains: [], items: [],
  files: [], threads: [], sync: { round: null }, tighten: null, completedAt: null, service: null, ownership: "mine",
} as unknown as ReviewView;

type Props = Record<string, unknown>;
const press = (props: Props | undefined) => (props!["onClick"] as () => void)();
const alert = (tree: ReactNode) => propsOf(tree, (props) => props["role"] === "alert");
const status = (tree: ReactNode) => propsOf(tree, (props) => props["role"] === "status")?.["children"];
const labelled = (tree: ReactNode, label: string) => propsOf(tree, (props) => props["children"] === label);
const turn = () => new Promise((done) => setTimeout(done, 5));

afterEach(undrawn);

describe("the pending requests in the progress dialog", () => {
  const pending = async (act: Api["act"]) => {
    const refresh = vi.fn();
    const part = await drawn(() => import("../../src/renderer/progress/Conversations"), ({ Pending }, showNotice) =>
      Pending({ progress: { api: { view: async () => ok(view), act }, review: view, refresh, showNotice } as unknown as Progress, compact: true }) as ReactNode);
    return { ...part, refresh, button: () => propsOf(part.again(), (props) => "data-status-send" in props) };
  };

  it("counts a batch the host sent and could not answer with as sent, and does not offer it again", async () => {
    const act = vi.fn<Api["act"]>(async () => applied);
    const { button, again, showNotice, refresh } = await pending(act);
    press(button());
    await vi.waitFor(() => expect(status(again())).toBe(LINE));
    expect(alert(again())).toBeUndefined();
    expect(refresh).toHaveBeenCalledTimes(1);
    // The dialog says it while it is open.
    expect(showNotice).not.toHaveBeenCalled();
    expect(button()!["disabled"]).toBe(true);
    press(button());
    await turn();
    expect(act).toHaveBeenCalledTimes(1);
  });

  it("says so as news for the review once the dialog has gone", async () => {
    const { button, showNotice, leave } = await pending(async () => applied);
    press(button());
    leave();
    await vi.waitFor(() => expect(showNotice).toHaveBeenCalledExactlyOnceWith({ review, ...NEWS }));
  });

  it("offers a batch the host refused again", async () => {
    const act = vi.fn<Api["act"]>(async () => refused);
    const { button, again } = await pending(act);
    press(button());
    await vi.waitFor(() => expect(alert(again())?.["children"]).toBe(refused.error.message));
    expect(button()!["disabled"]).toBe(false);
  });
});

describe("the questions before a review is archived or deleted", () => {
  const summary = { id: review, title: "Pencils", tip: "topic" } as unknown as ReviewSummary;
  const asked = async (which: "settle" | "delete", answer: Result<never>) => {
    const done = vi.fn();
    const onClose = vi.fn();
    const api = { view: async () => ok(view), act: async () => answer, deleteReview: async () => answer } as unknown as Api;
    const part = await drawn(() => import("../../src/renderer/SettleReview"), ({ SettleDialog, DeleteDialog }, showNotice) => {
      const tree = which === "settle" ? SettleDialog({ api, review: summary, onClose, onSettled: done, showNotice })
        : DeleteDialog({ api, review: summary, onClose, onDeleted: done, showNotice });
      // Archive waits for the review's threads to be read.
      return propsOf(tree, (props) => `data-${which}-confirm` in props)?.["disabled"] ? undefined : (tree as ReactNode);
    });
    press(propsOf(part.again(), (props) => `data-${which}-confirm` in props));
    return { ...part, done, onClose, failure: () => propsOf(part.again(), (props) => `data-${which}-error` in props) };
  };

  for (const which of ["settle", "delete"] as const) {
    it(`closes and tells the list for a review the host did ${which} and could not answer with`, async () => {
      const { done, onClose, showNotice, failure } = await asked(which, applied);
      await vi.waitFor(() => expect(done).toHaveBeenCalledExactlyOnceWith(review));
      expect(onClose).toHaveBeenCalledTimes(1);
      // For the window, since the list may be all that is on it.
      expect(showNotice).toHaveBeenCalledExactlyOnceWith(NEWS);
      expect(failure()).toBeUndefined();
    });

    it(`stays open over a refusal to ${which}`, async () => {
      const { done, onClose, showNotice, failure } = await asked(which, refused);
      await vi.waitFor(() => expect(failure()).toBeDefined());
      expect(done).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
      expect(showNotice).not.toHaveBeenCalled();
    });
  }
});

describe("the controls of one request", () => {
  const part = {
    key: "c1.1", chain: 1, seq: 1, version: 1, origin: "reviewer", state: "open", label: "Fix the lock.", quote: "Fix the lock.", targets: [], parents: [],
    previous: null, last: "", at: "2026-01-01T00:00:00.000Z", delivery: "done", assignment: null, batch: null, expected: "e1",
  } as unknown as RequestPart;
  const controls = async (act: Api["act"], notices: boolean) => {
    const refresh = vi.fn();
    const nothing = vi.fn();
    const drawing = await drawn(() => import("../../src/renderer/progress/PartControls"), ({ PartControls }, showNotice) =>
      PartControls({
        progress: { api: { act } as unknown as Api, review: view, refresh, item: nothing, chain: nothing, activity: nothing, showNotice: notices ? showNotice : undefined },
        part, parts: [part],
      }) as ReactNode);
    return { ...drawing, refresh };
  };
  const followUp = (tree: ReactNode) => propsOf(tree, (props) => "data-part-follow" in props);
  const words = (tree: ReactNode) => propsOf(tree, (props) => props["aria-label"] === "Follow-up request");

  it("drops the follow-up the host added and could not answer with, and reads again", async () => {
    const act = vi.fn<Api["act"]>(async () => applied);
    const { again, showNotice, refresh } = await controls(act, true);
    press(followUp(again()));
    (words(again())!["onChange"] as (event: unknown) => void)({ target: { value: "Check the unlock too." } });
    expect(words(again())!["value"]).toBe("Check the unlock too.");
    press(labelled(again(), "Add to pending"));
    await vi.waitFor(() => expect(showNotice).toHaveBeenCalledExactlyOnceWith({ review, ...NEWS }));
    expect(act.mock.calls[0]![1]).toMatchObject({ kind: "part", action: "follow_up", text: "Check the unlock too." });
    expect(refresh).toHaveBeenCalledTimes(1);
    // The box has closed, and nothing reads as a failure.
    expect(alert(again())).toBeUndefined();
    expect(words(again())).toBeUndefined();
    press(followUp(again()));
    expect(words(again())!["value"]).toBe("");
  });

  it("says so in its own line where it has no notices to raise", async () => {
    const { again, refresh } = await controls(async () => applied, false);
    press(propsOf(again(), (props) => "data-part-resolve" in props));
    press(propsOf(again(), (props) => "data-part-confirm" in props));
    await vi.waitFor(() => expect(status(again())).toBe(LINE));
    expect(alert(again())).toBeUndefined();
    expect(propsOf(again(), (props) => "data-part-resolve" in props)).toBeDefined();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("keeps the follow-up the host refused", async () => {
    const { again, showNotice, refresh } = await controls(async () => refused, true);
    press(followUp(again()));
    (words(again())!["onChange"] as (event: unknown) => void)({ target: { value: "Check the unlock too." } });
    press(labelled(again(), "Add to pending"));
    await vi.waitFor(() => expect(alert(again())?.["children"]).toBe(refused.error.message));
    expect(words(again())!["value"]).toBe("Check the unlock too.");
    expect(showNotice).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("one topic in the progress dialog", () => {
  const topic: Topic = { chain: 1 as ChainN, title: "The lock", anchor: "Whole review", at: "2026-01-01T00:00:00.000Z", group: "needs", item: null, gone: false, messages: 1, open: 0, total: 0 };
  const chain = { n: 1, state: "open", expected: "c1", anchor: { kind: "review" }, entries: [], parts: [] } as unknown as ListedChain;
  const pane = async (api: Partial<Api>, notices: boolean) => {
    const refresh = vi.fn();
    const nothing = vi.fn();
    const drawing = await drawn(() => import("../../src/renderer/progress/Topics"), ({ TopicPane }, showNotice) =>
      TopicPane({
        p: { api, review: view, refresh, item: nothing, chain: nothing, file: nothing, activity: nothing, overview: nothing, showNotice: notices ? showNotice : undefined } as unknown as Progress,
        topic, chain, back: nothing,
      }) as ReactNode);
    return { ...drawing, refresh };
  };

  it("shows no refusal for a conversation the host resolved and could not answer with, and reads again", async () => {
    const { again, showNotice, refresh } = await pane({ act: async () => applied }, true);
    press(labelled(again(), "Resolve conversation"));
    await vi.waitFor(() => expect(showNotice).toHaveBeenCalledExactlyOnceWith({ review, ...NEWS }));
    await turn();
    expect(alert(again())).toBeUndefined();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("says so in its own line where it has no notices to raise", async () => {
    const { again } = await pane({ act: async () => applied }, false);
    press(labelled(again(), "Resolve conversation"));
    await vi.waitFor(() => expect(status(again())).toBe(LINE));
    expect(alert(again())).toBeUndefined();
  });

  it("closes the box of a subject the host changed and could not answer with", async () => {
    const subject = (tree: ReactNode) => propsOf(tree, (props) => props["aria-label"] === "Subject");
    const { again, showNotice, refresh } = await pane({ topics: (async () => applied) as unknown as Api["topics"] }, true);
    press(labelled(again(), "Rename"));
    expect(subject(again())).toBeDefined();
    press(labelled(again(), "Save"));
    await vi.waitFor(() => expect(showNotice).toHaveBeenCalledExactlyOnceWith({ review, ...NEWS }));
    expect(subject(again())).toBeUndefined();
    expect(alert(again())).toBeUndefined();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("shows the reason of a refusal, and raises no notice for it", async () => {
    const { again, showNotice } = await pane({ act: async () => refused }, true);
    press(labelled(again(), "Resolve conversation"));
    await vi.waitFor(() => expect(alert(again())?.["children"]).toBe(refused.error.message));
    expect(showNotice).not.toHaveBeenCalled();
  });
});

describe("words sent to a conversation", () => {
  const said = (answer: Result<never>) => {
    const refresh = vi.fn();
    const showNotice = vi.fn();
    const host = { review: view, api: { converse: async () => answer }, refresh, showNotice } as unknown as Context;
    return { refresh, showNotice, done: converse(host, 1 as ChainN, "Why a lock?", { access: "read-only", now: false }) };
  };

  it("counts words the host took and could not answer with as taken, with no chain to go to, and reads again", async () => {
    const { done, refresh, showNotice } = said(applied);
    // No refusal, so the box that held the words lets them go.
    expect(await done).toEqual({ chain: null });
    expect(showNotice).toHaveBeenCalledExactlyOnceWith({ review, ...NEWS });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("heads a refusal with what failed, and keeps the words", async () => {
    const { done, showNotice } = said(refused);
    expect(await done).toEqual({ refused: { title: "Couldn't add your comment", why: refused.error.message, rejected: true } });
    expect(showNotice).not.toHaveBeenCalled();
  });
});

describe("Run and verify", () => {
  const checked = {
    head: "a", ownership: "mine", readiness: { ready: false, blockers: [] }, draft: null, completedAt: null, token: "t",
    verification: { target: { id: review, head: "a" }, checkout: { kind: "missing" }, tests: [], plans: [], service: null },
  } as unknown as Completion;
  const run: VerificationAction = { kind: "run_tests", plan: "test", token: "t" };
  const made = (tree: ReactNode) => propsOf(tree, (props) => "data-verify-made" in props)?.["children"];
  /** The dialog on one of its tabs, once it has read the checks and offers what the tab does. */
  const checks = async (api: Partial<Api>, initial: "application" | "tests" | "finish") => {
    const onRefresh = vi.fn();
    const onFinished = vi.fn();
    const nothing = vi.fn();
    const drawing = await drawn(() => import("../../src/renderer/verification/Verify"), ({ Verify }, showNotice) => {
      const page = Verify({ api: api as Api, review: view, initial, onClose: nothing, onVisit: nothing, onRefresh, onFinished, showNotice }) as ReactElement;
      const tree = (page.type as (props: unknown) => ReactNode)(page.props);
      const execute = propsOf(tree, (props) => "execute" in props)?.["execute"] as ((action: VerificationAction) => void) | undefined;
      const finish = propsOf(tree, (props) => "finish" in props)?.["finish"] as (() => void) | undefined;
      return { tree, execute, finish };
    });
    await vi.waitFor(() => expect(drawing.again()![initial === "finish" ? "finish" : "execute"]).toBeDefined());
    return { ...drawing, onRefresh, onFinished, tree: () => drawing.again()!.tree };
  };

  it("says a command the host ran and could not answer with was done, and reads the checks and the review again", async () => {
    const verify = vi.fn<Api["verify"]>(async (_id, action) => (action ? applied : ok(checked)));
    const { again, tree, showNotice, onRefresh } = await checks({ verify }, "application");
    const reads = () => verify.mock.calls.filter(([, action]) => action === undefined).length;
    expect(reads()).toBe(1);
    again()!.execute!(run);
    await vi.waitFor(() => expect(reads()).toBe(2));
    await turn();
    expect(made(tree())).toBe(LINE);
    expect(alert(tree())).toBeUndefined();
    // The commands stay, since nothing failed.
    expect(again()!.execute).toBeDefined();
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(showNotice).not.toHaveBeenCalled();
  });

  it("shows none of the earlier results while the checks are read again after such a command", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let reads = 0;
    const verify = vi.fn<Api["verify"]>(async (_id, action) => {
      if (action) return applied;
      reads += 1;
      // The read that follows the command is the one that knows how the checks stand now.
      if (reads === 2) await held;
      return ok(checked);
    });
    const { again, tree } = await checks({ verify }, "tests");
    const unknown = () => propsOf(tree(), (props) => props["data-test-state"] === "Unknown");
    expect(unknown()).toBeUndefined();
    again()!.execute!(run);
    await vi.waitFor(() => expect(reads).toBe(2));
    await turn();
    expect(made(tree())).toBe(LINE);
    // Until that read is answered the tests read as unknown, and no command or result of the earlier reading is drawn.
    expect(unknown()).toBeDefined();
    expect(again()!.execute).toBeUndefined();
    release();
    await vi.waitFor(() => expect(again()!.execute).toBeDefined());
    expect(unknown()).toBeUndefined();
  });

  it("says so as news for the review once the dialog has gone, and has the review read again", async () => {
    const { again, showNotice, leave, onRefresh } = await checks({ verify: async (_id, action) => (action ? applied : ok(checked)) }, "application");
    again()!.execute!(run);
    leave();
    await vi.waitFor(() => expect(showNotice).toHaveBeenCalledExactlyOnceWith({ review, ...NEWS }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("shows a review the host finished and could not answer with as finished", async () => {
    let done = false;
    const verify = vi.fn<Api["verify"]>(async () => ok(done ? { ...checked, completedAt: "2026-12-31T00:00:00.000Z" } : checked));
    const finish = vi.fn<Api["finish"]>(async () => {
      done = true;
      return applied;
    });
    const { again, tree, onFinished, onRefresh } = await checks({ verify, finish }, "finish");
    again()!.finish!();
    await vi.waitFor(() => expect(onFinished).toHaveBeenCalledWith(review));
    expect(finish).toHaveBeenCalledExactlyOnceWith(review, "t");
    expect(made(tree())).toBe(LINE);
    expect(alert(tree())).toBeUndefined();
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("shows a refused command as a failure", async () => {
    const { again, tree } = await checks({ verify: async (_id, action) => (action ? refused : ok(checked)) }, "application");
    again()!.execute!(run);
    await vi.waitFor(() => expect(alert(tree())?.["children"]).toBe(refused.error.message));
    expect(made(tree())).toBeUndefined();
  });
});
