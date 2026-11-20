import { ChevronRight, MessageSquarePlus } from "lucide-react";
import { useMemo } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Count } from "@/components/ui/count";
import { PageHeader } from "@/components/ui/page-header";
import { STATUS_LABEL } from "../core/machines";
import type { Diagram, DiagramSide, Excerpt, ItemContent, ItemView, Quote, ReviewView, Shot, StoredImage, ThreadMode } from "../core/types";
import type { Api } from "./api";
import { lineDiff } from "./diff";
import { Absent, BlobImage, Lines, PathText, Points, Section } from "./page";
import { STATUS, Tag, type Tone } from "./status";
import { ThreadCard, type Act, type OpenBranchDiff } from "./Threads";
import { ago } from "./time";
import { useDark } from "./useBlob";
import type { Side, ViewerState } from "./Viewer";

/** A thread started for Rob from a banner, with words he didn't have to type. */
const REWRITE = "The code under this item has changed since it was written. Read the files as the tip has them now and bring the item's words, excerpts and screenshots up to date.";

function rulingTags(content: ItemContent<StoredImage>): { readonly label: string; readonly tone: Tone | "plain" }[] {
  if (content.ruling === "ruled") {
    return content.partly
      ? [
          { label: "Ruled in part", tone: "success" },
          { label: "Part not ruled", tone: "info" },
        ]
      : [{ label: "You ruled on this", tone: "success" }];
  }
  return content.ruling === "attributed" ? [{ label: "Attributed to you, no quote", tone: "warning" }] : [{ label: "Not ruled", tone: "info" }];
}

function QuoteBlock({ quote: q }: { quote: Quote }) {
  const meta = [q.date, q.source].filter((x): x is string => x !== null).join(" · ");
  return q.answer !== null ? (
    <div className="grid min-w-0 gap-0.5 border-l-2 border-success pl-3" data-quote="said">
      {q.question !== null && <span className="text-sm text-fg-muted">Asked: {q.question}</span>}
      <span className="text-sm">
        You: <q className="font-semibold">{q.answer}</q>
      </span>
      {meta !== "" && <span className="text-xs text-fg-muted wrap-anywhere">{meta}</span>}
    </div>
  ) : (
    <div className="grid min-w-0 gap-0.5 border-l-2 border-warning pl-3" data-quote="recorded">
      <span className="text-sm text-fg-muted">Recorded as your decision, without your words</span>
      {q.question !== null && <span className="text-sm">{q.question}</span>}
      {meta !== "" && <span className="text-xs text-fg-muted wrap-anywhere">{meta}</span>}
    </div>
  );
}

function ShotPair({
  api,
  shot,
  index,
  viewing,
  onOpen,
  base,
  tip,
}: {
  api: Api;
  shot: Shot<StoredImage>;
  index: number;
  /** The side the viewer shows of this pair, if it shows it. */
  viewing: Side | null;
  onOpen: (index: number, side: Side) => void;
  base: string;
  tip: string;
}) {
  const figure = (side: "before" | "after") => {
    const image = shot[side];
    const on = viewing !== null && (viewing === side || viewing === "both");
    return (
      <figure className="grid min-w-0 content-start gap-1.5" data-side={side}>
        <figcaption className="text-xs font-medium text-fg-muted">{side === "before" ? `Before · ${base}` : `After · ${tip}`}</figcaption>
        {image === null ? (
          <Absent>{side === "before" ? `No picture of this on ${base}.` : "No screenshot."}</Absent>
        ) : (
          <button
            type="button"
            onClick={() => onOpen(index, side)}
            aria-pressed={on}
            aria-label={`Open ${side}: ${shot.label}`}
            className="block max-h-thumb cursor-zoom-in overflow-hidden rounded-md ring-1 ring-border outline-none hover:ring-border-strong focus-visible:ring-2 focus-visible:ring-ring aria-pressed:ring-2 aria-pressed:ring-accent"
            data-shot-open={index}
          >
            <BlobImage api={api} image={image} alt={`${side === "before" ? "Before" : "After"}: ${shot.label}`} className="block h-auto w-full" />
          </button>
        )}
      </figure>
    );
  };
  return (
    <div className="grid min-w-0 gap-2" data-shot={index}>
      <p className="flex min-w-0 flex-wrap items-center gap-2 text-sm font-medium">
        <span className="min-w-0 wrap-anywhere">{shot.label}</span>
        {shot.same && <Tag>No pixel differs</Tag>}
      </p>
      <div className="grid-pair grid gap-3">
        {figure("before")}
        {figure("after")}
      </div>
      {shot.note !== null && <p className="text-xs text-fg-muted">{shot.note}</p>}
    </div>
  );
}

