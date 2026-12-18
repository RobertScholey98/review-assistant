import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FieldLabel } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { Plan } from "../../core/planning/types";
import { answerQuestion, moveFile, type Chapter, type Draft } from "./choices";
import { PlanSummary } from "./Comparison";

export function Questions({ plan, draft, change }: { plan: Plan; draft: Draft; change: (draft: Draft) => void }) {
  const [index, setIndex] = useState(0);
  const question = plan.questions[index];
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { heading.current?.focus(); }, [index]);
  const answer = question ? draft.answers[question.id] ?? "" : "";
  const preset = question && draft.presets[question.id];
  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col px-5 pt-5 pb-2" aria-label="Planning questions" data-plan-question={question?.id}>
      {question ? (
        <>
          <div key={question.id} className="-mx-1 grid min-h-0 min-w-0 gap-2 overflow-y-auto px-1 pb-1 wrap-anywhere">
            <div className="grid gap-1.5" aria-live="polite">
              <p className="text-xs text-fg-muted">Question {index + 1} of {plan.questions.length} · optional</p>
              <h3 ref={heading} tabIndex={-1} className="rounded-sm text-base font-semibold outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">{question.text}</h3>
              <p className="text-sm/relaxed">{question.why}</p>
              {question.paths.filter(path => !question.text.includes(path)).map((path) => <p key={path} className="font-mono text-xs text-fg-muted">{path}</p>)}
            </div>
            {question.options.length > 0 && (
              <fieldset className="flex min-w-0 flex-wrap gap-1.5">
                <FieldLabel as="legend">Quick answers</FieldLabel>
                {question.options.map(option => (
                  <Button key={option} aria-pressed={preset === option} onClick={() => change(answerQuestion(draft, question.id, option, true))}>
                    {option}
                  </Button>
                ))}
              </fieldset>
            )}
            <label className="grid min-w-0 gap-1.5">
              <FieldLabel>{answer.trim() && !preset ? "Custom answer" : "Your answer"}</FieldLabel>
              <Textarea aria-label="Your answer" value={answer} onChange={e => change(answerQuestion(draft, question.id, e.target.value))}
                placeholder="Write your own answer or edit a quick answer" data-plan-answer />
            </label>
            <p className="text-xs text-fg-muted">The writer can investigate anything you leave blank.</p>
          </div>
          <div className="flex shrink-0 justify-between pt-1">
            <Button variant="ghost" disabled={index === 0} onClick={() => setIndex(index - 1)}>Previous</Button>
            <Button onClick={() => setIndex(index + 1)} data-plan-next>{answer.trim() ? index + 1 === plan.questions.length ? "Finish questions" : "Next question" : "Skip question"}</Button>
          </div>
        </>
      ) : (
        <div className="grid justify-items-start gap-3 overflow-y-auto text-sm" role="status">
          <h3 ref={heading} tabIndex={-1} className="font-medium">Questions complete</h3>
          <p>You can still edit the reading order.</p>
          {index > 0 && <Button onClick={() => setIndex(index - 1)}>Review answers</Button>}
        </div>
      )}
    </section>
  );
}

