import { ArrowUpRight, ChevronRight, Code2, Footprints, ImageIcon, ImageOff } from "lucide-react";
import { useId, useMemo, useState, type ReactNode } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Count } from "@/components/ui/count";
import type { Excerpt, ReviewView, Shot, Steps, StoredImage, TestRef } from "../core/types";
import { plainProse } from "../core/voice";
import type { Api } from "./api";
import { lineDiff } from "./diff";
import { SectionDives } from "./Dives";
import { Absent, BlobImage, CodeBox, Lines, PageSection, PathText, Prose } from "./page";
import { IN_FILE_ROWS, sectionAttr, type EvidencePart, type EvidenceView, type FileRow } from "./sections";
import { Tag } from "./status";
import type { Side } from "./Viewer";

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

type Sources = {
  available: readonly string[];
  line: (excerpt: Excerpt) => number | null;
  open: (path: string, from: HTMLElement, line?: number) => void;
};

function ExcerptBlock({ excerpt: x, base, links }: { excerpt: Excerpt; base: string; links?: Sources }) {
  const line = links?.line(x);
  const [keptBefore, keptAfter] = useMemo(() => (x.before !== null && x.after !== null ? lineDiff(x.before.split("\n"), x.after.split("\n")) : [null, null]), [x.before, x.after]);
  return (
    <div className="grid min-w-0 gap-2" data-excerpt={x.file}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="min-w-0 text-base wrap-anywhere"><Prose text={x.caption} /></p>
        {line && links && <Button variant="ghost" size="xs" onClick={(e) => links.open(x.file, e.currentTarget, line)}
          aria-label={"Open " + x.file + " at line " + line} data-excerpt-location={line}>Line {line}<ArrowUpRight aria-hidden /></Button>}
      </div>
      <div className={cn("grid gap-3", (!links || x.before && x.after) && "grid-pair")}>
        {links && x.before === null ? null : x.before === null ? <Absent>{`New: nothing here on ${base}.`}</Absent> : <CodeBox label="Before" text={x.before} kept={keptBefore} tint="diff-del" />}
        {links && x.after === null ? null : x.after === null ? <Absent>Removed: nothing here now.</Absent> : <CodeBox label="After" text={x.after} kept={keptAfter} tint="diff-add" />}
      </div>
    </div>
  );
}

