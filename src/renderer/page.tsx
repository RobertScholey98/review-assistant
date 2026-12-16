import { ImageOff } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "cn";
import { Code } from "@/components/ui/kbd";
import { Skeleton } from "@/components/ui/skeleton";
import type { FileChange, StoredImage } from "../core/types";
import { proseSpans } from "../core/voice";
import type { Api } from "./api";
import { useBlob } from "./useBlob";

/**
 * One section of a review page: a card on the page's canvas, under its heading. `aside` sits at the heading's end, such
 * as a count or one action. The heading takes the focus as a PageSection's does, so the outline can move the focus to it.
 */
export function Section({
  heading,
  aside,
  note,
  children,
  ...data
}: {
  heading: ReactNode;
  aside?: ReactNode;
  /** A muted line under the heading, saying how to read the section. */
  note?: ReactNode;
  children: ReactNode;
} & { id?: string } & { [attr: `data-${string}`]: unknown }) {
  return (
    <section className="grid min-w-0 gap-3 rounded-lg bg-card p-4 shadow-xs ring-1 ring-border" {...data}>
      <div className="grid gap-1">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="min-w-0 rounded-sm text-base font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring" tabIndex={-1} data-section-heading>
            {heading}
          </h2>
          {aside !== undefined && <div className="ml-auto flex shrink-0 items-center gap-2">{aside}</div>}
        </div>
        {note !== undefined && <p className="text-xs text-fg-muted">{note}</p>}
      </div>
      {children}
    </section>
  );
}

/** How a block of an item page stands out: a card, the one block that takes the accent, or a quiet outline. */
const PAGE_SECTION_TONE = {
  plain: "bg-card shadow-xs ring-1 ring-border",
  accent: "accent-wash ring-1 ring-accent",
  quiet: "ring-1 ring-border",
} as const;

/**
 * A named block of an item page: its heading, numbered on the three blocks every item has, over a rule, then its body.
 * `tag` sits right after the heading, as "Added by the agent" does, and `meta` at the heading's end in small print, or under
 * the heading where the column has no room for both. The heading takes the focus when the dive the user removed was the
 * last thing in the block, so it can hold the focus without a key reaching it.
 */
export function PageSection({
  heading,
  n,
  icon,
  tag,
  meta,
  tone = "plain",
  children,
  ...data
}: {
  heading: ReactNode;
  n?: number;
  icon?: ReactNode;
  tag?: ReactNode;
  meta?: ReactNode;
  tone?: keyof typeof PAGE_SECTION_TONE;
  children: ReactNode;
} & { [attr: `data-${string}`]: unknown }) {
  return (
    <section className={cn("grid min-w-0 gap-4 rounded-lg px-5 pt-4 pb-5", PAGE_SECTION_TONE[tone])} data-reading-section {...data}>
      <div className={cn("flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-b pb-3", tone === "accent" ? "border-accent" : "border-border")}>
        <div className="flex min-w-fit grow basis-0 items-center gap-3" data-section-title>
          {n !== undefined && (
            <span aria-hidden className="grid size-5 shrink-0 place-items-center rounded-full bg-fg text-xs font-semibold text-canvas">
              {n}
            </span>
          )}
          {icon}
          <h2 className={cn("min-w-0 rounded-sm text-lg font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring", tone === "quiet" && "text-fg-muted")} tabIndex={-1} data-section-heading>
            {heading}
          </h2>
          {tag}
        </div>
        {meta !== undefined && (
          <span className="min-w-0 text-xs text-fg-muted" data-section-meta>
            {meta}
          </span>
        )}
      </div>
      {children}
    </section>
  );
}

/** A dashed box that says what isn't there, where a picture or a piece of code would be. */
export function Absent({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("grid min-h-shot place-items-center rounded-md border border-dashed border-border-strong p-4 text-center text-sm text-fg-muted", className)}>{children}</div>;
}

/**
 * A stored picture, shown through <img> from an object URL. It holds its room while it loads and says so when it can't
 * be had. An SVG goes through the same <img>, so a diagram can never run script in the window.
 */
export function BlobImage({ api, image, alt, className }: { api: Api; image: StoredImage; alt: string; className?: string }) {
  const blob = useBlob(api, image.blob);
  if (blob.kind === "loading") return <Skeleton className="min-h-shot w-full" data-image-loading />;
  if (blob.kind === "failed") {
    return (
      <Absent>
        <span className="flex items-center gap-2">
          <ImageOff aria-hidden className="size-4" />
          The picture didn't load.
        </span>
      </Absent>
    );
  }
  return <img src={blob.url} alt={alt} loading="lazy" draggable={false} className={className} data-image={image.name} />;
}

/** A file's lines added and removed, as git counts them. */
export function Lines({ change, className }: { change: Pick<FileChange, "added" | "removed" | "binary">; className?: string }) {
  if (change.binary) return <span className={cn("shrink-0 text-xs text-fg-muted", className)}>binary</span>;
  return (
    <span className={cn("flex shrink-0 gap-1.5 text-xs tabular-nums", className)} data-lines>
      <span className="text-success">+{change.added.toLocaleString("en-GB")}</span>
      <span className="text-danger">−{change.removed.toLocaleString("en-GB")}</span>
    </span>
  );
}

/** A box of code under a label, a line to a row. `kept` are the lines a change left alone, and every other line takes `tint`. */
export function CodeBox({ label, text, kept = null, tint }: { label: string; text: string; kept?: ReadonlySet<number> | null; tint?: string }) {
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

/** A repo path in the code face. It breaks anywhere rather than run out of its box. */
export function PathText({ path, className }: { path: string; className?: string }) {
  return <span className={cn("min-w-0 font-mono text-xs wrap-anywhere", className)}>{path}</span>;
}

/** Words an agent wrote, with what it put between backticks drawn as code. */
export function Prose({ text }: { text: string }): ReactNode {
  return proseSpans(text).map((span, i) => (span.code ? <Code key={i}>{span.text}</Code> : span.text));
}

/** A list of sentences at the body's size, as costs, what speaks for the item and an agent's points are. `mark` colours the markers when they carry a meaning. */
export function Points({ items, mark }: { items: readonly string[]; mark?: "warning" }) {
  return (
    <ul className={cn("grid max-w-measure min-w-0 list-disc gap-1.5 pl-5 text-base/relaxed", mark === "warning" && "marker:text-warning")}>
      {items.map((text, i) => (
        <li key={i} className="min-w-0 wrap-anywhere">
          <Prose text={text} />
        </li>
      ))}
    </ul>
  );
}