function DiagramBox({ api, side, label, dark, absent }: { api: Api; side: DiagramSide<StoredImage> | null; label: string; dark: boolean; absent: string }) {
  return (
    <div className="grid min-w-0 gap-1.5">
      <span className="text-xs font-medium text-fg-muted">{label}</span>
      {side === null ? (
        <Absent>{absent}</Absent>
      ) : side.kind === "text" ? (
        <pre className="tab-2 min-w-0 overflow-x-auto rounded-md bg-muted px-3 py-2 font-mono text-xs/relaxed">{side.src}</pre>
      ) : (
        <div className="min-w-0 overflow-x-auto rounded-md p-3 ring-1 ring-border" data-diagram>
          <BlobImage api={api} image={dark ? (side.dark ?? side.light) : side.light} alt={`${label}: how it fits together`} className="block h-auto max-w-none" />
        </div>
      )}
    </div>
  );
}

function CodeBox({ label, text, kept, tint, absent }: { label: string; text: string | null; kept: ReadonlySet<number> | null; tint: string; absent: string }) {
  if (text === null) return <Absent>{absent}</Absent>;
  return (
    <div className="min-w-0 overflow-hidden rounded-md ring-1 ring-border" data-code={label}>
      <div className="border-b border-border px-3 py-1 text-xs font-medium text-fg-muted">{label}</div>
      <pre className="tab-2 overflow-x-auto py-2 font-mono text-xs/relaxed">
        {text.split("\n").map((line, i) => (
          <span key={i} className={cn("block min-w-max px-3", kept !== null && !kept.has(i) && tint)}>
            {line === "" ? " " : line}
          </span>
        ))}
      </pre>
    </div>
  );
}

function ExcerptBlock({ excerpt: x, base, changed, viewing, onDiff }: { excerpt: Excerpt; base: string; changed: boolean; viewing: boolean; onDiff: (path: string) => void }) {
  const [keptBefore, keptAfter] = useMemo(() => (x.before !== null && x.after !== null ? lineDiff(x.before.split("\n"), x.after.split("\n")) : [null, null]), [x.before, x.after]);
  return (
    <div className="grid min-w-0 gap-2" data-excerpt={x.file}>
      <div className="flex min-w-0 items-center gap-2">
        <PathText path={x.file} className="flex-1" />
        {changed && (
          <Button size="xs" aria-pressed={viewing} onClick={() => onDiff(x.file)} data-diff-open={x.file}>
            Full diff
          </Button>
        )}
      </div>
      <p className="text-sm">{x.caption}</p>
      <div className="grid-pair grid gap-3">
        <CodeBox label="Before" text={x.before} kept={keptBefore} tint="diff-del" absent={`New: nothing here on ${base}.`} />
        <CodeBox label="After" text={x.after} kept={keptAfter} tint="diff-add" absent="Removed: nothing here now." />
      </div>
    </div>
  );
}

function Architecture({ api, arch, base, tip }: { api: Api; arch: Diagram<StoredImage>; base: string; tip: string }) {
  const dark = useDark();
  return (
    <Section heading="How it fits together" data-section="arch">
      {arch.caption !== null && <p className="max-w-sheet text-sm">{arch.caption}</p>}
      <DiagramBox api={api} side={arch.before} label={`Before · ${base}`} dark={dark} absent="Nothing here before." />
      <DiagramBox api={api} side={arch.after} label={`After · ${tip}`} dark={dark} absent="Nothing here now." />
    </Section>
  );
}

