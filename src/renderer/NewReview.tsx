import { ChevronUp, FolderOpen } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Dialog, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SubmitKey } from "@/components/ui/kbd";
import { FieldLabel } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Popover, PopoverContent, PopoverHeader, PopoverTrigger } from "@/components/ui/popover";
import { Truncate } from "@/components/ui/truncate";
import { Segmented } from "@/components/ui/segmented";
import { Textarea } from "@/components/ui/textarea";
import type { PlannedReview, RepoInfo, ReviewId } from "../core/types";
import type { Api } from "./api";
import { comparison, launch, proposal, writer, type Draft } from "./planning/choices";
import { Comparison } from "./planning/Comparison";
import { PlanEditor } from "./planning/PlanEditor";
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

export function NewReviewDialog({ api, open, onOpenChange, onStarted, privateRuntime }: { api: Api; privateRuntime: boolean; open: boolean; onOpenChange: (open: boolean) => void; onStarted: (review: ReviewId) => void }) {
  const [path, setPath] = useState("");
  const [repo, setRepo] = useState<Repo>({ kind: "none" });
  const [base, setBase] = useState("");
  const [tip, setTip] = useState("");
  const [url, setUrl] = useState("");
  const [source, setSource] = useState<"local" | "pr">("local");
  const [ownership, setOwnership] = useState<PlannedReview["ownership"]>("mine");
  const [title, setTitle] = useState("");
  const [instructions, setInstructions] = useState("");
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const { agent: selected, choose, defaults, loading } = useWriter(api, open && privateRuntime);
  const access = ownership === "mine" && selected.access === "write" ? "write" as const : "ask" as const;
  const agent = { ...selected, access };
  const folder = path.trim();
  const pr = privateRuntime && source === "pr";
  const info = repo.kind === "ok" ? repo.info : null;
  const same = base !== "" && base === tip;
  const manualRefs = privateRuntime && info && (info.current === null || info.branches.length < 2);
  const input = useMemo(() => open && privateRuntime && info ? comparison(folder, base, tip, pr ? url : null) : null, [open, privateRuntime, info, folder, base, tip, pr, url]);
  const { inspection, refresh } = useInspection(api, input);
  const plan = inspection.kind === "ready" ? inspection.plan : null;
  const planned = plan !== null && draft?.token === plan.token;
  const revising = editing && planned;
  const valid = !planned || draft.chapters.every((c) => c.title.trim());
  const ready = !starting && !!info && (privateRuntime ? !!plan && !loading && !!agent.model.trim() : !!base && !!tip && !same);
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
      const nextTip = info.current ?? (privateRuntime ? "" : info.branches[0] ?? "");
      setTip(nextTip);
      setBase(info.defaultBase && info.defaultBase !== nextTip ? info.defaultBase : info.branches.find((b) => b !== nextTip) ?? "");
    }, READ_MS);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [api, open, folder, privateRuntime]);

  const changePath = (value: string) => {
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
    if (picked.ok && picked.data.path !== null) changePath(picked.data.path);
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
        ? await api.createPlan(launch(input, plan, planned && !skip ? draft : null, instructions, title, ownership, agent))
        : await api.newReview({ path: folder, title: title.trim() || fallbackTitle || "", base, tip, instructions: instructions.trim() });
      if (!result.ok) return setError(result.error.message);
      close();
      setDraft(null);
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
        aria-describedby={undefined} size={privateRuntime ? "page" : "form"} data-new-review-dialog
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && !e.nativeEvent.isComposing && !e.defaultPrevented) {
            e.preventDefault();
            void start();
          }
        }}
      >
        <DialogHeader heading={revising ? "Plan with me" : "New review"} />
        <div className="flex min-h-0 flex-1 divide-x divide-border" inert={starting}>
          {revising ? <PlanEditor plan={plan} draft={draft} change={setDraft} /> : (
            <>
              <div className="min-w-0 flex-1 overflow-y-auto p-5">
                <div className="grid min-w-0 gap-3">
                  <div className="grid min-w-0 gap-1.5">
                    <FieldLabel>Repository</FieldLabel>
                    <span className="flex gap-2">
                      <Input aria-label="Repository" value={path} onChange={(e) => changePath(e.target.value)} placeholder="Repository or linked worktree" spellCheck={false} className="font-mono" autoFocus data-repo-path />
                      <Button onClick={() => void browse()} data-repo-browse><FolderOpen data-icon="inline-start" aria-hidden /> Browse</Button>
                    </span>
                    <span className="flex min-h-4 items-center gap-1.5 text-xs text-fg-muted wrap-anywhere" aria-live="polite" data-repo-state={repo.kind}>
                      {repo.kind === "reading" ? <><Spinner className="size-3" aria-hidden /> Reading the repository</>
                        : repo.kind === "failed" ? <span className="text-danger">{repo.message}</span>
                        : info ? `${info.name} · ${info.branches.length} local branch${info.branches.length === 1 ? "" : "es"}${info.current === null ? " · detached HEAD" : ""}`
                        : privateRuntime ? "Choose the local checkout, including for pull requests." : "Choose a Git repository registered as a project in T3 Code."}
                    </span>
                  </div>
                  <div className="grid min-w-0 gap-2">
                    {privateRuntime && (
                      <Segmented aria-label="Comparison source" itemData="plan-source" value={source} onValueChange={(value) => { setSource(value); setOwnership(value === "local" ? "mine" : "peer"); setError(null); }}
                        options={[{ value: "local", label: manualRefs ? "Local revisions" : "Local branches" }, { value: "pr", label: "Pull request" }]} />
                    )}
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
                  {privateRuntime && (
                    <div className="grid min-w-0 gap-1.5">
                      <FieldLabel>Whose changes?</FieldLabel>
                      <Segmented aria-label="Whose changes?" value={ownership} onValueChange={setOwnership} itemData="plan-ownership" options={[{ value: "mine", label: "Mine" }, { value: "peer", label: "A colleague’s" }]} />
                      <p className="text-xs text-fg-muted">{ownership === "peer" ? "Keep discussion private. Nothing is posted to the PR." : "You can request local fixes during review. Nothing is pushed."}</p>
                    </div>
                  )}
                  <label className="grid gap-1.5">
                    <FieldLabel aside="optional">Title</FieldLabel>
                    <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={fallbackTitle || "Named after the comparison"} data-review-title-field />
                  </label>
                  <label className="grid gap-1.5">
                    <FieldLabel aside="optional">What to attend to</FieldLabel>
                    <Textarea value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="Requirements, decisions or behaviour to check" className="max-h-thumb overflow-y-auto" data-review-instructions />
                  </label>
                </div>
              </div>
              {privateRuntime && <Comparison inspection={inspection} refresh={recheck} />}
            </>
          )}
        </div>
        {error && (
          <Callout role="alert" tone="danger" layout="strip" heading="The review didn't start" data-new-review-error actions={plan && <Button onClick={recheck}>Refresh comparison</Button>}>
            <p className="max-h-shot overflow-y-auto wrap-anywhere">{error}</p>
          </Callout>
        )}
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-fg/10 px-4 py-3">
          {revising ? <Button variant="ghost" disabled={starting} onClick={() => setEditing(false)}>Back to setup</Button>
            : <Button variant="ghost" disabled={starting} onClick={close}>Cancel</Button>}
          {privateRuntime && (
            <Popover>
              <PopoverTrigger render={
                <Button variant="ghost" disabled={starting || loading} className="min-w-0 max-w-popover-sm" data-plan-writer>
                  <Truncate>{loading ? "Checking writer…" : `${agent.provider === "codex" ? "Codex" : "Claude"} · ${agent.model.trim() || "Choose a model"} · ${agent.effort} · ${access === "write" ? "Full access" : "Ask first"}`}</Truncate>
                  <ChevronUp aria-hidden />
                </Button>
              } />
              <PopoverContent size="lg" side="top" align="start">
                <PopoverHeader heading="Review writer" />
                <div className="flex flex-wrap gap-3">
                  <div className="grid flex-1 gap-1.5">
                    <FieldLabel>Provider</FieldLabel>
                    <Segmented aria-label="Provider" value={agent.provider} itemData="plan-provider" onValueChange={(provider) => choose(writer(provider, defaults))} options={[{ value: "codex", label: "Codex" }, { value: "claudeAgent", label: "Claude" }]} />
                  </div>
                  <div className="grid gap-1.5">
                    <FieldLabel>Effort</FieldLabel>
                    <Segmented aria-label="Effort" value={agent.effort} itemData="plan-effort" onValueChange={(effort) => choose({ ...agent, effort })} fit="content" options={[{ value: "low", label: "Low" }, { value: "medium", label: "Medium" }, { value: "high", label: "High" }]} />
                  </div>
                </div>
                <label className="grid gap-1.5">
                  <FieldLabel>Model</FieldLabel>
                  <Input className="font-mono" spellCheck={false} value={agent.model} onChange={(e) => choose({ ...agent, model: e.target.value })} aria-invalid={!agent.model.trim()} data-plan-model />
                </label>
                <div className="grid gap-1.5">
                  <FieldLabel>Writer and fixes</FieldLabel>
                  {ownership === "mine" && <Segmented aria-label="Writer access" value={access} itemData="plan-access"
                    onValueChange={(access) => choose({ ...agent, access })} fit="content"
                    options={[{ value: "ask", label: "Ask first" }, { value: "write", label: "Full access" }]} />}
                  <p className="text-xs text-fg-muted">
                    {access === "ask" ? "Answer permission requests in Activity. Questions and Learn always run read-only."
                      : "The writer and fix sessions can run commands and edit files without asking. Use only on trusted projects."}
                  </p>
                </div>
              </PopoverContent>
            </Popover>
          )}
          <span className="ml-auto flex flex-wrap items-center gap-2">
            {revising ? (
              <Button disabled={!ready} onClick={() => void start(true)} data-plan-skip>Skip plan and start</Button>
            ) : privateRuntime && (
              <Button disabled={!plan || starting} onClick={() => { if (plan) { setDraft(draft?.token === plan.token ? draft : proposal(plan)); setEditing(true); } }} data-plan-edit>{planned ? "Edit plan" : "Plan with me"}</Button>
            )}
            {!valid && <span role="alert" className="text-xs text-danger">Name each chapter</span>}
            <SubmitKey disabled={!ready || !valid}>
              <Button variant="accent" disabled={!ready || !valid} onClick={() => void start()} data-new-review-start>
                {starting && <Spinner data-icon="inline-start" aria-hidden />}
                {planned ? "Start with this plan" : "Start the review"}
              </Button>
            </SubmitKey>
          </span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
