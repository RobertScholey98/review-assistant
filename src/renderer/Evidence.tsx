import { ArrowUpRight, Check, CircleAlert, ChevronRight, Code2, Copy, Ellipsis, Footprints, ImageIcon, ImageOff } from "lucide-react";
import { Fragment, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { cn } from "cn";
import { Popover, PopoverContent, PopoverHeader, PopoverTrigger } from "@/components/ui/popover";
import { Hint } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import type { Excerpt, ItemId, ReviewView, Shot, Steps, StoredImage, TestRef } from "../core/types";
import { plainProse, proseSpans } from "../core/voice";
import { Code } from "@/components/ui/kbd";
import { chip } from "@/components/ui/chip";
import type { ItemChanges } from "../core/history/types";
import type { Api } from "./api";
import { SectionDives } from "./Dives";
import { Absent, BlobImage, Lines, PageSection, Prose } from "./page";
import { CodeSample, UnifiedSample } from "./document/CodeSample";
import { excerptRows, type Sources } from "./document/excerpt";
import { coveragePreview, fileScope, type CoveragePreview } from "./document/coverage";
import { LONG_LIST, References } from "./document/References";
import { folder } from "./document/referenceIndex";
import { strings } from "./navigation/state";
import type { ReviewMemory } from "./navigation/storage";
import { IN_FILE_ROWS, sectionAttr, type EvidencePart, type EvidenceView, type FileRow } from "./sections";
import { Tag } from "./status";
import type { Side } from "./Viewer";
import { copyText } from "./panes/windows";

/**
 * A screenshot pair as the design draws it: before and after side by side in one block of a capped width, each a press
 * that shows it in the panel, with the label and the note beside the pair. Where the block is too narrow to keep the
 * words beside it, they go under it, and the two pictures stay side by side, narrowed to the column where it is narrower than the pair.
 */
function ShotPair({ api, shot, index, viewing, onOpen, base, tip }: { api: Api; shot: Shot<StoredImage>; index: number; viewing: Side | null; onOpen: (index: number, side: Side, from: HTMLElement) => void; base: string; tip: string }) {
  const label = plainProse(shot.label);
  const figure = (side: "before" | "after") => {
    const image = shot[side];
    const on = viewing !== null && (viewing === side || viewing === "both");
    return (
      <figure className="grid min-w-0 flex-1 content-start gap-1" data-side={side}>
        <figcaption className="text-xs text-fg-muted wrap-anywhere">{side === "before" ? `Before · ${base}` : `After · ${tip}`}</figcaption>
        {image === null ? (
          <Absent>{side === "before" ? `No picture of this on ${base}.` : "No screenshot."}</Absent>
        ) : (
          <button
            type="button"
            onClick={(e) => onOpen(index, side, e.currentTarget)}
            aria-pressed={on}
            aria-label={`Open ${side}: ${label}`}
            className="block max-h-thumb w-full cursor-zoom-in overflow-hidden rounded-md ring-1 ring-border outline-none hover:ring-border-strong focus-visible:ring-2 focus-visible:ring-ring aria-pressed:ring-2 aria-pressed:ring-accent"
            data-shot-open={index}
          >
            <BlobImage api={api} image={image} alt={`${side === "before" ? "Before" : "After"}: ${label}`} className="block h-auto w-full" />
          </button>
        )}
      </figure>
    );
  };
  return (
    <div className="@container min-w-0" data-shot={index}>
      <div className="grid min-w-0 grid-cols-1 gap-3 @pair:flex @pair:items-start">
        <div className="flex w-pair max-w-full min-w-0 flex-none gap-2" data-shot-pair>
          {figure("before")}
          {figure("after")}
        </div>
        <div className="grid min-w-0 flex-1 content-start gap-1" data-shot-words>
          <p className="flex min-w-0 flex-wrap items-center gap-2 text-base">
            <span className="min-w-0 wrap-anywhere">
              <Prose text={shot.label} />
            </span>
            {shot.same && <Tag>No pixel differs</Tag>}
          </p>
          {shot.note !== null && (
            <p className="text-xs text-fg-muted wrap-anywhere">
              <Prose text={shot.note} />
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

function shortExample(row: FileRow) {
  if (row.tests.length || row.excerpts.length !== 1) return false;
  const { before, after } = row.excerpts[0]!;
  return [before, after].every(side => side === null || (side.length <= 240 && side.split("\n").length <= 3));
}

function LineLink({ excerpt: x, rows, links }: { excerpt: Excerpt; rows: ReturnType<typeof excerptRows>; links?: Sources }) {
  const line = links?.line(x, rows);
  return line && links ? <Button variant="ghost" size="xs" onClick={(e) => links.open(x.file, e.currentTarget, line)}
    aria-label={"Open " + x.file + " at line " + line} data-excerpt-location={line}>Line {line}<ArrowUpRight className="text-accent" aria-hidden /></Button> : null;
}

export function ExcerptBlock({ excerpt: x, links, compact, rows }: {
  excerpt: Excerpt; links?: Sources; compact: boolean; rows: ReturnType<typeof excerptRows>;
}) {
  return (
    <div className="grid min-w-0 gap-2" data-excerpt={x.file}>
      {!compact && <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        {x.caption && <p className="min-w-0 text-base/relaxed wrap-anywhere"><Prose text={x.caption} /></p>}
        <LineLink excerpt={x} rows={rows} links={links} />
      </div>}
      {!rows.length ? <p className="text-sm text-fg-muted" data-no-dive>No code supplied for this example.</p> :
        <div className="grid min-w-0 overflow-hidden rounded-md bg-muted py-1.5">
          {x.before && x.after ? <UnifiedSample path={x.file} rows={rows} />
            : <CodeSample side={x.before ? "Before" : "After"} path={x.file} text={x.before || x.after!} kept={null} />}
        </div>}
    </div>
  );
}

export function TestBlock({ test: t, index }: { test: TestRef; index: number }) {
  return (
    <div className="grid min-w-0 gap-1" data-test={index}>
      <span className="flex min-w-0 items-start gap-2 text-base">
        <Tag>{t.kind ? "Cited · " + t.kind : "Cited test"}</Tag>
        <span className="min-w-0 wrap-anywhere">{t.name}</span>
      </span>
      <span className="text-base text-fg-muted wrap-anywhere">
        {t.proves.trim() ? <Prose text={t.proves} /> : <span data-no-dive>What this test checks wasn’t recorded.</span>}
      </span>
      {t.mutation !== null && (
        <span className="text-xs text-fg-muted wrap-anywhere">
          Put back: <Prose text={t.mutation} />
        </span>
      )}
    </div>
  );
}

/** One part of Evidence under its own small heading, ruled off from the part above. */
function Part({ icon, title, children, ...data }: { icon: ReactNode; title?: string; children: ReactNode } & { [attr: `data-${string}`]: unknown }) {
  return (
    <div className="grid min-w-0 gap-3 border-t border-border pt-4 first:border-t-0 first:pt-0" {...data}>
      {title && <h3 className="flex items-center gap-1.5 text-base font-medium text-fg-muted">
        {icon}
        {title}
      </h3>}
      {children}
    </div>
  );
}

function CopyText({ text, label }: { text: string; label: string }) {
  const [result, setResult] = useState("");
  useEffect(() => {
    if (!result) return;
    const timer = window.setTimeout(() => setResult(""), 2500);
    return () => window.clearTimeout(timer);
  }, [result]);
  return <span data-no-dive className="inline-flex shrink-0 items-center">
    <Hint side="top" label={result || label}>
      <Button size="icon-xs" variant="ghost" aria-label={label} onClick={async () => {
        try {
          await copyText(text);
          setResult("Copied");
        } catch {
          setResult("Couldn’t copy. Select the text to copy it manually.");
        }
      }}>
        {!result ? <Copy aria-hidden /> : result === "Copied" ? <Check aria-hidden className="text-success" />
          : <CircleAlert aria-hidden className="text-warning" />}
      </Button>
    </Hint>
    <span role="status" className="sr-only">{result}</span>
  </span>;
}

/** Keep the author's exact text for comment anchors. A sentence-ending
 * period after a standalone command isn't part of what the reader pastes. */
export function StepText({ text }: { text: string }) {
  const spans = proseSpans(text);
  return spans.map((span, i) => {
    if (span.code) return span.text.length > 60
      ? <span key={i} data-step-command>
          <code data-slot="code" className={cn(chip, "rounded-sm font-mono text-fg")}>
            {span.text.split(/(?<=[/,;(])/).map((part, index) =>
              <Fragment key={index}>{index > 0 && <wbr />}{part}</Fragment>)}
          </code>
          <CopyText key={span.text} text={span.text} label="Copy command" />
        </span>
      : <Code key={i}>{span.text}</Code>;
    const previous = spans[i - 1];
    return previous?.code && previous.text.length > 60 && /^\.\s*$/.test(span.text)
      ? <span key={i} className="sr-only">{span.text}</span>
      : span.text;
  });
}

/** Steps to see the change: what to do once first, each step numbered, and what the user should then see. */
function StepsList({ steps }: { steps: Steps }) {
  return (
    <>
      {steps.setup !== null && (
        <p className="text-xs text-fg-muted">
          <StepText text={steps.setup} />
        </p>
      )}
      <ol className="grid min-w-0 gap-2">
        {steps.do.map((step, i) => (
          <li key={i} className="flex min-w-0 items-start gap-3 text-base">
            <span aria-hidden className="grid size-5 shrink-0 place-items-center rounded-full bg-muted text-xs text-fg-muted">
              {i + 1}
            </span>
            <span className="min-w-0 wrap-anywhere">
              <StepText text={step} />
            </span>
          </li>
        ))}
      </ol>
      <p className="max-w-measure rounded-md bg-muted px-3 py-2 text-base wrap-anywhere">
        <span className="font-semibold">You should see</span> <StepText text={steps.see} />
      </p>
    </>
  );
}

function FilePath({ path, grouped }: { path: string; grouped: boolean }) {
  const start = path.lastIndexOf("/") + 1;
  return <bdi className="min-w-0 font-mono text-xs wrap-anywhere">
    <span className={grouped ? "sr-only" : "text-fg-muted"}>{path.slice(0, start)}</span><wbr />
    <span className="inline-block max-w-full font-semibold">{path.slice(start)}</span>
  </bdi>;
}

/** The source and file actions stay visible when the examples are folded. */
function FileLine({ row, earlier, sharedRevision, changed, quiet, grouped, compact, gitLine, open, onOpen, viewing, onDiff, links, preview }: {
  row: FileRow; earlier?: boolean; quiet: boolean; grouped: boolean; compact: boolean; gitLine: boolean;
  sharedRevision?: boolean; changed: boolean;
  open: boolean; onOpen: (open: boolean) => void; viewing: boolean; onDiff: (path: string, from: HTMLElement) => void;
  links?: Sources; preview?: CoveragePreview | null;
}) {
  const opens = row.excerpts.length > 0;
  const examples = useMemo(() => open ? row.excerpts.map(excerptRows) : [], [open, row.excerpts]);
  const single = compact || (quiet && row.excerpts.length === 1) ? row.excerpts[0] : undefined;
  const located = earlier && open
    ? row.excerpts.filter((excerpt, i) => links?.line(excerpt, examples[i]!)).length
    : row.excerpts.length;
  const mapped = preview?.rows.get(row.path);
  const available = links?.available.includes(row.path);
  const body = useId();
  const details = quiet && row.change !== null;
  const counts = mapped ? (
    <span data-file-links={row.path} data-no-dive className="text-xs text-fg-muted tabular-nums">
      {fileScope(mapped)}
    </span>
  ) : row.shownBy && !open && <span className="text-xs text-fg-muted">{row.shownBy}</span>;
  return (
    <li tabIndex={-1} className="grid min-w-0 gap-1 rounded-sm border-t border-border py-3 text-fg outline-none first:border-t-0 first:pt-0 last:pb-0 focus-visible:ring-2 focus-visible:ring-ring" data-file={row.path} data-file-row={open ? "open" : "shut"}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        {opens ? (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? body : undefined}
            onClick={() => onOpen(!open)}
            className="flex min-h-6 min-w-path grow basis-0 items-center gap-1.5 rounded-sm text-left outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring"
            data-file-toggle
          >
            <ChevronRight aria-hidden className={cn("size-3.5 shrink-0 text-fg-muted transition-transform", open && "rotate-90")} />
            <FilePath path={row.path} grouped={grouped} />
          </button>
        ) : (
          <span className="flex min-w-path grow basis-0 items-center gap-1.5">
            <span aria-hidden className="size-3.5 shrink-0" />
            <FilePath path={row.path} grouped={grouped} />
          </span>
        )}
        <div className={cn("ml-auto flex min-w-0 flex-wrap items-center justify-end gap-y-1", quiet ? "gap-x-1 text-fg-muted" : "gap-x-3")} data-file-aside>
          {row.change !== null ? !details && <Lines change={row.change} /> : available ? <span className="text-xs text-fg-muted">Unchanged</span> : row.listed && gitLine && <span className="shrink-0 text-xs text-fg-muted">No longer changed</span>}
          {changed && <span className="text-xs font-medium text-warning">Changed since approval</span>}
          {mapped?.approved && <span className="text-xs text-success">File approved</span>}
          {!details && counts}
          {single && open && <LineLink excerpt={single} rows={examples[0]!} links={links} />}
          {(row.change !== null || available) && (
            <Button size="xs" variant={quiet ? "ghost" : "outline"} aria-pressed={viewing} aria-label={`Full file for ${row.path}`} onClick={(e) => {
              if (links && !row.change && !viewing) links.open(row.path, e.currentTarget);
              else onDiff(row.path, e.currentTarget);
            }} data-diff-open={row.path}>
              Full file
            </Button>
          )}
          {details && row.change && <Popover>
            <PopoverTrigger render={<Button variant="ghost" size="icon-xs" aria-label={"File details for " + row.path} data-no-dive />}>
              <Ellipsis aria-hidden />
            </PopoverTrigger>
            <PopoverContent align="end" data-no-dive>
              <PopoverHeader heading="File details" />
              <div className="flex min-w-0 items-start gap-2">
                <bdi className="min-w-0 flex-1 font-mono text-xs wrap-anywhere select-text">{row.path}</bdi>
                <CopyText text={row.path} label="Copy file path" />
              </div>
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <Lines change={row.change} />
                {counts}
                {mapped?.gap && <span className="text-xs text-warning">Evidence gaps</span>}
              </div>
            </PopoverContent>
          </Popover>}
        </div>
      </div>
      {row.note !== null && (
        <p className="pl-5 text-xs text-fg-muted wrap-anywhere" data-file-note>
          <Prose text={row.note} />
        </p>
      )}
      {open && opens && (
        <div id={body} className="mt-1 grid min-w-0 gap-2">
          {earlier && (!sharedRevision || located < row.excerpts.length) && <p data-earlier-revision data-unlocated-example={located < row.excerpts.length || undefined} data-no-dive className="text-xs font-medium text-fg-muted">
            <span className="text-warning">Earlier revision</span> · {located === row.excerpts.length ? "Links open current code" :
              located ? `Current line links for ${located} of ${row.excerpts.length} examples` : "No current line link"}
          </p>}
          <div className="grid min-w-0 gap-4" {...sectionAttr("excerpts")}>
            {row.excerpts.map((x, i) => (
              <ExcerptBlock key={i} excerpt={x} rows={examples[i]!} compact={compact && x === single} links={x === single ? undefined : links} />
            ))}
          </div>
        </div>
      )}
    </li>
  );
}

/**
 * Show the evidence in the order the page data gives, each part under its own heading. An
 * item that nothing shows says why in a sentence over its files. The rows of the files start shut but for the row of
 * the lead excerpt or test, and the user opens and shuts them on this item alone.
 */
export function Evidence({
  api,
  review,
  item,
  memory,
  introductoryText,
  inlineExcerpts,
  continuous,
  earlier,
  sharedRevision,
  changedFiles,
  decisionToken,
  revision,
  evidence: original,
  links,
  shotViewing,
  onShot,
  diffOn,
  onDiff,
}: {
  api: Api;
  review: ReviewView;
  item: ItemId;
  memory?: ReviewMemory;
  introductoryText: readonly string[];
  inlineExcerpts?: boolean;
  continuous?: boolean;
  earlier?: boolean;
  sharedRevision?: boolean;
  changedFiles?: ItemChanges["files"];
  decisionToken?: string;
  revision: ReactNode;
  evidence: EvidenceView;
  links?: Sources;
  /** The side the panel shows of a pair, by the pair's index. */
  shotViewing: (index: number) => Side | null;
  onShot: (index: number, side: Side, from: HTMLElement) => void;
  diffOn: (path: string) => boolean;
  onDiff: (path: string, from: HTMLElement) => void;
}) {
  const { base, tip } = review.review;
  // The recorded path is the approval identity. Examples may use either
  // side of a rename. Never infer a change from an absent file approval.
  const changed = useMemo(() => new Set(changedFiles?.flatMap(({ path, change }) => [path, change.path])), [changedFiles]);
  // The test catalogue lives only inside the opt-in disclosure, even if
  // the author selected a test as the lead evidence. Keep actual changed files.
  const e = useMemo(() => {
    const files = original.files.filter(f => f.listed || f.excerpts.length || f.change).map(f => ({
      ...f, tests: [], shownBy: f.excerpts.length ? (f.excerpts.length === 1 ? "an excerpt" : f.excerpts.length+" excerpts") : null
    }));
    if (changed.size) files.sort((a, b) => Number(changed.has(b.path)) - Number(changed.has(a.path)));
    return { ...original, files, meta: files.length > 1 ? files.length + " files" : "",
      open: files.find(f => f.path === original.open && f.excerpts.length)?.path ?? null };
  }, [original, changed]);
  const list = useRef<HTMLUListElement>(null);
  const preview = useMemo(() => {
    if (!review.privateRuntime || review.git.kind !== "ok" || !decisionToken) return null;
    const current = review.items.find(i => i.id === item);
    if (current?.decisionToken !== decisionToken) return null;
    // Bindings are for the current comparison. Only fresh examples can
    // support a claim of an identical pattern across files.
    return coveragePreview(item, review.files, current.freshness === "current" ? e.files : []);
  }, [review, item, decisionToken, e.files]);
  const simple = (continuous || review.privateRuntime) && e.parts.length === 1 && e.parts[0] === "files" && e.files.length === 1;
  const directory = preview?.pattern && e.files[0]?.path.includes("/") ? folder(e.files[0].path) : null;
  const grouped = !!directory && e.files.every(row => folder(row.path) === directory);
  const expandable = e.files.filter(row => row.excerpts.length);
  const field = "evidence:" + item;
  const jumpField = "fileIndex:" + item;
  const [finding, setFinding] = useState(() => memory?.fields[jumpField] === true);
  const [open, setOpen] = useState(() => {
    const saved = memory?.fields[field];
    if (Array.isArray(saved)) return new Set(strings(saved));
    if (inlineExcerpts) return new Set<string>();
    // A pair of short, related edits can be read together without opening a second row.
    if (review.privateRuntime && e.files.length === 2 && e.files.every(shortExample)) {
      return new Set(e.files.map(row => row.path));
    }
    return new Set(e.open === null ? [] : [e.open]);
  });
  const allShown = expandable.every(row => open.has(row.path));
  const remember = (next: Set<string>) => {
    setOpen(next);
    memory?.patch({ [field]: [...next] });
  };
  const expand = (path: string, value: boolean) => {
    const next = new Set(open);
    if (value) next.add(path);
    else next.delete(path);
    remember(next);
  };
  const settled = review.review.settledAt !== null;
  const pair = (shot: Shot<StoredImage>, index: number) => <ShotPair key={index} api={api} shot={shot} index={index} viewing={shotViewing(index)} onOpen={onShot} base={base} tip={tip} />;
  const parts: Record<EvidencePart, ReactNode> = {
    pictures: (
      <Part key="pictures" icon={<ImageIcon aria-hidden className="size-3.5" />} title="Pictures" data-evidence="pictures">
        {earlier && <span className="text-xs font-medium text-fg-muted" data-no-dive data-earlier-revision>Earlier revision</span>}
        <div className="grid min-w-0 gap-3" {...sectionAttr("shot")}>
          {e.first !== null && pair(e.first, 0)}
          {e.reason !== null && (
            <p className="flex items-start gap-1.5 text-xs text-fg-muted" data-no-shots>
              {e.first === null && <ImageOff aria-hidden className="size-3.5 shrink-0" />}
              <span>
                <Prose text={e.reason} />
              </span>
            </p>
          )}
          <SectionDives section="shot" />
        </div>
        {e.showMore && (
          <div className="grid min-w-0 gap-4" {...sectionAttr("shots")}>
            {e.more.map((shot, i) => pair(shot, i + 1))}
            <SectionDives section="shots" />
          </div>
        )}
      </Part>
    ),
    steps: (
      <Part key="steps" icon={<Footprints aria-hidden className="size-3.5" />} title="See it yourself" data-evidence="steps">
        {earlier && <span className="text-xs font-medium text-fg-muted" data-no-dive data-earlier-revision>Earlier revision</span>}
        <div className="grid min-w-0 gap-3" {...sectionAttr("steps")}>
          {e.steps !== null ? <StepsList steps={e.steps} /> : <p className="text-base text-fg-muted">Nothing here now.</p>}
          <SectionDives section="steps" />
        </div>
      </Part>
    ),
    files: (
      <Part key="files" icon={<Code2 aria-hidden className="size-3.5" />} title={e.parts.length > 1 && !review.privateRuntime ? "Files" : undefined} data-evidence="files">
        <div className="grid min-w-0 gap-3" {...sectionAttr("files")} data-section-holds={IN_FILE_ROWS.join(" ")}>
          {review.git.kind !== "ok" && (
            <p className="text-sm text-fg-muted">{settled ? "Restore this review to compare files." : "Git is unavailable. File comparisons and line counts are missing."}</p>
          )}
          {preview && (!continuous || !simple || preview.rows.get(e.files[0]!.path)?.matched !== 0) && <p data-no-dive data-item-coverage className="text-sm leading-relaxed text-fg-muted">
            {preview.pattern && <span className="text-fg" data-matching-examples>{preview.pattern} </span>}
            {preview.description}
          </p>}
          {(e.files.length >= LONG_LIST || (review.privateRuntime && expandable.length > 2)) && <div data-no-dive className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
            {review.privateRuntime && expandable.length > 2 && <button type="button" className="rounded-sm text-sm font-medium text-accent outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
              data-expand-evidence aria-expanded={allShown} onClick={() => remember(new Set(allShown ? [] : expandable.map(row => row.path)))}>
              {allShown ? "Collapse all examples" : "Expand all examples"}
            </button>}
            {e.files.length >= LONG_LIST && <button type="button" className="rounded-sm text-sm font-medium text-accent outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
              aria-expanded={finding} onClick={() => { setFinding(!finding); memory?.patch({ [jumpField]: !finding }); }}>
              {finding ? "Close file search" : "Jump to a file"}
            </button>}
          </div>}
          {e.files.length >= LONG_LIST && finding && <div data-no-dive>
            <References target="jump-file" name="Search evidence files" memory={memory} scope={"jump:" + item}
              rows={e.files.map((row, i) => ({
                id: row.path, label: row.path, group: folder(row.path), search: row.note ?? undefined,
                open: () => {
                  const el = list.current?.children[i];
                  if (!(el instanceof HTMLElement)) return;
                  if (row.excerpts.length) expand(row.path, true);
                  el.focus({ preventScroll: true });
                  el.scrollIntoView({ block: "start" });
                },
              }))} />
          </div>}
          {grouped && <bdi className="font-mono text-xs text-fg-muted wrap-anywhere" data-no-dive>{directory}/</bdi>}
          <ul ref={list} className="grid min-w-0">
            {e.files.map((row) => (
              <FileLine
                key={row.path}
                row={row}
                earlier={earlier}
                sharedRevision={sharedRevision}
                changed={changed.has(row.path)}
                quiet={!!review.privateRuntime}
                grouped={grouped}
                links={links}
                preview={preview}
                compact={row.excerpts.length === 1 && (!row.excerpts[0]!.caption || introductoryText.includes(row.excerpts[0]!.caption))}
                gitLine={review.git.kind === "ok"}
                open={open.has(row.path)}
                onOpen={(next) => expand(row.path, next)}
                viewing={diffOn(row.path)}
                onDiff={onDiff}
              />
            ))}
          </ul>
          {IN_FILE_ROWS.map((id) => (
            <div key={id} className="grid min-w-0 empty:hidden" {...sectionAttr(id)}>
              <SectionDives section={id} />
            </div>
          ))}
          <SectionDives section="files" />
        </div>
      </Part>
    ),
  };
  return (
    <PageSection heading="Evidence" data-inline-evidence={simple || undefined} meta={<span className="flex flex-wrap items-baseline gap-x-3 gap-y-1" data-no-dive>
      {!!e.meta && !preview?.pattern && <span>{e.meta}</span>}
      {revision}
    </span>} {...sectionAttr("evidence")}>
      {e.none !== null && (
        <p className="max-w-measure text-base text-fg-muted" data-no-evidence>
          <Prose text={e.none} />
        </p>
      )}
      {e.parts.length > 0 && <div className="grid min-w-0 gap-4">{e.parts.map((part) => parts[part])}</div>}
      <SectionDives section="evidence" />
    </PageSection>
  );
}