export function PlanEditor({ plan, draft, change }: { plan: Plan; draft: Draft; change: (draft: Draft) => void }) {
  const { chapters } = draft;
  const hasQuestions = plan.questions.length > 0;
  const single = chapters.length === 1;
  // Without questions the adjacent comparison already lists every path.
  const showFiles = !single || hasQuestions;
  const heading = useRef<HTMLHeadingElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => { if (!hasQuestions) heading.current?.focus(); }, [hasQuestions]);
  // Show the scope of a short plan immediately. A migration may have hundreds of move controls.
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(
    !hasQuestions && plan.totals.files <= 4 ? chapters.map(chapter => chapter.id) : [],
  ));
  const set = (chapters: Chapter[]) => change({ ...draft, chapters });
  const edit = (at: number, patch: Partial<Chapter>) => set(chapters.map((chapter, i) => i === at ? { ...chapter, ...patch } : chapter));
  const swap = (at: number, direction: number) => {
    const next = [...chapters];
    const [chapter] = next.splice(at, 1);
    if (chapter) next.splice(at + direction, 0, chapter);
    set(next);
  };
  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col" aria-label="Chapter order">
      <div className="shrink-0 px-5 pt-4 pb-1">
        <div className="flex items-center justify-between gap-2">
          <h3 ref={heading} tabIndex={-1} className="rounded-sm text-base font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring">Reading order</h3>
          <Button ref={add} onClick={() => set([...chapters, { key: null, id: crypto.randomUUID(), title: "", files: [], note: "" }])} data-plan-add><Plus aria-hidden /> Add chapter</Button>
        </div>
        <p className="mt-1 text-xs text-fg-muted">{single
          ? "Rename this chapter or add another to group files."
          : "Rename or reorder chapters, or move files between them."}</p>
      </div>
      <ol className="grid min-h-0 min-w-0 scroll-py-3 divide-y divide-border overflow-y-auto overscroll-contain px-5 pb-3">
        {chapters.map((chapter, i) => {
          const original = plan.chapters.find((c) => c.key === chapter.key);
          const number = i + 1;
          return (
            <li key={chapter.id} className="grid min-w-0 gap-1.5 py-3 wrap-anywhere" data-plan-chapter={chapter.id}>
              <div className="flex items-center gap-1">
                <span className="w-5 shrink-0 text-sm text-fg-muted tabular-nums">{number}</span>
                <Input autoFocus={chapter.key === null && !chapter.title} aria-label={`Chapter ${number} title`} value={chapter.title} onChange={(e) => edit(i, { title: e.target.value })} placeholder="Name this chapter" aria-invalid={!chapter.title.trim()} />
                {!single && <>
                  <Button size="icon-xs" variant="ghost" aria-label={`Move chapter ${number} up`} disabled={i === 0} onClick={() => swap(i, -1)}><ArrowUp /></Button>
                  <Button size="icon-xs" variant="ghost" aria-label={`Move chapter ${number} down`} disabled={number === chapters.length} onClick={() => swap(i, 1)}><ArrowDown /></Button>
                </>}
                {!chapter.files.length && !single && <Button size="icon-xs" variant="ghost" aria-label={`Remove chapter ${number}`} onClick={() => {
                  set(chapters.filter((c) => c !== chapter));
                  add.current?.focus();
                }}><X /></Button>}
              </div>
              <div className="grid min-w-0 gap-1 pl-6">
                {original && <p className="text-xs/relaxed text-fg-muted">{original.why}</p>}
                <details open={expanded.has(chapter.id)} onToggle={(event) => {
                  const open = event.currentTarget.open;
                  setExpanded((prev) => {
                    const next = new Set(prev);
                    if (open) next.add(chapter.id);
                    else next.delete(chapter.id);
                    return next;
                  });
                }}>
                  <PlanSummary>{chapter.files.length} {chapter.files.length === 1 ? "file" : "files"} · {showFiles ? "scope and notes" : "chapter notes"}</PlanSummary>
                  <div className="grid min-w-0 gap-3 pt-2">
                    <label className="grid gap-1">
                      <FieldLabel aside="optional">Focus for chapter {number}</FieldLabel>
                      <Textarea placeholder="What should the writer check here?" value={chapter.note} onChange={(e) => edit(i, { note: e.target.value })} />
                    </label>
                    {showFiles && expanded.has(chapter.id) && chapter.files.map((path) => (
                      <div className="flex min-w-0 items-center gap-2" key={path}>
                        <span className="min-w-0 flex-1 font-mono text-xs">{path}</span>
                        {!single && (
                          <Select value={null} onValueChange={(id: string | null) => id && set(moveFile(chapters, path, id))}>
                            <SelectTrigger aria-label={`Move ${path} to chapter`}><SelectValue placeholder="Move to" /></SelectTrigger>
                            <SelectContent align="end" className="min-w-picker">
                              {chapters.map((other, j) => i !== j && <SelectItem value={other.id} key={other.id}><span className="whitespace-normal wrap-anywhere">{j + 1}. {other.title}</span></SelectItem>)}
                            </SelectContent>
                          </Select>
                        )}
                      </div>
                    ))}
                  </div>
                </details>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
