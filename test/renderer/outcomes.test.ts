import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Result, ReviewId, ReviewView } from "../../src/core/types";
import type { Api } from "../../src/renderer/api";
import type { VerificationAction } from "../../src/core/verification/types";
import type { Notice } from "../../src/renderer/notice";
import type { Progress } from "../../src/renderer/progress/Changes";
import { reviewOutcomes } from "../../src/renderer/workspace/outcomes";

const left = "r_example1" as ReviewId;
const other = "r_example2" as ReviewId;
const refusal: Notice = { review: left, title: "Couldn't approve the item", detail: "The item changed." };
const added: Notice = { review: left, title: "Added to pending", detail: "Choose Send when you’re ready.", tone: "info", ms: 5000 };

describe("what came of a step in a review the user has left", () => {
  it("keeps a failure under what succeeds after it, until the review is opened", () => {
    const outcomes = reviewOutcomes();
    outcomes.keep(left, refusal);
    outcomes.keep(left, added);
    outcomes.keep(left, { ...added, tone: "success" });
    expect(outcomes.seen()).toBe(false);
    expect(outcomes.take(left)).toEqual(refusal);
    expect(outcomes.seen()).toBe(true);
    expect(outcomes.take(left)).toBeUndefined();
  });

  it("says both of two failures, since each is a step to take again", () => {
    const outcomes = reviewOutcomes();
    outcomes.keep(left, refusal);
    outcomes.keep(left, { review: left, title: "Couldn't send the round", detail: "The pending requests changed.", tone: "warning" });
    const both = outcomes.take(left)!;
    expect(both.title).toBe(refusal.title);
    for (const words of ["The item changed.", "Couldn't send the round", "The pending requests changed."]) expect(both.detail).toContain(words);
  });

  it("lets a failure take the place of a success, and the latest success the place of an earlier one", () => {
    const outcomes = reviewOutcomes();
    outcomes.keep(left, added);
    expect(outcomes.seen()).toBe(true);
    outcomes.keep(left, { ...added, title: "Checking the code" });
    outcomes.keep(other, added);
    outcomes.keep(other, { ...refusal, review: other });
    expect(outcomes.seen()).toBe(false);
    expect(outcomes.take(left)?.title).toBe("Checking the code");
    expect(outcomes.take(other)?.title).toBe(refusal.title);
  });

  it("drops the failure with a review that is deleted, and keeps no notice whose button belongs to the page that went", () => {
    const outcomes = reviewOutcomes();
    outcomes.keep(left, refusal);
    outcomes.forget(left);
    expect(outcomes.seen()).toBe(true);
    outcomes.keep(other, { ...refusal, action: { label: "Try again", run: () => {} } });
    expect(outcomes.take(other)).toBeUndefined();
  });

  it("holds nothing for a review that was deleted before its step was refused, which nobody could open to see", () => {
    const outcomes = reviewOutcomes();
    outcomes.forget(left);
    outcomes.keep(left, refusal);
    expect(outcomes.seen()).toBe(true);
    outcomes.keep(other, { ...refusal, review: other });
    expect(outcomes.seen()).toBe(false);
  });
});

