import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ThemeDefinition } from "../../src/core/appearance/t3/themePalettes";
import { NO_PREFS, type UiPrefs } from "../../src/core/prefs";
import { PREPARE_CLOSE, type ItemId, type Result, type ReviewId, type WorkspaceMark } from "../../src/core/types";
import type { Api } from "../../src/renderer/api";

const done: Result<null> = { ok: true, data: null };
const refused: Result<null> = { ok: false, error: { code: "invalid_action", message: "The item changed." } };
const signedOut: Result<null> = { ok: false, error: { code: "unauthorized", message: "Wrong token." } };
const applied: Result<null> = { ok: false, error: { code: "applied", message: "The change was made. Read the review again." } };

function deferred<T>() {
  let complete!: (value: T) => void;
  let fail!: (reason: unknown) => void;
  const promise = new Promise<T>((resolve, reject) => { complete = resolve; fail = reject; });
  return { promise, complete, fail };
}
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** What `answer` gives, or "waiting" while it gives nothing. */
const soon = <T>(answer: Promise<T>) => Promise.race([answer, wait(40).then(() => "waiting" as const)]);

/** The work has ended and the page has had a turn since, which is the least that "before the close" can mean. */
const ended = async (work: Promise<unknown>) => {
  await work.catch(() => {});
  await wait(0);
};

/** A page with nothing registered yet. `close` asks it as the main process does, and takes any answer but false as yes. */
async function page() {
  vi.resetModules();
  const window = new EventTarget();
  vi.stubGlobal("window", window);
  const closing = await import("../../src/renderer/closing");
  const close = async () => {
    const answers: Promise<unknown>[] = [];
    window.dispatchEvent(new CustomEvent(PREPARE_CLOSE, { detail: answers }));
    return (await Promise.all(answers)).every((answer) => answer !== false);
  };
  return { ...closing, window, close };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock("react");
});

