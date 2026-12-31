import { ArrowLeft, FolderGit2, FolderOpen, GitBranch, GitPullRequest } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Callout } from "@/components/ui/callout";
import { Dialog, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SubmitKey } from "@/components/ui/kbd";
import { confirmShortcut } from "./navigation/keys";
import { FieldLabel } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Truncate } from "@/components/ui/truncate";
import { Segmented } from "@/components/ui/segmented";
import type { V1Review } from "../core/home";
import type { PlannedReview, RepoInfo, ReviewId, ReviewListing } from "../core/types";
import type { Api } from "./api";
import { comparison, launch, proposal, type Draft } from "./planning/choices";
import { WriterFields } from "./planning/WriterFields";
import { Comparison, PlanIdentity } from "./planning/Comparison";
import { PlanEditor, Questions } from "./planning/PlanEditor";
import { useInspection, useWriter } from "./planning/useInspection";
import { notMade, useUnsaved } from "./closing";
import { madeNotice, type Notice } from "./notice";

/** How long the folder box rests before the folder is read, so each keystroke of a typed path isn't a git call. */
const READ_MS = 400;

/**
 * What a plan draft says, to tell an edited one from the plan it began as. Starting sends answers and notes trimmed and
 * leaves blank ones out, so an answer typed and deleted again says nothing.
 */
export const planWords = (draft: Draft): string => JSON.stringify([
  draft.chapters.map(({ key, title, files, note }) => [key, title.trim(), files, note.trim()]),
  Object.entries(draft.answers).flatMap(([id, answer]) => answer.trim() ? [[id, answer.trim()]] : []).sort(),
]);

type Repo = { readonly kind: "none" } | { readonly kind: "reading" } | { readonly kind: "ok"; readonly info: RepoInfo } | { readonly kind: "failed"; readonly message: string };

