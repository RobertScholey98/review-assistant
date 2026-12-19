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
import { Textarea } from "@/components/ui/textarea";
import type { V1Review } from "../core/home";
import type { PlannedReview, RepoInfo, ReviewId, ReviewListing } from "../core/types";
import type { Api } from "./api";
import { comparison, launch, proposal, type Draft } from "./planning/choices";
import { WriterFields } from "./planning/WriterFields";
import { Comparison, PlanIdentity } from "./planning/Comparison";
import { PlanEditor, Questions } from "./planning/PlanEditor";
import { useInspection, useWriter } from "./planning/useInspection";

/** How long the folder box rests before the folder is read, so each keystroke of a typed path isn't a git call. */
const READ_MS = 400;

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

export function NewReviewDialog({ api, open, onOpenChange, onStarted, finalFocus, privateRuntime, reviews = [], legacy, initialPath = "" }: {
  initialPath?: string;
  legacy?: V1Review;
  finalFocus?: () => HTMLElement | boolean;
  reviews?: readonly ReviewListing[];
  api: Api;
  privateRuntime: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onStarted: (review: ReviewId) => void;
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
  const { agent: selected, choose, loading } = useWriter(api, open && privateRuntime);
  const access = ownership === "mine" && selected.access === "write" ? "write" as const : "ask" as const;
  const agent = { ...selected, access };
  const folder = path.trim();
  const pr = privateRuntime && source === "pr";
  const info = repo.kind === "ok" ? repo.info : null;
  const recent = Array.from(new Set(reviews.flatMap(r => typeof r.checkoutPath === "string" && r.checkoutPath ? [r.checkoutPath] : []))).slice(0, 3);
  const same = base !== "" && base === tip;
  const manualRefs = privateRuntime && info && (!!legacy || info.current === null || info.branches.length < 2);
  const input = useMemo(() => open && privateRuntime && info ? comparison(folder, base, tip, pr ? url : null) : null, [open, privateRuntime, info, folder, base, tip, pr, url]);
  const { inspection, refresh } = useInspection(api, input, !!manualRefs);
  const plan = inspection.kind === "ready" ? inspection.plan : null;
  const planned = plan !== null && draft?.token === plan.token;
  const revising = editing && planned;
  const chapters = planned ? draft.chapters : plan?.chapters ?? [];
  const chapterCount = chapters.length;
  const outlineOnly = revising && !plan.questions.length;
  const valid = !planned || draft.chapters.every((c) => c.title.trim());
  const ready = !starting && !!info && (!legacy || confirmed === plan?.token) && (privateRuntime ? !!plan && !loading && !!agent.model.trim() : !!base && !!tip && !same);
  const fallbackTitle = privateRuntime ? plan?.title : tip && base ? `${tip} against ${base}` : "";

  useEffect(() => {
    if (!open || !folder) return;
    let active = true;
    const timer = setTimeout(async () => {
      const result = await api.repo(folder);
      if (!active) return;
      if (!result.ok) return setRepo({ kind: "failed", message: result.error.message });
      const info = result.data;
      setRepo({ kind: "ok", info });
      if (legacy) {
        setBase(legacy.base);
        setTip(legacy.tip);
        return;
      }
      const nextTip = info.current ?? (privateRuntime ? "" : info.branches[0] ?? "");
      setTip(nextTip);
      setBase(info.defaultBase && info.defaultBase !== nextTip ? info.defaultBase : info.branches.find((b) => b !== nextTip) ?? "");
    }, pickedPath.current === folder ? 0 : READ_MS);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [api, open, folder, privateRuntime, legacy]);

  const changePath = (value: string, picked = false) => {
    pickedPath.current = picked ? value.trim() : "";
    if (picked) pathInput.current?.focus();
    if (folder !== value.trim()) {
      setRepo({ kind: value.trim() ? "reading" : "none" });
      setBase("");
      setTip("");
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
    setEditing(false);
    setRepo({ kind: folder ? "reading" : "none" });
    setError(null);
    onOpenChange(false);
  };
  const start = async (skip = false) => {
    if (!ready || (!skip && !valid)) return;
    setStarting(true);
    setError(null);
    try {
      const result = privateRuntime && input && plan
        ? await api.createPlan({
            ...launch(input, plan, planned && !skip ? draft : null, instructions, title, ownership, agent),
            ...(legacy && { regeneratedFrom: legacy.id }),
          })
        : await api.newReview({ path: folder, title: title.trim() || fallbackTitle || "", base, tip, instructions: instructions.trim() });
      if (!result.ok) return setError(result.error.message);
      close();
      setDraft(null);
      choose(undefined);
      setTitle("");
      setInstructions("");
      setUrl("");
      onStarted(result.data.review);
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
        className={privateRuntime ? "group/review-form in-data-[text-size=standard]:max-h-dialog" : undefined}
        aria-describedby={undefined} size={privateRuntime ? "page" : "form"} data-new-review-dialog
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
          {privateRuntime && !legacy && !revising && (
            <Segmented aria-label="Comparison source" itemData="plan-source" fit="content" value={source}
              onValueChange={value => { if (starting) return; setSource(value); setOwnership(value === "local" ? "mine" : "peer"); setError(null); }}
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
                <div className={privateRuntime ? "grid min-w-0 gap-3 px-5 pt-5 pb-1" : "grid min-w-0 gap-3 p-5"}>
                  <div className="grid min-w-0 gap-1.5">
                    <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2">
                      <FieldLabel>Repository</FieldLabel>
                      <span className="flex min-h-4 items-center gap-1.5 text-xs text-fg-muted wrap-anywhere" aria-live="polite" data-repo-state={repo.kind}>
                        {repo.kind === "reading" ? <><Spinner className="size-3" aria-hidden /> Reading the repository</>
                          : repo.kind === "failed" ? <span className="text-danger">{repo.message}</span>
                          : info ? `${info.name} · ${info.branches.length} local branch${info.branches.length === 1 ? "" : "es"}${info.current === null ? " · detached HEAD" : ""}`
                          : privateRuntime ? (pr ? "Choose a local checkout of the pull request’s repository." : "Local repository or worktree") : "Choose a Git repository registered as a project in T3 Code."}
                      </span>
                    </div>
                    <span className="flex gap-2">
                      <Input ref={pathInput} aria-label="Repository" value={path} onChange={(e) => changePath(e.target.value)} placeholder={privateRuntime ? "Choose a folder or paste its path" : "Repository or linked worktree"} spellCheck={false} className="font-mono" autoFocus={!planned} data-repo-path />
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
                    {!privateRuntime && info && info.branches.length < 2 && <p className="text-xs text-warning">A local comparison needs two branches.</p>}
                  </div>
                  <label className="grid gap-1.5">
                    <FieldLabel aside="optional">Title</FieldLabel>
                    <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={fallbackTitle || "Named after the comparison"} data-review-title-field />
                  </label>
                  {privateRuntime && !legacy && (
                    <div className="grid min-w-0 gap-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <FieldLabel>Whose changes?</FieldLabel>
                        <Segmented aria-label="Whose changes?" fit="content" value={ownership} onValueChange={setOwnership} itemData="plan-ownership" options={[{ value: "mine", label: "Mine" }, { value: "peer", label: "A colleague’s" }]} />
                      </div>
                      <p className="text-xs text-fg-muted">{ownership === "peer" ? "Private feedback only. No fix requests or PR posts." : "You can request local fixes. Nothing is pushed."}</p>
                    </div>
                  )}
                  {!privateRuntime && <label className="grid gap-1.5">
                    <FieldLabel aside="optional">What to attend to</FieldLabel>
                    <Textarea value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="Requirements, decisions or behaviour to check" className="max-h-thumb overflow-y-auto" data-review-instructions />
                  </label>}
                </div>
              </div>
            )}
            {privateRuntime && (
              <div className="grid min-w-0 shrink-0 px-5 pt-2 pb-4">
                <div className="group/writer grid min-w-0 gap-1 rounded-lg border border-border-strong bg-card p-1.5 focus-within:border-ring">
                  {!revising && <textarea aria-label="Review instructions" rows={2} value={instructions}
                    onChange={event => setInstructions(event.target.value)} data-review-instructions
                    className="max-h-meter min-h-16 w-full resize-y bg-transparent group-has-[[data-plan-writer][aria-expanded=true]]/writer:invisible px-2 py-1.5 text-sm outline-none placeholder:text-fg-muted"
                    placeholder="What should the writer focus on? (optional)" />}
                  <WriterFields api={api} scope="plan" agent={agent} choose={choose} disabled={loading || starting} ownership={ownership} />
                </div>
              </div>
            )}
          </div>
          {privateRuntime && (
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
            {privateRuntime && !revising && ready && (
              <span className="hidden text-xs text-warning group-has-[[data-model-unlisted]]/review-form:inline">
                Starting with an unlisted model may fail.
              </span>
            )}
            {!valid && <span role="alert" className="text-xs text-danger">Name each chapter</span>}
            <SubmitKey shortcut={privateRuntime ? confirmShortcut : undefined} disabled={!ready || !valid}>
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
