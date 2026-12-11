import { ArrowRight, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "cn";
import type { AddedSection, AddedSectionType, Diagram as DiagramOf, DiagramSide, ItemContent, ItemView, Quote, StoredImage } from "../core/types";
import type { Api } from "./api";
import { SectionDives } from "./Dives";
import { Absent, BlobImage, PageSection, Prose } from "./page";
import { sectionAttr, type AddedView } from "./sections";
import { Tag } from "./status";
import { useDark } from "./useBlob";

/** What a section's drawing reads beyond its own entry: the item, the review's base and tip, and the costs a `Costs` shows. */
export type Drawing = { readonly api: Api; readonly item: ItemView; readonly base: string; readonly tip: string; readonly costs: readonly number[] };

/** A list of sentences at the body's size, its markers in `mark` when they carry a meaning. */
function List({ items, mark }: { items: readonly string[]; mark?: "warning" }) {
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

function QuoteBlock({ quote: q }: { quote: Quote }) {
  const meta = [q.date, q.source].filter((x): x is string => x !== null).join(" · ");
  return q.answer !== null ? (
    <div className="grid max-w-measure min-w-0 gap-0.5 border-l-2 border-success pl-3" data-quote="said">
      {q.question !== null && (
        <span className="text-base text-fg-muted">
          Asked: <Prose text={q.question} />
        </span>
      )}
      <span className="text-base">
        You: <q className="font-semibold">{q.answer}</q>
      </span>
      {meta !== "" && <span className="text-xs text-fg-muted wrap-anywhere">{meta}</span>}
    </div>
  ) : (
    <div className="grid max-w-measure min-w-0 gap-0.5 border-l-2 border-warning pl-3" data-quote="recorded">
      <span className="text-base text-fg-muted">Recorded as your decision, without your words</span>
      {q.question !== null && (
        <span className="text-base">
          <Prose text={q.question} />
        </span>
      )}
      {meta !== "" && <span className="text-xs text-fg-muted wrap-anywhere">{meta}</span>}
    </div>
  );
}

/** What the user ruled, in their words, and what was decided without them. The row of Also on file draws it too. */
export function Ruling({ content: c }: { content: ItemContent<StoredImage> }) {
  return (
    <>
      {c.quotes.map((q, i) => (
        <QuoteBlock key={i} quote={q} />
      ))}
      {c.notRuled.length > 0 && (
        <div className="grid min-w-0 gap-1.5">
          <p className="text-base font-medium">Decided without a ruling</p>
          <List items={c.notRuled} />
        </div>
      )}
    </>
  );
}

/** How the item got here, and how many versions of it came before. The row of Also on file draws it too. */
export function History({ item }: { item: ItemView }) {
  const earlier = item.history.length;
  return (
    <>
      {item.content.history !== null && (
        <p className="max-w-measure text-base/relaxed wrap-anywhere">
          <Prose text={item.content.history} />
        </p>
      )}
      {earlier > 0 && <p className="text-xs text-fg-muted">{`${earlier} earlier version${earlier === 1 ? "" : "s"}`}</p>}
    </>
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

/** How the pieces fit, before and after. The row of Also on file draws it too. */
export function Diagram({ api, arch, base, tip }: { api: Api; arch: DiagramOf<StoredImage>; base: string; tip: string }) {
  const dark = useDark();
  return (
    <>
      {arch.caption !== null && (
        <p className="max-w-measure text-base/relaxed wrap-anywhere">
          <Prose text={arch.caption} />
        </p>
      )}
      <DiagramBox api={api} side={arch.before} label={`Before · ${base}`} dark={dark} absent="Nothing here before." />
      <DiagramBox api={api} side={arch.after} label={`After · ${tip}`} dark={dark} absent="Nothing here now." />
    </>
  );
}

/** One side of a `BeforeAfter`, under the branch it is true on. */
function Side({ label, text, was }: { label: string; text: string; was: boolean }) {
  return (
    <div className="grid min-w-0 content-start gap-1" data-side-of={was ? "before" : "after"}>
      <span className="text-xs text-fg-muted wrap-anywhere">{label}</span>
      <p className={cn("text-base/relaxed wrap-anywhere", was && "text-fg-muted")}>
        <Prose text={text} />
      </p>
    </div>
  );
}

type Body<T extends AddedSectionType> = (props: { readonly section: Extract<AddedSection, { readonly type: T }>; readonly at: Drawing }) => ReactNode;

/**
 * The registry: the component that draws each type of the catalog. Each owns its layout, and every word an agent wrote
 * goes through `Prose`, so a code span is a chip wherever it is written.
 */
const BODY: { readonly [T in AddedSectionType]: Body<T> } = {
  Costs: ({ at }) => <List items={at.costs.map((i) => at.item.content.cons[i] ?? "")} mark="warning" />,
  BeforeAfter: ({ section, at }) => (
    // Side by side while the page is wide enough to hold the outline, and one over the other in a narrower column.
    <div className="grid min-w-0 gap-3 @outline:grid-sides @outline:gap-4" data-sides>
      <Side label={`Before · ${at.base}`} text={section.before} was />
      <ArrowRight aria-hidden className="mt-6 hidden size-4 text-fg-muted @outline:block" />
      <Side label={`After · ${at.tip}`} text={section.after} was={false} />
    </div>
  ),
  Table: ({ section }) => (
    <table className="w-full min-w-0 table-fixed border-collapse text-left text-base/relaxed">
      <thead>
        <tr className="border-b border-border">
          {section.columns.map((column, i) => (
            <th key={i} scope="col" className="py-1.5 pr-4 text-xs font-medium text-fg-muted last:pr-0">
              <Prose text={column} />
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {section.rows.map((row, i) => (
          <tr key={i} className="border-b border-border last:border-b-0">
            {row.map((cell, j) => (
              <td key={j} className={cn("py-2 pr-4 align-top wrap-anywhere last:pr-0", j === 0 && "text-fg-muted")}>
                <Prose text={cell} />
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  ),
  Points: ({ section }) => <List items={section.points} />,
  Diagram: ({ at }) => at.item.content.arch !== null && <Diagram api={at.api} arch={at.item.content.arch} base={at.base} tip={at.tip} />,
  Ruling: ({ at }) => <Ruling content={at.item.content} />,
  History: ({ at }) => <History item={at.item} />,
  Note: ({ section }) => (
    <p className="max-w-measure text-base/relaxed text-fg-muted wrap-anywhere">
      <Prose text={section.text} />
    </p>
  ),
};

/** The body of one added section, by the registry. */
function bodyOf(section: AddedSection, at: Drawing): ReactNode {
  const draw = BODY[section.type] as Body<AddedSectionType>;
  return draw({ section, at });
}

/**
 * The sections the item's agent added, after Needs you and in the agent's order. Each is the page's own block, under its
 * title or its field's heading, with the tag that says the agent added it, and ends with the dives made in it.
 */
export function AddedSections({ added, at }: { added: readonly AddedView[]; at: Drawing }) {
  return added.map((view) => (
    <PageSection
      key={view.id}
      heading={<Prose text={view.heading} />}
      icon={view.section.type === "Costs" ? <TriangleAlert aria-hidden className="size-4 shrink-0 text-warning" /> : undefined}
      tag={<Tag data-added-tag>Added by the agent</Tag>}
      {...sectionAttr(view.id)}
      data-added={view.section.type}
    >
      {bodyOf(view.section, at)}
      <SectionDives section={view.id} />
    </PageSection>
  ));
}
