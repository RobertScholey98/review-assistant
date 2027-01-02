import { useContext, useId, useRef, useState, type ReactNode } from "react";
import { Check, FlaskConical, ArrowUpRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Code } from "@/components/ui/kbd";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Hint } from "@/components/ui/tooltip";
import { storySection, type Story } from "../../core/reading";
import type { ChainAnchor, ItemView } from "../../core/types";
import { plainProse, proseSpans } from "../../core/voice";
import { ExcerptBlock, TestBlock } from "../Evidence";
import type { Api } from "../api";
import type { ReviewMemory } from "../navigation/storage";
import { LearnContext } from "../learning/Learning";
import { learnHint } from "../learning/model";
import { sendOnChord } from "../sendOnChord";
import { useUnsaved } from "../closing";
import { PendingComment, composerField, composerSurface } from "../feedback/Composer";
import { converse, seenIn, sendingOf, type CommentIntent, type Context, type Sending } from "../feedback/conversation";
import { sectionAttr } from "../sections";
import { Feedback, ReadingPreferences } from "./Preferences";
import { exampleIndex } from "./content";
import { excerptRows, type Sources } from "./excerpt";
import { suiteEvidence } from "./verification";
import { focused } from "../panes/windows";

type Host = Context & {api: Api; item: ItemView};
type Block = NonNullable<Story["blocks"]>[number];

export function Passage({ text, story }: {text:string; story?:Story}) {
  return <>{proseSpans(text).map(({code,text}, i) => {
    const link = story?.docs?.find(d => d.term === text);
    const words = code ? <Code key={i}>{text}</Code> : text;
    return link ? <a key={i} href={link.url} aria-label={text + " documentation on " + new URL(link.url).hostname} target="_blank" rel="noopener noreferrer"
      className="rounded-sm decoration-fg-muted underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring">{words}</a> : words;
  })}</>;
}

function editable({review}:Host) {
  return (review.ownership !== "peer") && !review.review.settledAt;
}
function Proposal({ host, label, words, about }: {host: Host; label:string; words:string; about?:ChainAnchor}) {
  const editor = useRef<HTMLTextAreaElement>(null);
  const hint = useId();
  // `sending` is the send the words last went out as, kept until it is answered, so the same words sent again are the same comment.
  const [draft, set] = useState<{text:string; from:string; seen:ReturnType<typeof seenIn>; revision:number; sending?:Sending}>();
  const [error, fail] = useState("");
  const [busy, pending] = useState(false);
  // Against the words it opened with: the suggestion can change under an open draft.
  useUnsaved(editable(host) && draft !== undefined && draft.text !== draft.from);
  if (!editable(host)) return null;
  const submit = async (intent: CommentIntent) => {
    if (!draft || busy || !draft.text.trim()) return;
    if (draft.revision !== host.item.revision.n || draft.seen?.tip !== seenIn(host.review)?.tip)
      return fail("The item changed. Reopen the suggestion before sending.");
    pending(true);
    try {
      const sending = sendingOf(draft.sending, draft.text.trim(), intent.access + (intent.now ? "/send" : "/save"));
      set({...draft, sending});
      const result = await converse(host,about ?? {kind:"item",item:host.item.id},sending.words,{...intent,seen:draft.seen,operation:sending.operation});
      if (!("refused" in result)) set(undefined);
      else {
        // A refusal of the words as they stand is an answer, so sending them again is a new send.
        if (result.refused.rejected) set(now => now && {...now, sending: undefined});
        fail(result.refused.why);
      }
    } finally { pending(false); }
  };
  return <>
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1" data-no-dive>
      <Button variant="outline" size="xs" data-propose={label} aria-haspopup="dialog" aria-describedby={hint} onClick={() => {
        fail(""); set({text:words,from:words,seen:seenIn(host.review),revision:host.item.revision.n});
      }}>{label}</Button>
      <span id={hint} className={label === "Apply fix" ? "text-sm text-fg-muted" : "sr-only"}>Opens an editable draft comment</span>
    </div>
    {draft && <Dialog open onOpenChange={open => {if (!open && !busy) set(undefined);}}>
      <DialogContent size="form" initialFocus={editor} data-no-dive data-proposal>
        <DialogHeader heading="Comment on this item" />
        <DialogBody>
          <DialogDescription><Passage text={host.item.content.title} /></DialogDescription>
          <div className={composerSurface}>
            <Textarea ref={editor} className={composerField} disabled={busy} aria-label="Suggested comment" aria-describedby="proposal-action"
              onKeyDown={e => {
                if (!e.nativeEvent.isComposing && !e.repeat) sendOnChord(e, () => void submit({ access: "change", now: false }));
              }}
              value={draft.text} onChange={e => set({...draft,text:e.target.value})} />
            {error && <p role="alert" className="text-warning">{error}</p>}
            <PendingComment id="proposal-action" text={draft.text} sending={busy} add={() => void submit({ access: "change", now: false })} />
          </div>
        </DialogBody>
        <DialogFooter><Button disabled={busy} variant="ghost" onClick={() => set(undefined)}>Cancel</Button></DialogFooter>
      </DialogContent>
    </Dialog>}
  </>;
}

