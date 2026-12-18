import { useContext, useState, type ReactNode } from "react";
import { FlaskConical, ArrowUpRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Code } from "@/components/ui/kbd";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { storySection, type Story } from "../../core/reading";
import type { ChainAnchor, ItemView } from "../../core/types";
import { plainProse, proseSpans } from "../../core/voice";
import { ExcerptBlock, TestBlock } from "../Evidence";
import type { Api } from "../api";
import { LearnContext } from "../learning/Learning";
import { CommentActions } from "../feedback/Composer";
import { converse, seenIn, type CommentIntent, type Context } from "../feedback/conversation";
import { sectionAttr } from "../sections";
import { Feedback, ReadingPreferences } from "./Preferences";
import { excerptRows, type Sources } from "./excerpt";
import { suiteEvidence } from "./verification";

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
  return review.privateRuntime && review.ownership !== "peer" && !review.review.settledAt;
}
function Proposal({ host, label, words, about }: {host: Host; label:string; words:string; about?:ChainAnchor}) {
  const [draft, set] = useState<{text:string; seen:ReturnType<typeof seenIn>; revision:number}>();
  const [access, select] = useState<CommentIntent["access"]>("change");
  const [error, fail] = useState("");
  const [busy, pending] = useState(false);
  if (!editable(host)) return null;
  const submit = async (intent: CommentIntent) => {
    if (!draft || busy || !draft.text.trim()) return;
    if (draft.revision !== host.item.revision.n || draft.seen?.tip !== seenIn(host.review)?.tip)
      return fail("The item changed. Reopen the suggestion before sending.");
    pending(true);
    try {
      const result = await converse(host,about ?? {kind:"item",item:host.item.id},draft.text.trim(),{...intent,seen:draft.seen});
      if ("refused" in result) fail(result.refused.why);
      else set(undefined);
    } finally { pending(false); }
  };
  return <>
    <Button variant="outline" size="xs" data-propose={label} data-no-dive onClick={() => {
      fail(""); select("change"); set({text:words,seen:seenIn(host.review),revision:host.item.revision.n});
    }}>{label}</Button>
    {draft && <Dialog open onOpenChange={open => {if (!open && !busy) set(undefined);}}>
      <DialogContent size="form" data-no-dive data-proposal>
        <DialogHeader heading="Comment on this item" />
        <DialogBody>
          <DialogDescription>{host.item.content.title}</DialogDescription>
          <Textarea disabled={busy} className="my-3" aria-label="Suggested comment" value={draft.text} onChange={e => set({...draft,text:e.target.value})} />
          {error && <p role="alert" className="text-warning">{error}</p>}
          <CommentActions review={host.review} id="proposal-action" access={access} select={select} text={draft.text} sending={busy} send={intent => void submit(intent)} />
        </DialogBody>
        <DialogFooter><Button disabled={busy} variant="ghost" onClick={() => set(undefined)}>Cancel</Button></DialogFooter>
      </DialogContent>
    </Dialog>}
  </>;
}

function Example({block,host}:{block:Extract<Block,{kind:"example"}>;host:Host}) {
  const [index,pick] = useState(0);
  const selected = block.cases[index] ?? block.cases[0]!;
  return <figure className="grid min-w-0 gap-3 rounded-lg border border-border p-4" data-story-example>
    <figcaption className="flex flex-wrap items-center justify-between gap-2 text-sm font-medium">
      <Passage text={block.title} /><span className="text-xs font-normal text-fg-muted" data-no-dive>Illustration</span>
    </figcaption>
    <div className="flex flex-wrap gap-1" data-no-dive role="group" aria-label={block.title}>
      {block.cases.map((c,i) => <Button size="xs" variant={i===index?"outline":"ghost"} key={i} aria-pressed={i===index} onClick={()=>pick(i)}>{c.label}</Button>)}
    </div>
    <div aria-live="polite" className="grid min-w-0 gap-2 text-base wrap-anywhere">
      <div className="font-mono text-sm">{selected.input}</div>
      {selected.before && <p className="text-fg-muted"><span className="mr-2 text-xs">Before</span>{selected.before}</p>}
      <p><span className="mr-2 text-xs text-fg-muted">Now</span>{selected.after}</p>
      {selected.explanation && <p><Passage text={selected.explanation} story={host.item.content.story} /></p>}
    </div>
    {editable(host) && <div><Proposal host={host} label="Request test" words={"Please check existing coverage for “"+block.title+"” ("+selected.label+"). With "+selected.input+", the example shows "+selected.after+" Check the intended behaviour against the code before writing the test. Flag any disagreement."} /></div>}
  </figure>;
}