/**
 * One review item, in the published guide's order: what changed, what Rob ruled, before and after, how it fits, the
 * code, for and against, questions, tests and files. Its threads sit above all of that, since they are what moves.
 */
export function ItemPage({
  api,
  review,
  item,
  now,
  act,
  viewer,
  onViewer,
  onAsk,
  mode,
}: {
  api: Api;
  review: ReviewView;
  item: ItemView;
  now: number;
  act: Act;
  viewer: ViewerState | null;
  onViewer: (state: ViewerState | null) => void;
  /** Puts words in the composer and the caret after them. */
  onAsk: (text: string) => void;
  /** The mode the composer is on, which a thread started from a banner takes. */
  mode: ThreadMode;
}) {
  const c = item.content;
  const { base, tip } = review.review;
  const chapter = review.chapters.find((ch) => ch.n === c.chapter);
  const position = review.items.findIndex((i) => i.id === item.id);
  const open = item.threads.filter((t) => t.open);
  const closed = item.threads.filter((t) => !t.open);
  const changes = new Map(item.files.map((f) => [f.path, f.change]));
  const diffOn = (path: string) => viewer?.kind === "diff" && viewer.thread === null && viewer.path === path;
  const openDiff = (path: string) => onViewer(diffOn(path) ? null : { kind: "diff", path, thread: null, item: item.id });
  const openBranch: OpenBranchDiff = (path, thread) =>
    onViewer(viewer?.kind === "diff" && viewer.thread === thread && viewer.path === path ? null : { kind: "diff", path, thread, item: item.id });
  const openShot = (index: number, side: Side) => {
    const shot = c.shots[index];
    const both = shot !== undefined && shot.before !== null && shot.after !== null;
    onViewer({ kind: "shot", item: item.id, index, side: both && viewer?.kind === "shot" ? viewer.side : side });
  };
  const status = STATUS[item.status];
  const written = item.revision.thread === null ? `Written ${ago(item.revision.at, now)}` : `Rewritten by thread ${item.revision.thread}, ${ago(item.revision.at, now)}`;

  return (
    <div className="grid min-w-0 gap-4" data-item-page={item.id}>
      <header className="grid min-w-0 gap-3" data-item-head>
        <PageHeader
          heading={c.title}
          description={
            <span>
              Chapter {c.chapter}
              {chapter === undefined ? "" : ` · ${chapter.title}`} · item {position + 1} of {review.items.length}
            </span>
          }
        />
        <div className="flex flex-wrap gap-1.5" data-item-tags>
          <Tag tone={item.status === "none" ? "plain" : status.tone} data-status={item.status}>
            {STATUS_LABEL[item.status]}
          </Tag>
          {rulingTags(c).map((t) => (
            <Tag key={t.label} tone={t.tone}>
              {t.label}
            </Tag>
          ))}
          <Tag>{c.visible ? "Users see this" : "Under the hood"}</Tag>
        </div>
        <p className="max-w-sheet text-base/relaxed wrap-anywhere" data-item-summary>
          {c.summary}
        </p>
        {c.history !== null && <p className="max-w-sheet text-sm text-fg-muted">How it got here: {c.history}</p>}
        <p className="text-xs text-fg-muted" data-item-written>
          {written}
          {item.revision.note !== null && item.revision.thread !== null ? ` · ${item.revision.note}` : ""}
          {item.history.length > 0 ? ` · ${item.history.length} earlier version${item.history.length === 1 ? "" : "s"}` : ""}
        </p>
      </header>

      {item.approval.state === "stale" && (
        <Callout
          tone="warning"
          heading="Changed since you approved"
          actions={
            <Button onClick={() => void act({ kind: "approve", item: item.id })} data-approve-again>
              Approve as it is now
            </Button>
          }
          data-banner="stale"
        >
          <p>Later commits touched this item's files after you approved it, {ago(item.approval.at, now)}. Look again, then approve it or start a thread.</p>
        </Callout>
      )}
      {item.freshness === "behind" && (
        <Callout
          tone="warning"
          heading="These words are behind the code"
          actions={
            <Button onClick={() => void act({ kind: "start_thread", scope: { kind: "item", item: item.id }, message: REWRITE, mode })} data-rewrite>
              Start a thread to rewrite it
            </Button>
          }
          data-banner="behind"
        >
          <p>
            The code on {tip} moved after this item was written, and nobody has rewritten it. The files and diffs below are live; the summary, excerpts and screenshots may not be.
          </p>
        </Callout>
      )}
      {item.freshness === "pending" && (
        <Callout tone="info" heading="These words describe a thread's branch" data-banner="pending">
          <p>
            {tip} doesn't have that work yet, so the diffs below show the tip without it. The item reads true once the branch is merged.
          </p>
        </Callout>
      )}

      {item.threads.length > 0 && (
        <Section heading="Threads" aside={<Count>{open.length === 0 ? "none open" : `${open.length} open`}</Count>} data-section="threads" id="threads">
          {open.map((t) => (
            <ThreadCard key={t.n} thread={t} tip={tip} now={now} act={act} onDiff={openBranch} viewing={viewer?.kind === "diff" && viewer.thread === t.n ? viewer.path : null} />
          ))}
          {closed.length > 0 && (
            <Collapsible>
              <CollapsibleTrigger className="group/fold flex h-7 items-center gap-1 rounded-md px-1 text-sm text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-ring" data-closed-threads>
                <ChevronRight aria-hidden className="size-4 transition-transform group-data-[panel-open]/fold:rotate-90" />
                {closed.length} closed thread{closed.length === 1 ? "" : "s"}
              </CollapsibleTrigger>
              <CollapsibleContent className="grid gap-3 pt-2">
                {closed.map((t) => (
                  <ThreadCard key={t.n} thread={t} tip={tip} now={now} act={act} onDiff={openBranch} viewing={null} />
                ))}
              </CollapsibleContent>
            </Collapsible>
          )}
        </Section>
      )}

      {(c.quotes.length > 0 || c.notRuled.length > 0 || c.ruling === "not-ruled") && (
        <Section heading="What you ruled" data-section="ruling">
          {c.quotes.map((q, i) => (
            <QuoteBlock key={i} quote={q} />
          ))}
          {c.notRuled.length > 0 && (
            <div className="grid min-w-0 gap-1.5">
              <p className="text-sm font-medium">Decided without a ruling</p>
              <Points items={c.notRuled} className="max-w-sheet" />
            </div>
          )}
          {c.quotes.length === 0 && c.notRuled.length === 0 && <p className="text-sm text-fg-muted">Nobody recorded a decision of yours on this. It was decided while the work was done.</p>}
        </Section>
      )}

      {c.shots.length > 0 ? (
        <Section heading="Before and after" note="Select a picture to open it in the panel on the right." data-section="shots">
          {c.shots.map((shot, i) => (
            <ShotPair key={i} api={api} shot={shot} index={i} viewing={viewer?.kind === "shot" && viewer.item === item.id && viewer.index === i ? viewer.side : null} onOpen={openShot} base={base} tip={tip} />
          ))}
          {c.noShots !== null && <p className="text-sm text-fg-muted">{c.noShots}</p>}
        </Section>
      ) : c.visible || c.noShots !== null ? (
        <Section heading="Before and after" data-section="shots">
          <p className="text-sm text-fg-muted">{c.noShots ?? "No screenshot was taken of this item."}</p>
        </Section>
      ) : null}

      {c.arch !== null && <Architecture api={api} arch={c.arch} base={base} tip={tip} />}

      {c.excerpts.length > 0 && (
        <Section heading="The code that carries it" data-section="excerpts">
          {c.excerpts.map((x, i) => (
            <ExcerptBlock key={i} excerpt={x} base={base} changed={(changes.get(x.file) ?? null) !== null} viewing={diffOn(x.file)} onDiff={openDiff} />
          ))}
        </Section>
      )}

      {(c.pros.length > 0 || c.cons.length > 0) && (
        <section className="grid-pair grid min-w-0 gap-4 rounded-lg bg-card p-4 shadow-xs ring-1 ring-border" data-section="weigh">
          <div className="grid min-w-0 content-start gap-2">
            <h2 className="text-base font-semibold text-success">For</h2>
            {c.pros.length > 0 ? <Points items={c.pros} /> : <p className="text-sm text-fg-muted">Nothing listed.</p>}
          </div>
          <div className="grid min-w-0 content-start gap-2">
            <h2 className="text-base font-semibold text-danger">Against</h2>
            {c.cons.length > 0 ? <Points items={c.cons} /> : <p className="text-sm text-fg-muted">Nothing listed.</p>}
          </div>
        </section>
      )}

      {c.open.length > 0 && (
        <Section heading="Questions for you" note="Answer one by starting a thread from it." data-section="questions">
          <ul className="grid min-w-0 gap-2">
            {c.open.map((question, i) => (
              <li key={i} className="flex min-w-0 items-start gap-3 border-b border-border pb-2 last:border-b-0 last:pb-0" data-question={i}>
                <p className="max-w-sheet min-w-0 flex-1 text-sm/relaxed wrap-anywhere">{question}</p>
                <Button variant="ghost" size="xs" onClick={() => onAsk(`> ${question}\n\n`)} data-answer>
                  <MessageSquarePlus aria-hidden />
                  Answer
                </Button>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {c.tests.length > 0 && (
        <Section heading="Tests behind it" aside={<Count>{c.tests.length}</Count>} data-section="tests">
          <ul className="grid min-w-0">
            {c.tests.map((t, i) => (
              <li key={i} className="grid-facts grid min-w-0 gap-4 border-b border-border py-2 first:pt-0 last:border-b-0 last:pb-0" data-test={i}>
                <div className="grid min-w-0 content-start gap-1">
                  <span className="flex min-w-0 items-start gap-2 text-sm">
                    <Tag>{t.kind ?? "test"}</Tag>
                    <span className="min-w-0 wrap-anywhere">{t.name}</span>
                  </span>
                  <PathText path={t.file} className="text-fg-muted" />
                </div>
                <div className="grid min-w-0 content-start gap-1 text-sm">
                  <span className="wrap-anywhere">{t.proves}</span>
                  {t.mutation !== null && <span className="text-xs text-fg-muted wrap-anywhere">Put back: {t.mutation}</span>}
                </div>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section
        heading="Files this item touches"
        aside={<Count>{item.files.length}</Count>}
        note={review.git.kind === "ok" ? "Read from git now. Full diff opens the whole of a file's change in the panel on the right." : "Git can't be read just now, so line counts and diffs are missing."}
        data-section="files"
      >
        {item.files.length === 0 ? (
          <p className="text-sm text-fg-muted">This item lists no files.</p>
        ) : (
          <ul className="grid min-w-0">
            {item.files.map((f) => (
              <li key={f.path} className="flex min-w-0 items-center gap-3 border-b border-border py-1.5 first:pt-0 last:border-b-0 last:pb-0" data-file={f.path}>
                <PathText path={f.path} className="flex-1" />
                {f.change === null ? (
                  <span className="shrink-0 text-xs text-fg-muted">{review.git.kind === "ok" ? "No longer changed" : ""}</span>
                ) : (
                  <>
                    <Lines change={f.change} />
                    <Button size="xs" aria-pressed={diffOn(f.path)} onClick={() => openDiff(f.path)} data-diff-open={f.path}>
                      Full diff
                    </Button>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}