function BranchSelect({ label, value, onChange, branches, disabled, data }: { label: string; value: string; onChange: (value: string) => void; branches: readonly string[]; disabled: boolean; data: string }) {
  return (
    <label className="grid min-w-0 flex-1 gap-1.5">
      <FieldLabel>{label}</FieldLabel>
      <Select value={value === "" ? null : value} onValueChange={(v) => v !== null && onChange(v as string)} items={Object.fromEntries(branches.map((b) => [b, b]))} disabled={disabled}>
        <SelectTrigger aria-label={label} className="w-full min-w-0 font-mono" {...{ [`data-${data}`]: "" }}>
          <SelectValue className="min-w-0" placeholder="Choose a branch" />
        </SelectTrigger>
        <SelectContent align="start">
          {branches.map((b) => (
            <SelectItem key={b} value={b} className="font-mono">
              <span className="whitespace-normal wrap-anywhere">{b}</span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </label>
  );
}

export function NewReviewDialog({ api, open, onOpenChange, onStarted, showNotice, finalFocus, reviews = [], legacy, initialPath = "" }: {
  initialPath?: string;
  legacy?: V1Review;
  finalFocus?: () => HTMLElement | boolean;
  reviews?: readonly ReviewListing[];
  api: Api;

  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The new review, or null for one the server started and could not answer with. `showNotice` has said so by then. */
  onStarted: (review: ReviewId | null) => void;
  showNotice: (notice: Notice) => void;
}) {
  const [path, setPath] = useState(initialPath);
  const pathInput = useRef<HTMLInputElement>(null);
  const pickedPath = useRef("");
  const [repo, setRepo] = useState<Repo>({ kind: "none" });
  const [base, setBase] = useState("");
  const [tip, setTip] = useState("");
  const [url, setUrl] = useState("");
  const [source, setSource] = useState<"local" | "pr">("local");
  const [ownership, setOwnership] = useState<PlannedReview["ownership"]>(legacy ? "peer" : "mine");
  const [title, setTitle] = useState(legacy?.title ?? "");
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const [instructions, setInstructions] = useState("");
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  // The plan the draft began as. Kept next to it because a closed dialog has no plan to compare with, and still has the draft.
  const [proposed, setProposed] = useState("");
  // What the form holds that the user didn't put there: the folder it opened with, the branches read from it, and what
  // a review that was created left behind.
  const [given, setGiven] = useState({ path: initialPath, base: "", tip: "" });
  const fill = (base: string, tip: string) => {
    setBase(base);
    setTip(tip);
    setGiven((old) => ({ ...old, base, tip }));
  };
  const { agent: selected, choose, loading } = useWriter(api, open);
  const [accessChoice, setAccessChoice] = useState<"write" | "auto" | "ask">();
  const folder = path.trim();
  const pr = (source === "pr");
  const info = repo.kind === "ok" ? repo.info : null;
  const defaultAccess = pr || legacy ? "ask" : info?.writerAccess ?? "auto";
  const access = ownership === "peer" ? "ask" : accessChoice ?? defaultAccess;
  // Only send Full access explicitly if the reviewer chose it here. Recheck the project default at start.
  const agent = { ...selected, access: !accessChoice && access === "write" ? undefined : access === "auto" ? "ask" as const : access };
  const recent = Array.from(new Set(reviews.flatMap(r => typeof r.checkoutPath === "string" && r.checkoutPath ? [r.checkoutPath] : []))).slice(0, 3);
  const same = base !== "" && base === tip;
  const manualRefs = info && (!!legacy || info.current === null || info.branches.length < 2);
  const input = useMemo(() => open && info ? comparison(folder, base, tip, pr ? url : null) : null, [open, info, folder, base, tip, pr, url]);
  const { inspection, refresh } = useInspection(api, input, !!manualRefs);
  const plan = inspection.kind === "ready" ? inspection.plan : null;
  const planned = plan !== null && draft?.token === plan.token;
  const revising = editing && planned;
  const chapters = planned ? draft.chapters : plan?.chapters ?? [];
  const chapterCount = chapters.length;
  const outlineOnly = revising && !plan.questions.length;
  const valid = !planned || draft.chapters.every((c) => c.title.trim());
  const ready = !starting && !!info && (!legacy || confirmed === plan?.token) && ((!!plan && !loading && !!agent.model.trim()));
  const fallbackTitle = plan?.title;
  // The dialog stays mounted when it is closed and keeps its words for the next opening, so they count then too. A
  // folder or a branch left in a closed one is a click to choose again. A title that was emptied has no words, and
  // nothing is left to count once a review was created from them.
  useUnsaved(instructions.trim() !== "" || url.trim() !== "" || (title.trim() !== "" && title.trim() !== (legacy?.title ?? "").trim())
    || (draft !== null && planWords(draft) !== proposed)
    || (open && (folder !== given.path.trim() || base !== given.base || tip !== given.tip)));

  useEffect(() => {
    if (!open || !folder) return;
    let active = true;
    const timer = setTimeout(async () => {
      const result = await api.repo(folder);
      if (!active) return;
      if (!result.ok) return setRepo({ kind: "failed", message: result.error.message });
      const info = result.data;
      setRepo({ kind: "ok", info });
      if (legacy) return fill(legacy.base, legacy.tip);
      const nextTip = info.current ?? ("");
      fill(info.defaultBase && info.defaultBase !== nextTip ? info.defaultBase : info.branches.find((b) => b !== nextTip) ?? "", nextTip);
    }, pickedPath.current === folder ? 0 : READ_MS);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [api, open, folder, legacy]);

  const changePath = (value: string, picked = false) => {
    pickedPath.current = picked ? value.trim() : "";
    if (picked) pathInput.current?.focus();
    if (folder !== value.trim()) {
      setAccessChoice(undefined);
      setRepo({ kind: value.trim() ? "reading" : "none" });
      fill("", "");
      setError(null);
    }
    setPath(value);
  };
  const browse = async () => {
    const picked = await api.pickFolder();
    if (picked.ok && picked.data.path !== null) changePath(picked.data.path, true);
    else if (!picked.ok) setError(picked.error.message);
  };
  const close = () => {
    setAccessChoice(undefined);
    setEditing(false);
    setRepo({ kind: folder ? "reading" : "none" });
    setError(null);
    // The next opening reads the branches again, so a closed form keeps none of the user's.
    setGiven((old) => ({ ...old, base, tip }));
    onOpenChange(false);
  };
  const start = async (skip = false) => {
    if (!input || !plan || !ready || (!skip && !valid)) return;
    setStarting(true);
    setError(null);
    try {
      const result = await api.createPlan({
            ...launch(input, plan, planned && !skip ? draft : null, instructions, title, ownership, agent),
            ...(access === "auto" && { autoApprove: accessChoice ? "once" as const : "default" as const }),
            ...(legacy && { regeneratedFrom: legacy.id }),
          });
      const refused = notMade(result);
      if (refused) return setError(refused.message);
      close();
      setDraft(null);
      choose(undefined);
      setTitle("");
      setInstructions("");
      setUrl("");
      // The folder stays for the next review. It went into this one, so it is no longer something to lose.
      setGiven({ path, base, tip });
      if (!result.ok) showNotice(madeNotice(result.error));
      onStarted(result.ok ? result.data.review : null);
    } catch (error) {
      setError(error instanceof Error ? error.message : "The review could not be started.");
    } finally {
      setStarting(false);
    }
  };
  const recheck = () => {
    setEditing(false);
    setError(null);
    refresh();
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !starting) close(); }}>
      <DialogContent
        finalFocus={finalFocus}
        className={"group/review-form in-data-[text-size=standard]:max-h-dialog"}
        aria-describedby={undefined} size={"page"} data-new-review-dialog
        onKeyDown={(e) => {
          if (!e.currentTarget.contains(e.target as Node)) return;
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && !e.nativeEvent.isComposing && !e.defaultPrevented) {
            e.preventDefault();
            void start();
          }
        }}
      >
        <DialogHeader heading={revising ? "Plan with me" : legacy ? "Regenerate v1 review" : "New review"}>
          {revising && <PlanIdentity plan={plan} />}
          {legacy && !revising && (
            <p className="text-sm text-fg-muted">Branches may have moved since v1. Check the folder and revisions or enter full commit IDs. The new review uses private feedback and Ask first. Old decisions and drafts stay in v1.</p>
          )}
          {!legacy && !revising && (
            <Segmented aria-label="Comparison source" itemData="plan-source" fit="content" value={source}
              onValueChange={value => { if (starting) return; setSource(value); setAccessChoice(undefined); setOwnership(value === "local" ? "mine" : "peer"); setError(null); }}
              options={[
                { value: "local", label: <span className="flex items-center gap-1.5"><GitBranch className="size-3.5" />{manualRefs ? "Revisions" : "Branches"}</span> },
                { value: "pr", label: <span className="flex items-center gap-1.5"><GitPullRequest className="size-3.5" />Pull request</span> },
              ]} />
          )}
        </DialogHeader>
        <div className="group/setup flex min-h-0 flex-1 divide-x divide-border" inert={starting}>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {revising ? (
              <div className="flex min-h-0 flex-1 flex-col group-has-[[data-plan-writer][aria-expanded=true]]/setup:invisible">
                {outlineOnly ? <PlanEditor plan={plan} draft={draft} change={setDraft} />
                  : <Questions plan={plan} draft={draft} change={setDraft} />}
              </div>
            ) : (
              <div className="min-h-0 min-w-0 flex-1 overflow-y-auto group-has-[[data-plan-writer][aria-expanded=true]]/setup:invisible">
                <div className={"grid min-w-0 gap-3 px-5 pt-5 pb-1"}>
                  <div className="grid min-w-0 gap-1.5">
                    <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2">
                      <FieldLabel>Repository</FieldLabel>
                      <span className="flex min-h-4 items-center gap-1.5 text-xs text-fg-muted wrap-anywhere" aria-live="polite" data-repo-state={repo.kind}>
                        {repo.kind === "reading" ? <><Spinner className="size-3" aria-hidden /> Reading the repository</>
                          : repo.kind === "failed" ? <span className="text-danger">{repo.message}</span>
                          : info ? `${info.name} · ${info.branches.length} local branch${info.branches.length === 1 ? "" : "es"}${info.current === null ? " · detached HEAD" : ""}`
                          : (pr ? "Choose a local checkout of the pull request’s repository." : "Local repository or worktree")}
                      </span>
                    </div>
                    <span className="flex gap-2">
                      <Input ref={pathInput} aria-label="Repository" value={path} onChange={(e) => changePath(e.target.value)} placeholder={"Choose a folder or paste its path"} spellCheck={false} className="font-mono" autoFocus={!planned} data-repo-path />
                      <Button onClick={() => void browse()} data-repo-browse><FolderOpen data-icon="inline-start" aria-hidden /> Browse</Button>
                    </span>
                  </div>
                  <div className="grid min-w-0 gap-2">
                    {pr ? (
                      <label className="grid gap-1.5">
                        <FieldLabel>GitHub or Azure DevOps URL</FieldLabel>
                        <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://github.com/owner/repo/pull/123" spellCheck={false} data-plan-url />
                      </label>
                    ) : manualRefs ? (
                      <div className="grid gap-1.5">
                        <div className="flex min-w-0 gap-3">
                          <label className="grid min-w-0 flex-1 gap-1.5">
                            <FieldLabel>Tip · under review</FieldLabel>
                            <Input className="font-mono" spellCheck={false} value={tip} onChange={(e) => setTip(e.target.value.trim())} data-tip />
                          </label>
                          <label className="grid min-w-0 flex-1 gap-1.5">
                            <FieldLabel>Base · compare with</FieldLabel>
                            <Input className="font-mono" spellCheck={false} value={base} onChange={(e) => setBase(e.target.value.trim())} data-base />
                          </label>
                        </div>
                        <p className="text-xs text-fg-muted">Enter local branch names or full commit IDs.</p>
                      </div>
                    ) : (
                      <div className="flex min-w-0 gap-3">
                        <BranchSelect label="Tip · under review" value={tip} onChange={setTip} branches={info?.branches ?? []} disabled={!info} data="tip" />
                        <BranchSelect label="Base · compare with" value={base} onChange={setBase} branches={info?.branches ?? []} disabled={!info} data="base" />
                      </div>
                    )}
                    {!pr && same && <p role="alert" className="text-xs text-danger">Choose two different revisions.</p>}

                  </div>
                  <label className="grid gap-1.5">
                    <FieldLabel aside="optional">Title</FieldLabel>
                    <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={fallbackTitle || "Named after the comparison"} data-review-title-field />
                  </label>
                  {!legacy && (
                    <div className="grid min-w-0 gap-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <FieldLabel>Whose changes?</FieldLabel>
                        <Segmented aria-label="Whose changes?" fit="content" value={ownership} onValueChange={setOwnership} itemData="plan-ownership" options={[{ value: "mine", label: "Mine" }, { value: "peer", label: "A colleague’s" }]} />
                      </div>
                      <p className="text-xs text-fg-muted">{ownership === "peer" ? "Private feedback only. No fix requests or PR posts." : "You can request local fixes. Nothing is pushed."}</p>
                    </div>
                  )}

                </div>
              </div>
            )}
            {(
              <div className="grid min-w-0 shrink-0 px-5 pt-2 pb-4">
                <div className="group/writer grid min-w-0 gap-1 rounded-lg border border-border-strong bg-card p-1.5 focus-within:border-ring">
                  {!revising && <textarea aria-label="Review instructions" rows={2} value={instructions}
                    onChange={event => setInstructions(event.target.value)} data-review-instructions
                    className="max-h-meter min-h-16 w-full resize-y bg-transparent group-has-[[data-plan-writer][aria-expanded=true]]/writer:invisible px-2 py-1.5 text-sm outline-none placeholder:text-fg-muted"
                    placeholder="What should the writer focus on? (optional)" />}
                  <WriterFields api={api} scope="plan" agent={{ ...selected, access: access === "auto" ? "ask" : access }} disabled={loading || starting} ownership={ownership}
                    approvals={!pr && !legacy ? { value: access, choose: setAccessChoice } : undefined}
                    choose={next => {
                      if ((pr || legacy) && next.access !== access && (next.access === "ask" || next.access === "write")) setAccessChoice(next.access);
                      choose(next);
                    }} />
                </div>
              </div>
            )}
          </div>
          {(
            <div className="flex min-w-0 flex-1 flex-col bg-canvas">
              <div className="flex min-h-0 flex-1 flex-col">
                {revising && !outlineOnly ? <PlanEditor plan={plan} draft={draft} change={setDraft} />
                  : !folder && recent.length > 0 ? (
                    <div className="grid min-w-0 gap-1 overflow-y-auto p-5">
                      <FieldLabel>Recent checkouts</FieldLabel>
                      {recent.map(repoPath => (
                        <Button key={repoPath} variant="ghost" size="choice" className="min-w-0" data-recent-checkout onClick={() => changePath(repoPath, true)}>
                          <FolderGit2 aria-hidden className="text-fg-muted" />
                          <Truncate className="max-w-path">{repoPath.split(/[\\/]/).pop() || repoPath}</Truncate>
                          <span dir="rtl" className="min-w-0 flex-1 truncate text-left text-xs text-fg-muted"><bdi dir="ltr">{repoPath}</bdi></span>
                        </Button>
                      ))}
                    </div>
                  ) : <Comparison inspection={inspection} refresh={recheck} />}
              </div>
              {!revising && plan && (
                <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border px-5 py-3">
                  <div className="grid min-w-0 gap-0.5">
                    <h3 className="text-sm font-medium">{planned ? "Your reading plan" : "Proposed reading plan"}</h3>
                    <span className="text-xs text-fg-muted">
                      {chapterCount} {chapterCount === 1 ? "chapter" : "chapters"}
                      {plan.questions.length > 0 && ` · ${plan.questions.length} optional ${plan.questions.length === 1 ? "question" : "questions"}`}
                    </span>
                    {chapters[0]?.title && <p className="max-h-16 overflow-y-auto text-sm wrap-anywhere">
                      {chapterCount > 1 && <span className="text-fg-muted">First · </span>}{chapters[0].title}
                    </p>}
                  </div>
                  <Button autoFocus={planned} disabled={starting} onClick={() => {
                    if (!planned) setProposed(planWords(proposal(plan)));
                    setDraft(planned ? draft : proposal(plan));
                    setEditing(true);
                  }} data-plan-edit>{planned ? "Edit plan" : "Plan with me"}</Button>
                </div>
              )}
            </div>
          )}
        </div>
        {legacy && plan && (
          <label className="flex shrink-0 items-center gap-2 px-5 py-2 text-sm">
            <Checkbox data-v1-confirm checked={confirmed === plan.token} disabled={starting}
              onCheckedChange={checked => setConfirmed(checked ? plan.token : null)} />
            Review the current commits · {plan.tip.sha.slice(0, 10)} into {plan.base.sha.slice(0, 10)}
          </label>
        )}
        {error && (
          <Callout role="alert" tone="danger" layout="strip" heading="The review didn't start" data-new-review-error actions={plan && <Button onClick={recheck}>Refresh comparison</Button>}>
            <p className="max-h-shot overflow-y-auto wrap-anywhere">{error}</p>
          </Callout>
        )}
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-fg/10 px-4 py-3">
          {revising ? (
            <Button variant="ghost" disabled={starting} onClick={() => setEditing(false)}><ArrowLeft aria-hidden />Back to setup</Button>
          ) : <Button variant="ghost" disabled={starting} onClick={close}>Cancel</Button>}
          {revising && (
            <div className="mx-auto flex min-w-0 items-center gap-2">
              <Button variant="ghost" aria-describedby="skip-plan-hint" disabled={!ready} onClick={() => void start(true)} data-plan-skip>Skip plan and start</Button>
              <span className="text-xs text-fg-muted" id="skip-plan-hint">Discards {outlineOnly ? "chapter edits" : "answers and chapter edits"}.</span>
            </div>
          )}
          <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-x-4 gap-y-2">
            {!revising && ready && (
              <span className="hidden text-xs text-warning group-has-[[data-model-unlisted]]/review-form:inline">
                Starting with an unlisted model may fail.
              </span>
            )}
            {!valid && <span role="alert" className="text-xs text-danger">Name each chapter</span>}
            <SubmitKey shortcut={confirmShortcut} disabled={!ready || !valid}>
              <Button variant="accent" disabled={!ready || !valid} aria-keyshortcuts="Control+Enter Meta+Enter" onClick={() => void start()} data-new-review-start>
                {starting && <Spinner data-icon="inline-start" aria-hidden />}
                {planned ? "Start with this plan" : "Start the review"}
              </Button>
            </SubmitKey>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