function Example({ block, host, memory, field }: {
  block: Extract<Block, { kind: "example" }>; host: Host; memory?: ReviewMemory; field: string;
}) {
  const [index, pick] = useState(() => exampleIndex(block.cases, memory?.fields[field]));
  const selected = block.cases[index]!;
  const earlier = host.item.freshness === "behind";
  return <figure className="grid min-w-0 gap-2 rounded-lg bg-muted p-3" data-story-example>
    <figcaption className="flex min-w-0 items-baseline justify-between gap-2 text-base font-medium">
      <span className="min-w-0"><Passage text={block.title} /></span><span className="text-xs font-normal text-fg-muted" data-no-dive>{earlier ? "Earlier illustration" : "Illustration"}</span>
    </figcaption>
    <div className="flex flex-wrap gap-1" data-no-dive role="group" aria-label={block.title}>
      {block.cases.map((c, i) => {
        const differs = c.before !== undefined && c.before !== c.after;
        return <Button size="xs" variant={i === index ? "outline" : "ghost"} key={i} aria-pressed={i === index}
          aria-description={differs ? "The before and after results differ." : undefined}
          onClick={() => { pick(i); memory?.patch({ [field]: i }); }}>
          <Check aria-hidden className={i === index ? "text-accent" : "invisible"} />
          <span className="min-w-0 whitespace-normal wrap-anywhere">{c.label}</span>
          {differs && <span aria-hidden className="font-medium text-fg-muted" data-result-differs />}
        </Button>;
      })}
    </div>
    <div aria-live="polite" aria-atomic="true" className="grid min-w-0 gap-2 text-base wrap-anywhere">
      <div className="grid gap-x-3 gap-y-1" data-example-output>
        <span className="text-xs text-fg-muted" data-no-dive>Input</span>
        <div className="font-mono text-sm whitespace-pre-wrap">{selected.input}</div>
        {selected.before && <p className="contents text-fg-muted"><span className="text-xs">Before</span><span>{selected.before}</span></p>}
        <p className="contents"><span className="text-xs text-fg-muted">{earlier ? "After" : "Now"}</span><span className="font-medium">{selected.after}</span></p>
      </div>
      {selected.explanation && <p><Passage text={selected.explanation} story={host.item.content.story} /></p>}
    </div>
    {editable(host) && <div><Proposal host={host} label="Request test" words={"Please check existing coverage for “"+block.title+"” ("+selected.label+"). With "+selected.input+", the example shows "+selected.after+" Check the intended behaviour against the code before writing the test. Flag any disagreement."} /></div>}
  </figure>;
}

/** Reveal newly opened text at the fold without moving a restored passage.
 * For long explanations leave the summary in reach above the first lines. */