function TestBlock({ test: t, index }: { test: TestRef; index: number }) {
  return (
    <div className="grid min-w-0 gap-1" data-test={index}>
      <span className="flex min-w-0 items-start gap-2 text-base">
        <Tag>{t.kind ?? "test"}</Tag>
        <span className="min-w-0 wrap-anywhere">{t.name}</span>
      </span>
      <span className="text-base text-fg-muted wrap-anywhere">
        <Prose text={t.proves} />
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
function Part({ icon, title, count, children, ...data }: { icon: ReactNode; title: string; count?: number; children: ReactNode } & { [attr: `data-${string}`]: unknown }) {
  return (
    <div className="grid min-w-0 gap-3 border-t border-border pt-4 first:border-t-0 first:pt-0" {...data}>
      <h3 className="flex items-center gap-1.5 text-base font-medium text-fg-muted">
        {icon}
        {title}
        {count !== undefined && <Count>{count}</Count>}
      </h3>
      {children}
    </div>
  );
}

/** Steps to see the change: what to do once first, each step numbered, and what the user should then see. */
function StepsList({ steps }: { steps: Steps }) {
  return (
    <>
      {steps.setup !== null && (
        <p className="text-xs text-fg-muted">
          <Prose text={steps.setup} />
        </p>
      )}
      <ol className="grid min-w-0 gap-2">
        {steps.do.map((step, i) => (
          <li key={i} className="flex min-w-0 items-start gap-3 text-base">
            <span aria-hidden className="grid size-5 shrink-0 place-items-center rounded-full bg-muted text-xs text-fg-muted">
              {i + 1}
            </span>
            <span className="min-w-0 wrap-anywhere">
              <Prose text={step} />
            </span>
          </li>
        ))}
      </ol>
      <p className="max-w-measure rounded-md bg-muted px-3 py-2 text-base wrap-anywhere">
        <span className="font-semibold">You should see</span> <Prose text={steps.see} />
      </p>
    </>
  );
}

/**
 * One of the item's files: its path, its line counts, what shows it and Full diff on one line, its note under them, and
 * the excerpts and tests that show it when the row is open. A row that nothing shows has nothing to open.
 */
function FileLine({ row, base, gitLine, open, onOpen, viewing, onDiff, links }: { links?: Sources; row: FileRow; base: string; gitLine: boolean; open: boolean; onOpen: (open: boolean) => void; viewing: boolean; onDiff: (path: string, from: HTMLElement) => void }) {
  const opens = row.excerpts.length + row.tests.length > 0;
  const available = links?.available.includes(row.path);
  const body = useId();
  return (
    <li className="grid min-w-0 gap-1 border-t border-border py-3 first:border-t-0 first:pt-0 last:pb-0" data-file={row.path} data-file-row={open ? "open" : "shut"}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        {opens ? (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? body : undefined}
            onClick={() => onOpen(!open)}
            className="group/row flex min-w-path grow basis-0 items-center gap-1.5 rounded-sm text-left outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-ring"
            data-file-toggle
          >
            <ChevronRight aria-hidden className={cn("size-3.5 shrink-0 text-fg-muted transition-transform", open && "rotate-90")} />
            <PathText path={row.path} className="font-semibold" />
          </button>
        ) : (
          <span className="flex min-w-path grow basis-0 items-center gap-1.5">
            <span aria-hidden className="size-3.5 shrink-0" />
            <PathText path={row.path} className="font-semibold" />
          </span>
        )}
        <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-x-3 gap-y-1" data-file-aside>
          {row.change !== null ? <Lines change={row.change} /> : available ? <span className="text-xs text-fg-muted">Unchanged</span> : row.listed && gitLine && <span className="shrink-0 text-xs text-fg-muted">No longer changed</span>}
          {row.shownBy && !open && <span className="text-xs text-fg-muted">{row.shownBy}</span>}
          {(row.change !== null || available) && (
            <Button size="xs" aria-pressed={viewing} aria-label={`Full file for ${row.path}`} onClick={(e) => {
              if (links && !row.change && !viewing) links.open(row.path, e.currentTarget);
              else onDiff(row.path, e.currentTarget);
            }} data-diff-open={row.path}>
              Full file
            </Button>
          )}
        </div>
      </div>
      {row.note !== null && (
        <p className="pl-5 text-xs text-fg-muted wrap-anywhere" data-file-note>
          <Prose text={row.note} />
        </p>
      )}
      {open && opens && (
        <div id={body} className="mt-2 ml-5 grid min-w-0 gap-4 rounded-lg bg-muted p-3">
          {row.excerpts.length > 0 && (
            <div className="grid min-w-0 gap-4" {...sectionAttr("excerpts")}>
              {row.excerpts.map((x, i) => (
                <ExcerptBlock key={i} excerpt={x} base={base} links={links} />
              ))}
            </div>
          )}
          {row.tests.length > 0 && (
            <div className="grid min-w-0 gap-3" {...sectionAttr("tests")}>
              {row.tests.map((t, i) => (
                <TestBlock key={i} test={t} index={i} />
              ))}
            </div>
          )}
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
  evidence: e,
  links,
  shotViewing,
  onShot,
  diffOn,
  onDiff,
}: {
  api: Api;
  review: ReviewView;
  evidence: EvidenceView;
  links?: Sources;
  /** The side the panel shows of a pair, by the pair's index. */
  shotViewing: (index: number) => Side | null;
  onShot: (index: number, side: Side, from: HTMLElement) => void;
  diffOn: (path: string) => boolean;
  onDiff: (path: string, from: HTMLElement) => void;
}) {
  const { base, tip } = review.review;
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(e.open === null ? [] : [e.open]));
  const settled = review.review.settledAt !== null;
  const pair = (shot: Shot<StoredImage>, index: number) => <ShotPair key={index} api={api} shot={shot} index={index} viewing={shotViewing(index)} onOpen={onShot} base={base} tip={tip} />;
  const parts: Record<EvidencePart, ReactNode> = {
    pictures: (
      <Part key="pictures" icon={<ImageIcon aria-hidden className="size-3.5" />} title="Pictures" data-evidence="pictures">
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
        <div className="grid min-w-0 gap-3" {...sectionAttr("steps")}>
          {e.steps !== null ? <StepsList steps={e.steps} /> : <p className="text-base text-fg-muted">Nothing here now.</p>}
          <SectionDives section="steps" />
        </div>
      </Part>
    ),
    files: (
      <Part key="files" icon={<Code2 aria-hidden className="size-3.5" />} title="The files" count={e.files.length} data-evidence="files">
        <div className="grid min-w-0 gap-3" {...sectionAttr("files")} data-section-holds={IN_FILE_ROWS.join(" ")}>
          {review.git.kind !== "ok" && (
            <p className="text-xs text-fg-muted">{settled ? "This review is settled, so git isn't read for it, and line counts and diffs are missing." : "Git can't be read just now, so line counts and diffs are missing."}</p>
          )}
          <ul className="grid min-w-0">
            {e.files.map((row) => (
              <FileLine
                key={row.path}
                row={row}
                links={links}
                base={base}
                gitLine={review.git.kind === "ok"}
                open={open.has(row.path)}
                onOpen={(next) => setOpen((before) => new Set(next ? [...before, row.path] : [...before].filter((path) => path !== row.path)))}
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
    <PageSection heading="Evidence" meta={e.parts.length > 1 ? e.meta : undefined} {...sectionAttr("evidence")}>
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