describe("a write the user made", () => {
  it("holds the answer until it has one of its own", async () => {
    const { confirming, close } = await page();
    const write = deferred<Result<null>>();
    void confirming("approve", write.promise);
    const answer = close();
    expect(await soon(answer)).toBe("waiting");
    write.complete(done);
    expect(await answer).toBe(true);
  });

  it("makes the close ask when it is refused while the close waits", async () => {
    const { confirming, close } = await page();
    const write = deferred<Result<null>>();
    void confirming("approve", write.promise);
    const answer = close();
    write.complete(refused);
    expect(await answer).toBe(false);
    // The user was asked once. The refusal is on the page now, and the next close passes.
    expect(await close()).toBe(true);
  });

  it("passes a refusal the user saw before the close", async () => {
    const { confirming, close } = await page();
    await ended(confirming("approve", Promise.resolve(refused)));
    expect(await close()).toBe(true);
  });

  it("goes on counting one the server never answered, until the same request succeeds", async () => {
    const { confirming, close, NO_ANSWER } = await page();
    await ended(confirming("approve", Promise.resolve<Result<null>>(NO_ANSWER)));
    expect(await close()).toBe(false);
    expect(await close()).toBe(false);
    await ended(confirming("note", Promise.resolve(done)));
    expect(await close()).toBe(false);
    // A refusal is an answer to the second attempt, and says nothing of the first.
    await ended(confirming("approve", Promise.resolve(refused)));
    expect(await close()).toBe(false);
    await ended(confirming("approve", Promise.resolve(done)));
    expect(await close()).toBe(true);
  });

  it("counts one the server made and could not answer with as done", async () => {
    const { confirming, close, made } = await page();
    expect([done, applied, refused, signedOut].map(made)).toEqual([true, true, false, false]);
    // It ends while the close waits, and there is nothing to ask about.
    const write = deferred<Result<null>>();
    void confirming("rename", write.promise);
    const answer = close();
    write.complete(applied);
    expect(await answer).toBe(true);
  });

  it("takes the same request that the server made as the answer to one it never answered", async () => {
    const { confirming, close, NO_ANSWER } = await page();
    await ended(confirming("approve", Promise.resolve<Result<null>>(NO_ANSWER)));
    expect(await close()).toBe(false);
    await ended(confirming("approve", Promise.resolve(applied)));
    expect(await close()).toBe(true);
  });

  it("tells no answer by identity, since the server says unavailable for other things", async () => {
    const { confirming, close, NO_ANSWER } = await page();
    await ended(confirming("approve", Promise.resolve<Result<null>>({ ok: false, error: { ...NO_ANSWER.error } })));
    expect(await close()).toBe(true);
  });

  it("counts a token the server refused as no answer", async () => {
    const { confirming, close } = await page();
    await ended(confirming("approve", Promise.resolve(signedOut)));
    expect(await close()).toBe(false);
    await ended(confirming("approve", Promise.resolve(done)));
    expect(await close()).toBe(true);
  });

  it("counts one that threw as no answer, and gives the caller the same failure", async () => {
    const { confirming, close } = await page();
    const write = confirming("approve", Promise.reject<Result<null>>(new Error("offline")));
    await expect(write).rejects.toThrow("offline");
    await ended(write);
    expect(await close()).toBe(false);
    expect(await close()).toBe(false);
  });

  it("waits for a write that the answer to another started", async () => {
    const { confirming, close } = await page();
    const first = deferred<Result<null>>();
    const second = deferred<Result<null>>();
    void confirming("check", first.promise).then(() => void confirming("send", second.promise));
    const answer = close();
    first.complete(done);
    expect(await soon(answer)).toBe("waiting");
    second.complete(refused);
    expect(await answer).toBe(false);
  });

  it("sends nothing again", async () => {
    const { confirming, close, NO_ANSWER } = await page();
    const send = vi.fn(async (): Promise<Result<null>> => NO_ANSWER);
    await ended(confirming("approve", send()));
    expect(await close()).toBe(false);
    expect(await close()).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("a step of several requests", () => {
  it("holds the close from the click, and asks when it ends undone meanwhile", async () => {
    const { finishing, close } = await page();
    const accepted = deferred<boolean>();
    void finishing(accepted.promise, Boolean);
    const answer = close();
    expect(await soon(answer)).toBe("waiting");
    accepted.complete(false);
    expect(await answer).toBe(false);
    expect(await close()).toBe(true);
  });

  it("passes when it ends done, and when it ended undone before the close", async () => {
    const { finishing, close } = await page();
    await ended(finishing(Promise.resolve(false), Boolean));
    const accepted = deferred<boolean>();
    void finishing(accepted.promise, Boolean);
    const answer = close();
    accepted.complete(true);
    expect(await answer).toBe(true);
  });

  it("gives the work back, and counts work that throws as undone", async () => {
    const { finishing, close } = await page();
    const work = deferred<string>();
    const given = finishing(work.promise, () => true);
    expect(given).toBe(work.promise);
    const answer = close();
    work.fail(new Error("stopped"));
    await expect(given).rejects.toThrow("stopped");
    expect(await answer).toBe(false);
  });

  it("counts a check that throws as undone, and holds no later close with it", async () => {
    const { finishing, close } = await page();
    const work = deferred<null>();
    void finishing(work.promise, () => { throw new Error("no view"); });
    const answer = close();
    work.complete(null);
    expect(await answer).toBe(false);
    expect(await close()).toBe(true);
  });

  it("never answers for work that hangs, so the main process stops waiting and asks", async () => {
    const { finishing, close } = await page();
    void finishing(new Promise<boolean>(() => {}), Boolean);
    expect(await soon(close())).toBe("waiting");
  });
});

describe("a store with its own saving", () => {
  it("counts only true as saved", async () => {
    const { onDesktopClose, close } = await page();
    const saved = vi.fn(async () => true);
    onDesktopClose(saved);
    expect(await close()).toBe(true);
    const detach = onDesktopClose(async () => false);
    expect(await close()).toBe(false);
    detach();
    expect(await close()).toBe(true);
    const forget = onDesktopClose((async () => undefined) as unknown as () => Promise<boolean>);
    expect(await close()).toBe(false);
    forget();
    expect(saved).toHaveBeenCalledTimes(4);
  });

  it("asks when a drain rejects or throws", async () => {
    const { onDesktopClose, close } = await page();
    const detach = onDesktopClose(() => Promise.reject(new Error("offline")));
    expect(await close()).toBe(false);
    detach();
    onDesktopClose(() => { throw new Error("closed"); });
    expect(await close()).toBe(false);
  });

  it("drains a draft that another listener of the same event captured, whichever heard it first", async () => {
    const { onDesktopClose, close, window } = await page();
    let captured = "";
    let saved = "";
    onDesktopClose(async () => {
      saved = captured;
      return true;
    });
    // Added after the page's own listener, so it is called after it.
    window.addEventListener(PREPARE_CLOSE, () => { captured = "half a question"; });
    expect(await close()).toBe(true);
    expect(saved).toBe("half a question");
  });

  /** A field without a DOM: its effect runs at once, and `clear` is what React does when it no longer counts. */
  async function field() {
    let clear!: () => void;
    vi.doMock("react", () => ({ useLayoutEffect: (run: () => () => void) => { clear = run(); } }));
    const { useUnsaved, ...rest } = await page();
    return { ...rest, type: () => { useUnsaved(true); return () => clear(); } };
  }

  it("drains words that a field gave to it while the close waited for that field", async () => {
    const { onDesktopClose, close, type } = await field();
    let pending = "";
    let saved = "";
    onDesktopClose(async () => {
      saved = pending;
      return true;
    });
    const clear = type();
    const answer = close();
    await wait(60);
    pending = "words heard";
    clear();
    expect(await answer).toBe(true);
    expect(saved).toBe("words heard");
  });

  it("drains again when a field clears while it is draining", async () => {
    const { onDesktopClose, close, type } = await field();
    const first = deferred<boolean>();
    const drain = vi.fn<() => Promise<boolean>>().mockReturnValueOnce(first.promise).mockResolvedValue(false);
    onDesktopClose(drain);
    const clear = type();
    const answer = close();
    await vi.waitFor(() => expect(drain).toHaveBeenCalledTimes(1));
    clear();
    first.complete(true);
    // What the field gave away is what the second one could not save.
    expect(await answer).toBe(false);
    expect(drain).toHaveBeenCalledTimes(2);
  });

  it("asks over a field that never clears, and has still drained the rest", async () => {
    const { onDesktopClose, close, type } = await field();
    const drain = vi.fn(async () => true);
    onDesktopClose(drain);
    const clear = type();
    expect(await close()).toBe(false);
    expect(drain).toHaveBeenCalledTimes(1);
    clear();
    expect(await close()).toBe(true);
  });

  it("drains again after a write that was under way, and asks when that write failed", async () => {
    const { onDesktopClose, confirming, close } = await page();
    const write = deferred<Result<null>>();
    const drain = vi.fn(async () => true);
    onDesktopClose(drain);
    void confirming("approve", write.promise);
    const answer = close();
    await wait(20);
    expect(drain).not.toHaveBeenCalled();
    write.complete(refused);
    expect(await answer).toBe(false);
    expect(drain).toHaveBeenCalledTimes(1);
  });
});

describe("words typed in a review while another is still saving", () => {
  const typed = { comments: [["new", "my comment"]] };

  /** Two reviews in memory. The first saves as `save` says, and the second's place is on its way until `release`. */
  async function reviews(save: () => Promise<Result<null>>) {
    const { onDesktopClose, close } = await page();
    const { navigationStore } = await import("../../src/renderer/navigation/storage");
    const slow = deferred<Result<null>>();
    const entered = deferred<void>();
    const failed = deferred<void>();
    const mine = vi.fn(save);
    const saveNavigation = (id: ReviewId) => {
      if (id === "r_example1") return mine();
      entered.complete();
      return slow.promise;
    };
    const store = navigationStore({ saveNavigation } as unknown as Api, () => failed.complete());
    const [a, b] = [await store.load("r_example1" as ReviewId), await store.load("r_example2" as ReviewId)];
    onDesktopClose(() => store.drain());
    b.patch({ tab: "files" });
    const answer = close();
    await entered.promise;
    await wait(5);
    return { a, b, mine, answer, close, failed: failed.promise, release: () => slow.complete(done) };
  }

  it("make the close ask when their own save has failed by the time the other ends", async () => {
    const { a, answer, close, failed, release } = await reviews(async () => refused);
    a.patch(typed);
    await failed;
    release();
    expect(await answer).toBe(false);
    expect(await close()).toBe(false);
  });

  it("are saved before the close is let go when their own save hasn't started by then", async () => {
    const { a, mine, answer, release } = await reviews(async () => done);
    a.patch(typed);
    expect(mine).not.toHaveBeenCalled();
    release();
    expect(await answer).toBe(true);
    expect(mine).toHaveBeenCalledTimes(1);
  });

  it("are looked for again and a place is not, so scrolling holds no close", async () => {
    const { a, mine, answer, release } = await reviews(async () => refused);
    a.patch({ passages: [["overview:reading", { top: 40 }]] });
    release();
    expect(await answer).toBe(true);
    expect(mine).not.toHaveBeenCalled();
  });
});

it("answers yes to the main process when nothing was ever registered", async () => {
  const { close } = await page();
  expect(await close()).toBe(true);
});

describe("a setting the user wrote", () => {
  const saved: Result<UiPrefs> = { ok: true, data: NO_PREFS };
  const invalid: Result<UiPrefs> = { ok: false, error: { code: "invalid_action", message: "Too long." } };
  const theme = { id: "dusk", label: "Dusk", appearance: "dark", colors: {} } as unknown as ThemeDefinition;

  it("is counted from the moment it is queued, and a width or a plain choice is not", async () => {
    const { close } = await page();
    const { countWritten } = await import("../../src/renderer/App");
    const write = deferred<Result<UiPrefs>>();
    countWritten({ panes: { sidebar: 300 }, settings: { theme: "dark", notifications: "off" } }, Promise.resolve(invalid));
    await wait(0);
    expect(await close()).toBe(true);
    countWritten({ settings: { modelGuidance: "Prefer the small model for tests." } }, write.promise);
    const answer = close();
    expect(await soon(answer)).toBe("waiting");
    write.complete(saved);
    expect(await answer).toBe(true);
  });

  it("counts a refusal like no answer, since nothing on the page says the save failed", async () => {
    const { close } = await page();
    const { countWritten } = await import("../../src/renderer/App");
    countWritten({ settings: { modelGuidance: "Prefer the small model for tests." } }, Promise.resolve(invalid));
    await wait(0);
    expect(await close()).toBe(false);
    expect(await close()).toBe(false);
    countWritten({ settings: { modelGuidance: "Prefer the small model." } }, Promise.resolve(saved));
    await wait(0);
    expect(await close()).toBe(true);
  });

  it("counts each setting by itself, so a later save of one of two leaves the other counted", async () => {
    const { close } = await page();
    const { countWritten } = await import("../../src/renderer/App");
    countWritten({ settings: { savedThemes: [theme], customTheme: null, palette: "review" } }, Promise.resolve(invalid));
    await wait(0);
    countWritten({ settings: { customTheme: null } }, Promise.resolve(saved));
    await wait(0);
    expect(await close()).toBe(false);
    countWritten({ settings: { savedThemes: [theme] } }, Promise.resolve(saved));
    await wait(0);
    expect(await close()).toBe(true);
  });
});

describe("a mark on the review", () => {
  const review = "r_example1" as ReviewId;
  const item = "pencil" as ItemId;
  const note = (value: string): WorkspaceMark => ({ kind: "note", item, value });

  /** The hook as it is after its first render. Nothing here needs a DOM: its effects, which read the saved marks, don't run. */
  async function reading(mark: Api["mark"]) {
    const { useReviewReading } = await import("../../src/renderer/readingState");
    const notify = vi.fn();
    let save!: (mark: WorkspaceMark) => Promise<boolean>;
    renderToStaticMarkup(createElement(() => {
      save = useReviewReading({ mark } as Api, review, undefined, notify).save;
      return null;
    }));
    return { save, notify };
  }

  it("makes the close ask when its save had no answer, and when it threw", async () => {
    const { close, NO_ANSWER } = await page();
    const mark = vi.fn<Api["mark"]>().mockResolvedValueOnce(NO_ANSWER).mockRejectedValueOnce(new Error("offline"))
      .mockImplementation(async (_id, sent) => ({ ok: true, data: sent }));
    const { save, notify } = await reading(mark);
    expect(await save(note("Check the retry path."))).toBe(false);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ detail: NO_ANSWER.error.message }));
    await wait(0);
    expect(await close()).toBe(false);
    expect(await save(note("Check the retry path."))).toBe(false);
    await wait(0);
    expect(await close()).toBe(false);
    // Another note saved says nothing of this one. The same note saved does.
    expect(await save({ kind: "note", item: "pen" as ItemId, value: "Fine." })).toBe(true);
    await wait(0);
    expect(await close()).toBe(false);
    expect(await save(note("Check the retry path."))).toBe(true);
    await wait(0);
    expect(await close()).toBe(true);
    expect(mark).toHaveBeenCalledTimes(4);
  });

  it("stops the close asking about a file's mark once the same mark, sent again, is answered as made", async () => {
    const { close, NO_ANSWER } = await page();
    const file: WorkspaceMark = { kind: "file", path: "src/a.ts", fingerprint: "a".repeat(64), previous: [], value: "all" };
    const stale: Result<WorkspaceMark> = { ok: false, error: { code: "stale", reason: "decided_elsewhere", revision: null, token: file.fingerprint, message: "A decision here was made or undone after you read it." } };
    // The host made the first mark and its answer was lost. A refusal of the second says nothing of the first. The
    // host answers the same mark as made when the decision that stands is the first one's, and that is its answer.
    const mark = vi.fn<Api["mark"]>().mockResolvedValueOnce(NO_ANSWER).mockResolvedValueOnce(stale)
      .mockResolvedValue({ ok: true, data: { kind: "file", path: file.path, fingerprint: file.fingerprint, value: "all" } });
    const { save } = await reading(mark);
    expect(await save(file)).toBe(false);
    await wait(0);
    expect(await close()).toBe(false);
    expect(await save(file)).toBe(false);
    await wait(0);
    expect(await close()).toBe(false);
    expect(await save(file)).toBe(true);
    await wait(0);
    expect(await close()).toBe(true);
    expect(mark).toHaveBeenCalledTimes(3);
  });

  it("is answered by a later mark of the same block, or of the same item's note, and by no other", async () => {
    const { markAsk } = await import("../../src/renderer/readingState");
    const block = (n: number, value: number[], fingerprint = "a"): WorkspaceMark => ({ kind: "file", path: "src/a.ts", fingerprint, value, previous: [], block: n });
    const ask = (mark: WorkspaceMark) => markAsk(review, mark);
    expect(ask(block(1, [1]))).not.toBe(ask(block(2, [2])));
    // Another block was marked in between, and the file has changed since.
    expect(ask(block(1, [1]))).toBe(ask(block(1, [1, 2], "b")));
    expect(ask(block(1, [1, 2]))).toBe(ask({ ...block(1, []), value: "all" } as WorkspaceMark));
    // Marking a block and taking the mark back are two things to ask for.
    expect(ask(block(1, [1, 2]))).not.toBe(ask(block(1, [2])));
    expect(ask(block(1, [1]))).not.toBe(ask({ kind: "file", path: "src/a.ts", fingerprint: "a", value: "all" }));
    // A note is stored whole, so the longer one that was saved holds the one that wasn't.
    expect(ask(note("Ask."))).toBe(ask(note("Ask why.")));
    expect(ask(note("Ask."))).not.toBe(ask({ kind: "park", item, value: true }));
    expect(markAsk("r_example2" as ReviewId, note("Ask."))).not.toBe(ask(note("Ask.")));
  });

  it("is counted while it waits its turn behind another", async () => {
    const { close } = await page();
    const first = deferred<Result<WorkspaceMark>>();
    const second = deferred<Result<WorkspaceMark>>();
    const mark = vi.fn<Api["mark"]>().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { save } = await reading(mark);
    void save({ kind: "park", item, value: true });
    void save(note("Ask about the lock."));
    const answer = close();
    first.complete({ ok: true, data: { kind: "park", item, value: true } });
    expect(await soon(answer)).toBe("waiting");
    expect(mark).toHaveBeenCalledTimes(2);
    second.complete(refused as Result<never>);
    expect(await answer).toBe(false);
  });

  it("leaves out the mark the app makes by itself when an item opens", async () => {
    const { close, NO_ANSWER } = await page();
    const { save } = await reading(vi.fn<Api["mark"]>().mockResolvedValue(NO_ANSWER));
    expect(await save({ kind: "read", item, value: true })).toBe(false);
    await wait(0);
    expect(await close()).toBe(true);
  });
});
