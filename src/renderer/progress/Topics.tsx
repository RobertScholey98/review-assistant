import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowUpRight, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { ChainN, Failure, ListedChain, UserAction } from "../../core/types";
import type { Cursor, Topic, TopicEvent, TopicGroup } from "../../core/requests/topics";
import { writerQuestions, type MessageFilter } from "../commentsPage";
import { ChainContext, chainActions, useSends } from "../feedback/chainActions";
import { WordsBox } from "../feedback/WordsBox";
import { localTimestamp } from "../time";
import type { Progress } from "./Changes";
import { RevisionLink } from "./RevisionLink";
import { PartControls } from "./PartControls";
import { activityWaiting } from "./model";
import { notMade, useUnsaved } from "../closing";
import { madeLine, madeNotice } from "../notice";

const groups: Record<TopicGroup, string> = { needs: "Needs you", working: "Working", pending: "Pending", resolved: "Resolved" };
const positions = new Map<string, number>();
const authors: Record<string, string> = { writer: "Writer", reviewer: "You", system: "revdoc", planner: "revdoc" };
const descriptions: Record<string, string> = {
  working: "The writer started",
  done: "Writer finished",
  held: "Waiting for your decision",
  unknown: "Delivery is uncertain",
  attention: "Check the outcome",
  cancelled: "Work cancelled",
  "report repaired": "Report recovered without another edit",
  "reply ambiguous": "Reply needs inspection",
  target: "Updated linked items",
  removed: "An item was removed",
  split: "Split the request",
  merge: "Merged requests",
  withdraw: "Withdrew this request",
  reopen: "Reopened this request",
  resolve: "Resolved this request",
  undo: "Undid the last decision",
  "set aside": "Set this request aside",
};
function eventText(text: string) {
  const [action, ...detail] = text.split(" · ");
  return [descriptions[action!] ?? action, ...detail].join(" · ");
}
type TopicProps = { p: Progress; topic: Topic; chain: ListedChain };
function History({ p, topic, chain }: { p: Progress; topic: Topic; chain: ListedChain }) {
  const [events, show] = useState<TopicEvent[]>([]);
  const [older, previous] = useState<Cursor>();
  const [error, fail] = useState("");
  const [more, busy] = useState(false);
  const mounted = useRef(0);
  const viewport = useRef<HTMLDivElement>(null);
  const adjust = useRef<number | null>(null);
  const nearEnd = useRef(true);
  const id = p.review.review.id;
  const key = id + "/" + topic.chain;
  const load = async (cursor?: Cursor) => {
    const gen = ++mounted.current;
    if (!p.api) return;
    busy(true);
    try {
      const result = await p.api.topics(id, { kind: "history", chain: topic.chain, before: cursor });
      if (gen !== mounted.current) return;
      if (!result.ok || result.data.kind !== "history") return fail("Couldn’t load the conversation. Refresh to try again.");
      const page = result.data;
      const box = viewport.current;
      if (cursor && box) adjust.current = box.scrollHeight - box.scrollTop;
      show((old) => {
        const kept = cursor ? old : old.filter((e) => !e.id.startsWith("4/"));
        const map = new Map((cursor ? [...page.events, ...kept] : [...kept, ...page.events]).map((e) => [e.id, e]));
        return [...map.values()].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
      });
      // After a long disconnect a complete page can arrive between the
      // visible transcript and the newest event. Keep that gap reachable.
      const overlaps = page.events.some((latest) => events.some((e) => e.id === latest.id));
      previous((current) => (cursor || !overlaps ? page.older : current));
      fail("");
    } catch {
      if (gen === mounted.current) fail("Couldn’t read this topic.");
    } finally {
      if (gen === mounted.current) busy(false);
    }
  };
  useEffect(() => {
    void load();
    return () => {
      mounted.current++;
    };
  }, [p.review, topic.chain]);
  useLayoutEffect(() => {
    const box = viewport.current;
    if (!box || !events.length) return;
    if (adjust.current !== null) box.scrollTop = box.scrollHeight - adjust.current;
    else if (nearEnd.current) box.scrollTop = positions.get(key) ?? box.scrollHeight;
    adjust.current = null;
  }, [events, key]);
  const parts = chain.parts ?? [];
  return (
    <div className="grid min-w-0 gap-2" data-topic-history>
      <div
        ref={viewport}
        tabIndex={0}
        aria-label="Conversation history"
        className="grid max-h-margin min-w-0 gap-2 overflow-y-auto pr-1 focus-visible:ring-2 focus-visible:ring-ring"
        onScroll={(e) => {
          const el = e.currentTarget;
          nearEnd.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 12;
          if (nearEnd.current) positions.delete(key);
          else positions.set(key, el.scrollTop);
        }}
      >
        {older && (
          <Button variant="outline" size="xs" disabled={more} onClick={() => void load(older)}>
            Earlier activity
          </Button>
        )}
        {events.map((e) => {
          const addressed = parts.filter((part) => part.report?.reply === e.seq && part.report?.replyChain === chain.n);
          const questions = chain.ask?.answers?.[String(e.seq)] ?? [];
          const parent = e.reply && parts.find((part) => part.key === e.reply);
          const targets = parent ? [parent] : addressed;
          return e.seq ? (
            <article key={e.id} data-topic-message={e.seq} className="grid min-w-0 gap-1 rounded-md bg-app p-3">
              <div className="flex flex-wrap items-baseline justify-between gap-1 text-xs text-fg-muted">
                <strong className="text-fg">
                  {e.actor} · {e.seq}
                </strong>
                <time dateTime={e.at}>{localTimestamp(e.at)}</time>
              </div>
              {questions.map((seq) => (
                <blockquote key={seq} className="border-l-2 border-border pl-2 text-xs text-fg-muted">
                  Answer to {seq} · {chain.entries.find((q) => q.seq === seq)?.text}
                </blockquote>
              ))}
              {targets.map((t) => (
                <blockquote className="border-l-2 border-border pl-2 text-xs text-fg-muted" key={t.key}>
                  Reply to {t.key} · {t.quote}
                </blockquote>
              ))}
              {e.item && e.revision && p.api && <RevisionLink api={p.api} review={id} item={e.item} revision={e.revision} />}
              <p className="whitespace-pre-wrap wrap-anywhere">{e.text}</p>
            </article>
          ) : (
            <div className="flex flex-wrap items-baseline gap-1 text-xs text-fg-muted" key={e.id}>
              <time dateTime={e.at}>{localTimestamp(e.at)}</time> · {authors[e.actor] ?? e.actor} · {eventText(e.text)}
              {e.part && " · " + e.part}
              {e.assignment && (
                <Button size="xs" variant="ghost" onClick={() => p.activity({ kind: "assignment", id: e.assignment! })}>
                  Work {e.assignment}
                </Button>
              )}
            </div>
          );
        })}
      </div>
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

export function TopicPane({ p, topic, chain, back }: { back: () => void } & TopicProps) {
  const [rename, setRename] = useState<{ title: string; expected: string }>();
  const [notice, say] = useState("");
  const [error, fail] = useState("");
  const [saving, busy] = useState(false);
  const sends = useSends(p.review.review.id);
  useUnsaved(rename !== undefined && rename.title !== rename.expected);
  if (!p.api) return null;
  const api = p.api;
  const id = p.review.review.id;
  // A change the server made and could not answer with. The review's notice says so where there is one, since the words
  // of the next step take this pane's own line.
  const unread = (error: Failure) => (p.showNotice ? p.showNotice(madeNotice(error, id)) : say(madeLine(error)));
  const tell = async (action: UserAction) => {
    const result = await api.act(id, action);
    p.refresh();
    const refused = notMade(result);
    if (!refused && !result.ok) unread(result.error);
    return refused ? refused.message : null;
  };
  const actions = chainActions({
    api,
    review: p.review,
    sends,
    tell,
    refresh: p.refresh,
    say,
    act: async (action) => !(await tell(action)),
    layout: () => "markers",
    sections: null,
    openItem: p.item,
    showNotice: (n) => say(n.title + " " + n.detail),
  });
  const save = async () => {
    if (!rename || saving) return;
    busy(true);
    fail("");
    try {
      const result = await api.topics(id, { kind: "rename", chain: topic.chain, ...rename });
      const refused = notMade(result);
      if (refused) return fail(refused.message);
      if (!result.ok) unread(result.error);
      setRename(undefined);
      p.refresh();
    } catch {
      fail("Check the subject before trying again.");
    } finally {
      busy(false);
    }
  };
  const parts = chain.parts ?? [];
  const open = parts.filter((p) => p.state === "open");
  const past = parts.filter((p) => p.state === "resolved" || p.state === "withdrawn");
  const render = (part: (typeof parts)[number]) => (
    <PartControls key={part.expected + p.review.requestBasis} progress={p} part={part} parts={parts} />
  );
  const path = chain.anchor.kind === "diff" && chain.anchor.diff.file;
  return (
    <section data-topic={topic.chain} className="grid min-w-0 content-start gap-2 p-4 text-sm wrap-anywhere">
      <header className="flex flex-wrap items-center justify-between gap-1">
        <span className="@pair:hidden">
          <Button size="xs" variant="ghost" onClick={back}>
            <ArrowLeft />
            Topics
          </Button>
        </span>
        <h3 className="min-w-0 grow text-lg font-semibold">{topic.title}</h3>
        <Button size="xs" variant="ghost" onClick={() => setRename({ title: topic.title, expected: topic.title })}>
          Rename
        </Button>
      </header>
      {rename && (
        <div className="flex flex-wrap items-center gap-1">
          <Input
            aria-label="Subject"
            maxLength={90}
            value={rename.title}
            onChange={(e) => setRename({ ...rename, title: e.target.value })}
          />
          <Button size="xs" disabled={!rename.title.trim() || saving} onClick={() => void save()}>
            Save
          </Button>
          <Button size="xs" variant="ghost" onClick={() => setRename(undefined)}>
            Cancel
          </Button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1 text-xs text-fg-muted">
        <span>
          Comment {topic.chain} · {topic.anchor}
        </span>
        <Button size="xs" variant="ghost" onClick={() => p.chain(topic.chain)}>
          {topic.gone ? "Removed item" : "Open original"}
          <ArrowUpRight />
        </Button>
        {path && p.review.files.some((f) => f.path === path) && (
          <Button size="xs" variant="ghost" onClick={() => p.file(path)}>
            Open code
          </Button>
        )}
      </div>
      <History p={p} topic={topic} chain={chain} />
      {!!open.length && (
        <div>
          <h4 className="font-medium">
            {open.length} of {topic.total} requests open
          </h4>
          {open.map(render)}
        </div>
      )}
      {!!past.length && (
        <details>
          <summary className="cursor-pointer text-fg-muted">Decision history · {past.length}</summary>
          {past.map(render)}
        </details>
      )}
      {!actions.settled && !open.length && chain.state !== "approved" && chain.expected && (
        <Button
          variant="outline"
          size="xs"
          onClick={() =>
            void tell({ kind: "approve_chain", chain: chain.n, expected: chain.expected! }).then((problem) => fail(problem ?? ""))
          }
        >
          Resolve conversation
        </Button>
      )}
      {!actions.settled && !topic.gone && (
        <ChainContext.Provider value={actions}>
          <WordsBox
            activity
            draft={{ kind: "chain", n: chain.n }}
            confirm={(text, as) => actions.add(chain.n, text, as)}
            label={"Reply to Comment " + chain.n}
            placeholder="Ask privately or request a change…"
          />
        </ChainContext.Provider>
      )}
      {notice && (
        <p role="status" className="text-xs text-fg-muted">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
    </section>
  );
}

export function Topics({
  p,
  details,
  all,
  turn,
  focus,
  choose,
}: {
  p: Progress;
  details: () => void;
  all: (filter: MessageFilter) => void;
  turn: number;
  focus?: ChainN;
  choose: (n?: ChainN) => void;
}) {
  const [topics, set] = useState<Topic[]>([]);
  const [query, search] = useState("");
  const [error, fail] = useState("");
  const [loading, busy] = useState(false);
  const [older, previous] = useState<Cursor>();
  const [recent, sort] = useState(false);
  const [selected, pin] = useState<Topic>();
  const [narrow, show] = useState(!!focus);
  const pending = useRef(0);
  const { review, api } = p;
  const load = async (cursor?: Cursor) => {
    if (!api?.topics) return;
    const request = ++pending.current;
    busy(true);
    try {
      const result = await api.topics(review.review.id, { kind: "list", recent, search: query, before: cursor, focus });
      if (request !== pending.current) return;
      if (!result.ok || result.data.kind !== "list") return fail("Couldn’t read conversations. Use All comments or refresh.");
      const { topics: page, older } = result.data;
      // The priority of any row can change independently of its timestamp.
      // A refreshed first page invalidates all its former cursors.
      if (!cursor) pin(result.data.selected);
      previous(older);
      set((old) => (cursor ? [...new Map([...old, ...page].map((t) => [t.chain, t])).values()] : page));
      fail("");
    } catch {
      if (request === pending.current) fail("Couldn’t read conversations. Use All comments or refresh.");
    } finally {
      if (request === pending.current) busy(false);
    }
  };
  useEffect(() => {
    const timer = setTimeout(() => void load(), query ? 130 : 0);
    return () => {
      pending.current++;
      clearTimeout(timer);
    };
  }, [review, turn, query, recent, focus]);
  const chains = new Map(
    [...review.chains.map((c) => ({ ...c, gone: false, sectionHeading: null })), ...review.itemChains].map((c) => [c.n, c]),
  );
  const rows = selected && selected.chain === focus && !topics.some((t) => t.chain === focus) ? [selected, ...topics] : topics;
  const listed = rows.map((t) => {
    const chain = chains.get(t.chain);
    if (chain?.state === "approved" && !t.open) return { ...t, group: "resolved" as const };
    if (chain?.state === "working" && !t.open) return { ...t, group: "working" as const };
    return t;
  });
  const grouped = recent
    ? [{ title: "Recent activity", rows: listed }]
    : Object.entries(groups).map(([group, title]) => ({ title, rows: listed.filter((t) => t.group === group) }));
  const current = listed.find((t) => t.chain === focus) ?? grouped.find((g) => g.rows.length)?.rows[0];
  const chain = current && chains.get(current.chain);
  useEffect(() => {
    if (!focus && current) choose(current.chain);
  }, [focus, current?.chain]);
  const questions = writerQuestions(review).filter((q) => !q.chain);
  const needs = activityWaiting(review);
  return (
    <div className="@container flex min-h-0 grow flex-col text-sm" data-topic-inbox>
      <div className="flex flex-wrap items-center gap-1 border-b border-border px-3 py-2">
        <Button size="xs" variant="outline" onClick={details} data-work-details>
          Details{needs ? " · " + needs + " need input" : ""}
        </Button>
        <Button size="xs" variant="ghost" onClick={() => all("questions")}>
          Questions{questions.length ? " · " + questions.length : ""}
        </Button>
        <Button size="xs" variant="ghost" onClick={() => all("all")} data-all-comments>
          All comments &amp; copy
        </Button>
        <Button size="xs" variant="ghost" onClick={() => sort(!recent)} aria-pressed={recent}>
          {recent ? "Group by status" : "Recent activity"}
        </Button>
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-1 @pair:grid-facts">
        <nav
          aria-label="Topics"
          className={(narrow && current ? "hidden @pair:block " : "") + "min-w-0 overflow-y-auto border-r border-border p-2"}
        >
          <label className="relative block">
            <Search aria-hidden className="absolute left-2 top-2 size-4 text-fg-muted" />
            <Input
              type="search"
              maxLength={200}
              placeholder="Search topics, items or files"
              className="pl-8"
              aria-label="Search conversations"
              value={query}
              onChange={(e) => {
                search(e.target.value);
                choose();
                show(false);
              }}
            />
          </label>
          {error && (
            <p role="alert" className="p-2 text-danger">
              {error}
            </p>
          )}
          {grouped.map(
            ({ title, rows }) =>
              rows.length > 0 && (
                <section key={title} className="mt-3 grid gap-1">
                  <h3 className="px-2 text-xs font-semibold text-fg-muted">
                    {title} · {rows.length}
                  </h3>
                  {rows.map((t) => (
                    <button
                      type="button"
                      key={t.chain}
                      aria-pressed={current?.chain === t.chain}
                      className="grid min-w-0 cursor-pointer gap-1 rounded-md p-2 text-left hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-selected"
                      onClick={() => {
                        choose(t.chain);
                        show(true);
                      }}
                      data-topic-row={t.chain}
                    >
                      <span className="wrap-anywhere font-medium">{t.title}</span>
                      <span className="wrap-anywhere text-xs text-fg-muted">{t.anchor}</span>
                      <span className="text-xs text-fg-muted">
                        {t.total ? t.open + " of " + t.total + " open · " : ""}
                        {t.messages} {t.messages === 1 ? "message" : "messages"}
                      </span>
                    </button>
                  ))}
                </section>
              ),
          )}
          {older && (
            <Button size="xs" variant="outline" disabled={loading} onClick={() => void load(older)}>
              Older topics
            </Button>
          )}
          {!topics.length && (
            <p className="p-2 text-fg-muted">{loading ? "Loading…" : query ? "No matching conversations." : "No conversations yet."}</p>
          )}
        </nav>
        <div className={(!narrow ? "hidden @pair:block " : "") + "min-w-0 overflow-y-auto"} key={current?.chain}>
          {current && chain ? (
            <TopicPane p={p} topic={current} chain={chain} back={() => show(false)} />
          ) : (
            <p className="p-4 text-fg-muted">Start a conversation from any item. Check Details for current work.</p>
          )}
        </div>
      </div>
    </div>
  );
}

/** Recovery path if the paged inbox is disabled. It projects the same
 * request records from the review, including work without a live item. */
export function RequestList({ p, details, all }: { p: Progress; details: () => void; all: (filter: MessageFilter) => void }) {
  const chains = [...p.review.chains, ...p.review.itemChains];
  return (
    <section className="grid min-h-0 grow content-start gap-2 overflow-y-auto p-3 text-sm" data-request-list>
      <div className="flex flex-wrap gap-1">
        <Button variant="outline" size="xs" onClick={details} data-work-details>
          Details
        </Button>
        <Button variant="ghost" size="xs" onClick={() => all("questions")}>
          Questions
        </Button>
        <Button variant="ghost" size="xs" onClick={() => all("all")} data-all-comments>
          All comments &amp; copy
        </Button>
      </div>
      {chains.map((c) => {
        const parts = c.parts?.filter((r) => r.state !== "superseded") ?? [];
        if (!parts.length) return null;
        const render = (part: (typeof parts)[number]) => (
          <PartControls key={part.expected + p.review.requestBasis} progress={p} part={part} parts={parts} />
        );
        const past = parts.filter((r) => r.state !== "open");
        return (
          <section key={c.n} data-request-chain={c.n}>
            <Button variant="ghost" size="xs" onClick={() => p.chain(c.n)}>
              Comment {c.n} <ArrowUpRight />
            </Button>
            {parts.filter((r) => r.state === "open").map(render)}
            {past.length > 0 && (
              <details>
                <summary className="cursor-pointer text-fg-muted">History · {past.length}</summary>
                {past.map(render)}
              </details>
            )}
          </section>
        );
      })}
    </section>
  );
}