function revealDetail(node: HTMLDetailsElement) {
  if (!node.open || node.firstElementChild !== focused(node)) return;
  const pane = node.closest<HTMLElement>("[data-page-scroll]");
  if (!pane) return;
  const frame = pane.getBoundingClientRect();
  const box = node.getBoundingClientRect();
  if (box.bottom <= frame.bottom) return;
  const inset = 8;
  const needed = box.bottom - frame.bottom + inset;
  // Prefer the start of a nearby block to a sliver of code at the top.
  const blocks = node.closest("[data-story]")?.children ?? [];
  const edge = frame.top + needed + inset;
  const next = Array.from(blocks, block => block.getBoundingClientRect().top).find(top => top >= edge);
  const shift = next !== undefined && next - edge < frame.height / 10 ? next - edge : 0;
  pane.scrollTop += Math.max(0, Math.min(needed + shift, box.top - frame.top - inset));
}

export function StoryBlocks({ host, links, wording, memory }: { wording?: Story; host: Host; links: Sources; memory?: ReviewMemory }) {
  const {story,excerpts} = host.item.content;
  if (!story?.blocks?.length) return null;
  // Surface the writer’s warning before long examples without renumbering
  // the original blocks used by comments and alternate wording.
  const blocks = story.blocks.map((block, i) => ({ block, i }));
  const first = blocks.findIndex(({ block }) => block.kind === "concern");
  if (first > 0) blocks.unshift(...blocks.splice(first, 1));
  const cited = new Set<string>();
  return <div className="grid min-w-0 gap-4 text-lg/relaxed wrap-anywhere" data-story>
    {blocks.map(({block,i}) => {
      // Use the original section even when concerns move or suggested wording is shown.
      const section = storySection(block, story.blocks!);
      const field = `story:${host.item.id}:${host.item.revision.n}:${section}`;
      const shown = wording?.blocks?.[i] ?? block;
      const words = "text" in shown && <Passage text={shown.text} story={story} />;
      let body: ReactNode;
      switch (block.kind) {
        case "paragraph": body = <p>{words}</p>; break;
        case "detail": body = <details open={memory?.fields[field] === true}
          ref={node => {
            // J can unmount this item before the browser dispatches toggle.
            if (!node || !memory) return;
            return () => {
              if (node.open !== (memory.fields[field] === true)) memory.patch({ [field]: node.open });
            };
          }}
          onToggle={event => {
            revealDetail(event.currentTarget);
            memory?.patch({ [field]: event.currentTarget.open });
          }}>
          <summary className="cursor-pointer rounded-sm py-1 text-base font-medium text-fg-muted hover:text-fg"><Passage text={block.title} /></summary>
          <p className="mt-1 pl-5">{words}</p>
        </details>; break;
        case "inference": body = <div className="grid gap-1"><p className="text-sm font-medium text-fg-muted">Inferred rationale</p>{words}</div>; break;
        case "example": body = <Example host={host} block={block} field={field} memory={memory} />; break;
        case "concern": body = <div className="grid gap-2">
          <p className="text-sm font-medium text-warning">Worth checking</p><p>{words}</p>
          {block.fix && <div className="grid justify-items-start gap-2 text-base"><p className="whitespace-pre-wrap"><span className="text-fg-muted">Suggested fix · </span><Passage text={block.fix} story={story} /></p><Proposal host={host} label="Apply fix" words={block.fix} /></div>}
        </div>; break;
        case "excerpt": {
          const x = excerpts[block.index];
          if (!x) return null;
          const directory = x.file.slice(0, x.file.lastIndexOf("/") + 1);
          const name = x.file.slice(directory.length);
          const repeated = cited.has(x.file) && !excerpts.some(other => other.file !== x.file && other.file.split("/").at(-1) === name);
          cited.add(x.file);
          const rows = excerptRows(x);
          const line = links.line(x, rows);
          body = <div className="grid min-w-0 gap-1">
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 text-xs" data-no-dive>
              <button type="button" className="flex min-w-0 items-center gap-1 rounded-sm py-1 text-left font-mono text-accent hover:underline"
                onClick={event => links.open(x.file, event.currentTarget, line ?? undefined)}
                aria-label={"Open " + x.file + (line ? " at line " + line : "")} data-no-dive data-excerpt-location={line ?? undefined}>
                <bdi className="min-w-0 wrap-anywhere">
                  <span className={repeated ? "sr-only" : "text-fg-muted"}>{directory}</span><wbr />
                  {name}{line && ":" + line}
                </bdi>
                <ArrowUpRight className="size-3 shrink-0" aria-hidden />
              </button>
              {host.item.freshness === "behind" && <span className="text-warning">Earlier example</span>}
            </div>
            <ExcerptBlock excerpt={x} compact={!x.caption} rows={rows} />
          </div>;
          break;
        }
      }
      return <div className="min-w-0" key={section} {...sectionAttr(section)} data-story-block={block.kind}>{body}</div>;
    })}
  </div>;
}