describe("a step whose part of the page has gone by the time it is refused", () => {
  const changed: Result<never> = { ok: false, error: { code: "invalid_action", message: "The pending requests changed. Review the batch before sending." } };
  const review = {
    review: { id: left, tip: "topic", settledAt: null }, project: { id: "p" }, rounds: { open: [{ chain: 1, item: null, words: "Fix the lock." }], underway: [] }, tipCheckout: "/demo",
    git: { kind: "ok", tipSha: "a", mergeBase: "b" }, batchToken: "batch", chains: [], itemChains: [], items: [],
    files: [], threads: [], sync: { round: null }, tighten: null, completedAt: null, service: null, ownership: "mine",
  } as unknown as ReviewView;

  afterEach(() => {
    vi.doUnmock("react");
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  type Props = Record<string, unknown>;
  /** The props of the first element in what a component drew that `is` the one looked for. */
  function propsOf(node: ReactNode, is: (props: Props) => boolean): Props | undefined {
    if (Array.isArray(node)) return node.map((child) => propsOf(child as ReactNode, is)).find(Boolean);
    const props = (node as ReactElement<Props> | null)?.props;
    if (!props || typeof props !== "object") return undefined;
    return is(props) ? props : propsOf(props["children"] as ReactNode, is);
  }

  /**
   * Draws a part without a DOM. Its state and refs last from one drawing to the next, effects run at once and only the
   * first time, and `leave` is what React does as the part unmounts. `find` returns what the user then presses, or
   * nothing while it isn't there yet.
   */
  async function drawn<T>(load: () => Promise<T>, find: (part: T, showNotice: (notice: Notice) => void) => (() => void) | undefined) {
    vi.resetModules();
    vi.stubGlobal("window", Object.assign(new EventTarget(), { document: new EventTarget() }));
    const leaves: (() => void)[] = [];
    const cells: unknown[] = [];
    let at = 0;
    let first = true;
    const cell = <V>(initial: () => V): [V, number] => {
      const n = at++;
      if (!(n in cells)) cells[n] = initial();
      return [cells[n] as V, n];
    };
    vi.doMock("react", async (load) => {
      const run = (effect: () => void | (() => void)) => {
        const stop = first && effect();
        if (stop) leaves.push(stop);
      };
      return {
        ...(await load<typeof import("react")>()), useEffect: run, useLayoutEffect: run,
        useRef: (value: unknown) => cell(() => ({ current: value }))[0],
        useState: (value: unknown) => {
          const [now, n] = cell(() => (typeof value === "function" ? (value as () => unknown)() : value));
          return [now, (next: unknown) => { cells[n] = typeof next === "function" ? (next as (old: unknown) => unknown)(cells[n]) : next; }];
        },
      };
    });
    const part = await load();
    const showNotice = vi.fn<(notice: Notice) => void>();
    let press: (() => void) | undefined;
    const Draw = () => {
      press = find(part, showNotice);
      return null;
    };
    await vi.waitFor(() => {
      at = 0;
      renderToStaticMarkup(createElement(Draw));
      first = false;
      expect(press).toBeDefined();
    });
    return { send: press!, showNotice, leave: () => { for (const leave of leaves) leave(); } };
  }
  const pending = (api: Partial<Api>) => drawn(() => import("../../src/renderer/progress/Conversations"), ({ Pending }, showNotice) => {
    const progress = { api, review, refresh: vi.fn(), showNotice } as unknown as Progress;
    return propsOf(Pending({ progress, compact: true }), (props) => "data-status-send" in props)!["onClick"] as () => void;
  });

  it("says a send from the progress dialog for its review, whichever request refused it", async () => {
    const answers: Partial<Api>[] = [
      { view: async () => ({ ok: true, data: review }), act: async () => changed },
      { view: async () => changed },
      { view: async () => ({ ok: true, data: review }), act: () => Promise.reject(new Error("offline")) },
    ];
    for (const [n, api] of answers.entries()) {
      const { send, showNotice, leave } = await pending(api);
      send();
      leave();
      await vi.waitFor(() => expect(showNotice, `answer ${n}`).toHaveBeenCalledTimes(1));
      const notice = showNotice.mock.calls[0]![0];
      expect(notice, `answer ${n}`).toMatchObject({ review: left, title: "Couldn't send the round" });
      expect(notice.detail, `answer ${n}`).toMatch(n < 2 ? /^The pending requests changed/ : /^Couldn’t confirm the send/);
      // A failure by its look, so a review that was left holds it and a close asks about it.
      expect(notice.tone).toBeUndefined();
    }
  });

  it("says such a send in the dialog alone while that is open, and nothing elsewhere when it is accepted", async () => {
    const act = vi.fn<Api["act"]>().mockResolvedValueOnce(changed).mockResolvedValue({ ok: true, data: review });
    const refused = await pending({ view: async () => ({ ok: true, data: review }), act });
    refused.send();
    await vi.waitFor(() => expect(act).toHaveBeenCalledTimes(1));
    const accepted = await pending({ view: async () => ({ ok: true, data: review }), act });
    accepted.send();
    accepted.leave();
    await vi.waitFor(() => expect(act).toHaveBeenCalledTimes(2));
    await new Promise((turn) => setTimeout(turn, 5));
    expect(refused.showNotice).not.toHaveBeenCalled();
    expect(accepted.showNotice).not.toHaveBeenCalled();
  });

  it("says a chat message for its review, and in the chat alone while that is open", async () => {
    const chat = (api: Partial<Api>) => drawn(() => import("../../src/renderer/chat/ChatPane"), ({ ChatPane }, showNotice) => {
      const turn = { n: 1, key: "k", parts: [{ text: "Why a lock?" }], state: { kind: "failed", error: "It stopped." } };
      const nothing = vi.fn();
      const page = ChatPane({
        api, review: { ...review, chats: [{ item: null, turns: [turn] }] }, item: null, memory: { fields: {}, patch: nothing }, handle: { current: null }, open: false,
        width: 400, resize: nothing, show: nothing, refresh: nothing, read: nothing, file: nothing, comment: nothing, activity: nothing, act: nothing, showNotice,
      } as unknown as Parameters<typeof ChatPane>[0]);
      return propsOf(page, (props) => props["children"] === "Retry")!["onClick"] as () => void;
    });
    for (const answer of [async () => changed, () => Promise.reject(new Error("offline"))]) {
      const { send, showNotice, leave } = await chat({ chat: answer });
      send();
      leave();
      await vi.waitFor(() => expect(showNotice).toHaveBeenCalledTimes(1));
      expect(showNotice.mock.calls[0]![0]).toMatchObject({ review: left, title: "Couldn't send your message" });
    }
    const open = await chat({ chat: async () => changed });
    open.send();
    await new Promise((turn) => setTimeout(turn, 5));
    expect(open.showNotice).not.toHaveBeenCalled();
  });

  it("says what Run and verify was asked to do for its review, and nothing for a check that only reads", async () => {
    const checked = {
      head: "a", ownership: "mine", readiness: { ready: false, blockers: [] }, draft: null, completedAt: null, token: null,
      verification: { target: { id: left, head: "a" }, checkout: { kind: "missing" }, tests: [], plans: [], service: null },
    };
    const nothing = vi.fn();
    const verify = (answer: Api["verify"], action: VerificationAction) => {
      const api = { verify: async (id, asked) => (asked ? answer(id, asked) : { ok: true, data: checked }) } as Partial<Api> as Api;
      return drawn(() => import("../../src/renderer/verification/Verify"), ({ Verify }, showNotice) => {
        const page = Verify({ api, review, initial: "application", onClose: nothing, onVisit: nothing, onRefresh: nothing, showNotice }) as ReactElement;
        const execute = propsOf((page.type as (props: unknown) => ReactNode)(page.props), (props) => "execute" in props)?.["execute"] as ((action: VerificationAction) => void) | undefined;
        return execute && (() => execute(action));
      });
    };
    for (const answer of [async () => changed, () => Promise.reject(new Error("offline"))]) {
      const { send, showNotice, leave } = await verify(answer, { kind: "run_tests", plan: "test", token: "t" });
      send();
      leave();
      await vi.waitFor(() => expect(showNotice).toHaveBeenCalledTimes(1));
      expect(showNotice.mock.calls[0]![0]).toMatchObject({ review: left, title: "Couldn't run the tests" });
      const look = await verify(answer, { kind: "check_route", run: "r", route: "/" });
      look.send();
      look.leave();
      await new Promise((turn) => setTimeout(turn, 5));
      expect(look.showNotice).not.toHaveBeenCalled();
    }
  });
});