export function StoryBlocks({ host, links, wording }: { wording?: Story; host: Host; links: Sources }) {
  const {story,excerpts} = host.item.content;
  if (!story?.blocks?.length) return null;
  // Surface the writer’s warning before long examples without renumbering
  // the original blocks used by comments and alternate wording.
  const blocks = story.blocks.map((block, i) => ({ block, i }));
  const first = blocks.findIndex(({ block }) => block.kind === "concern");
  if (first > 0) blocks.unshift(...blocks.splice(first, 1));
  return <div className="grid min-w-0 max-w-measure gap-4 text-lg/relaxed wrap-anywhere" data-story>
    {blocks.map(({block,i}) => {
      const shown = wording?.blocks?.[i] ?? block;
      const words = "text" in shown && <Passage text={shown.text} story={story} />;
      let body: ReactNode;
      switch (block.kind) {
        case "paragraph": body = <p>{words}</p>; break;
        case "detail": body = <details><summary className="cursor-pointer text-base font-medium text-fg-muted hover:text-fg"><Passage text={block.title} /></summary><p className="mt-2">{words}</p></details>; break;
        case "inference": body = <div className="border-l-2 border-border pl-4"><p className="text-sm font-medium text-fg-muted">Inferred rationale</p>{words}</div>; break;
        case "example": body = <Example host={host} block={block} />; break;
        case "concern": body = <div className="grid gap-2 border-l-2 border-warning pl-4">
          <p className="text-sm font-medium text-warning">Worth checking</p><p>{words}</p>
          {block.fix && <div className="grid justify-items-start gap-2 text-base"><p className="whitespace-pre-wrap"><span className="text-fg-muted">Suggested fix · </span><Passage text={block.fix} story={story} /></p><Proposal host={host} label="Apply fix" words={block.fix} /></div>}
        </div>; break;
        case "excerpt": {
          const x = excerpts[block.index];
          if (!x) return null;
          const rows = excerptRows(x);
          const line = links.line(x, rows);
          body = <div className="grid min-w-0 gap-1">
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 text-xs" data-no-dive>
              <button type="button" className="flex min-w-0 items-center gap-1 rounded-sm py-1 text-left font-mono text-accent hover:underline"
                onClick={event => links.open(x.file, event.currentTarget, line ?? undefined)}
                aria-label={"Open " + x.file + (line ? " at line " + line : "")} data-no-dive data-excerpt-location={line ?? undefined}>
                <bdi className="min-w-0 wrap-anywhere">{x.file}{line && ":" + line}</bdi>
                <ArrowUpRight className="size-3 shrink-0" aria-hidden />
              </button>
              {host.item.freshness === "behind" && <span className="text-warning">Earlier example</span>}
            </div>
            <ExcerptBlock excerpt={x} compact={!x.caption} rows={rows} />
          </div>;
          break;
        }
      }
      return <div className="min-w-0" key={i} {...sectionAttr(storySection(block,story.blocks!))} data-story-block={block.kind}>{body}</div>;
    })}
  </div>;
}

export function ReadingExtras({host,onTests,open}:{host:Host;onTests?:()=>void;open:(file:string, from:HTMLElement)=>void}) {
  const { review,item } = host;
  const prefs = useContext(ReadingPreferences);
  const learn = useContext(LearnContext);
  const [remember,set] = useState<string>();
  const {story,tests} = item.content;
  const topics = story?.learn ?? [];
  const facts = story?.knowledge?.filter(text=>!prefs?.settings.insights?.some(e=>e.project===review.project.id && e.text===text)) ?? [];
  const coverage = prefs?.settings.coverageSection !== false && (!!tests.length || !!story?.cases?.length);
  return <>
    {coverage && <details className="min-w-0 border-y border-border py-3" data-reading-coverage>
      <summary className="cursor-pointer text-sm font-medium text-fg-muted hover:text-fg">Tests and coverage{item.freshness === "behind" && <span className="text-warning"> · Earlier revision</span>}</summary>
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
    {!!topics.length && prefs?.settings.furtherLearning !== false && learn && !review.review.settledAt &&
      <section className="grid justify-items-start gap-2" data-no-dive data-further-learning>
        <h3 className="text-sm font-medium text-fg-muted">Further learning</h3>
        {topics.map((topic,i)=><button type="button" key={i} className="text-left text-base hover:underline focus-visible:ring-2 focus-visible:ring-ring" onClick={() => learn.open({about:{kind:"item",item:item.id},seen:seenIn(review)},topic)}>{plainProse(topic)}</button>)}
      </section>}
    {!!facts.length && prefs && <details className="text-sm" data-no-dive>
      <summary className="cursor-pointer text-fg-muted">Project knowledge</summary>
      {facts.map((fact,i)=><div key={i} className="mt-3 grid justify-items-start gap-1"><p data-project-fact><Passage text={fact} /></p>
        <Button variant="outline" size="xs" onClick={()=>set(fact)}>Remember for this project</Button></div>)}
      {remember && <Feedback api={host.api} review={review} item={item} reaction={{knowledge:remember,quote:""}} close={()=>set(undefined)} onSave={()=>{}} />}
    </details>}
  </>;
}