export function ReadingExtras({ host, onTests, open, tools }: {
  host: Host; onTests?: () => void; open: (file: string, from: HTMLElement) => void; tools?: ReactNode;
}) {
  const { review,item } = host;
  const prefs = useContext(ReadingPreferences);
  const learn = useContext(LearnContext);
  const [remember,set] = useState<string>();
  const {story,tests} = item.content;
  const topics = story?.learn ?? [];
  const facts = story?.knowledge?.filter(text=>!prefs?.settings.insights?.some(e=>e.project===review.project.id && e.text===text)) ?? [];
  const coverage = prefs?.settings.coverageSection !== false && (!!tests.length || !!story?.cases?.length);
  return <>
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-5 gap-y-2 empty:hidden" data-reading-resources>
      {coverage && <details className="min-w-0" data-reading-coverage onToggle={e => revealDetail(e.currentTarget)}>
        <summary className="cursor-pointer text-sm font-medium text-fg-muted hover:text-fg">Tests and coverage{item.freshness === "behind" && " · Earlier revision"}</summary>
        <div className="grid min-w-0 gap-4 pt-4">
          {!!tests.length && <div className="grid min-w-0 gap-4" {...sectionAttr("tests")}>{tests.map((t,i)=>
            <div key={i} className="grid gap-1"><button className="w-fit text-left font-mono text-xs text-fg-muted wrap-anywhere hover:underline" data-no-dive onClick={event=>open(t.file, event.currentTarget)}>{t.file}</button><TestBlock test={t} index={i}/></div>)}</div>}
          {story?.cases?.map((c,i)=><div key={i} className="grid justify-items-start gap-2 text-base"><p><span className="text-fg-muted">Suggested case · </span><Passage text={c} story={story} /></p><Proposal label="Request test" words={"Check existing tests and add a regression test if missing. "+c} host={host} /></div>)}
          <div className="flex flex-wrap items-center gap-3 text-xs text-fg-muted" data-no-dive>
            <span data-suite-evidence>{suiteEvidence(review)}</span>
            {!review.review.settledAt && onTests && <Button variant="ghost" size="xs" data-evidence-tests onClick={onTests}><FlaskConical />Tests</Button>}
          </div>
        </div>
      </details>}
      {!!facts.length && prefs && <details className="text-sm" data-no-dive onToggle={e => revealDetail(e.currentTarget)}>
        <summary className="cursor-pointer font-medium text-fg-muted hover:text-fg">Project knowledge</summary>
        {facts.map((fact,i)=><div key={i} className="mt-3 grid justify-items-start gap-1"><p data-project-fact><Passage text={fact} /></p>
          <Button variant="outline" size="xs" onClick={()=>set(fact)}>Remember for this project</Button></div>)}
        {remember && <Feedback api={host.api} review={review} item={item} reaction={{knowledge:remember,quote:""}} close={()=>set(undefined)} onSave={()=>{}} />}
      </details>}
      {tools && <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-fg-muted" data-no-dive data-reading-tools>
        {tools}
      </div>}
    </div>
    {!!topics.length && prefs?.settings.furtherLearning !== false && learn && !review.review.settledAt &&
      <section className="grid justify-items-start gap-2" data-no-dive data-further-learning>
        <h3 className="text-sm font-medium text-fg-muted">Further learning</h3>
        {topics.map((topic, i) => <Hint key={i} side="top" label={learnHint} >
          <button type="button" className="text-left text-base hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            aria-description={learnHint}
            onClick={() => learn.open({about:{kind:"item",item:item.id},seen:seenIn(review)},topic)}>{plainProse(topic)}</button>
        </Hint>)}
      </section>}
  </>;
}
