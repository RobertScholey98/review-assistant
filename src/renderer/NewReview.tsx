import { FolderOpen } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Dialog, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SubmitKey } from "@/components/ui/kbd";
import { FieldLabel } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import type { RepoInfo, ReviewId } from "../core/types";
import type { Api } from "./api";
import { sendOnChord } from "./sendOnChord";

/** How long the folder box rests before the folder is read, so each keystroke of a typed path isn't a git call. */
const READ_MS = 400;

type Repo = { readonly kind: "none" } | { readonly kind: "reading" } | { readonly kind: "ok"; readonly info: RepoInfo } | { readonly kind: "failed"; readonly message: string };

function BranchSelect({ label, value, onChange, branches, disabled, data }: { label: string; value: string; onChange: (value: string) => void; branches: readonly string[]; disabled: boolean; data: string }) {
  return (
    <label className="grid min-w-0 flex-1 gap-1.5">
      <FieldLabel>{label}</FieldLabel>
      <Select value={value === "" ? null : value} onValueChange={(v) => v !== null && onChange(v as string)} items={Object.fromEntries(branches.map((b) => [b, b]))} disabled={disabled}>
        <SelectTrigger aria-label={label} className="w-full font-mono" {...{ [`data-${data}`]: "" }}>
          <SelectValue placeholder="Choose a branch" />
        </SelectTrigger>
        <SelectContent align="start">
          {branches.map((b) => (
            <SelectItem key={b} value={b} className="font-mono">
              {b}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </label>
  );
}

/**
 * The New review dialog: a repository, the two branches, a title, and what to attend to. Starting makes an empty review
 * and the T3 thread that writes it, and opens the review so the user watches it fill in.
 */
export function NewReviewDialog({ api, open, onOpenChange, onStarted, privateRuntime }: { api: Api; privateRuntime: boolean; open: boolean; onOpenChange: (open: boolean) => void; onStarted: (review: ReviewId) => void }) {
  const [path, setPath] = useState("");
  const [repo, setRepo] = useState<Repo>({ kind: "none" });
  const [base, setBase] = useState("");
  const [tip, setTip] = useState("");
  const [title, setTitle] = useState("");
  const [instructions, setInstructions] = useState("");
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const read = useRef(0);

  // The folder is read once the box rests. A later read wins over an earlier one that answers after it.
  useEffect(() => {
    const folder = path.trim();
    if (!open || folder === "") {
      setRepo({ kind: "none" });
      return;
    }
    const mine = (read.current += 1);
    const timer = setTimeout(() => {
      setRepo({ kind: "reading" });
      void api.repo(folder).then((r) => {
        if (mine !== read.current) return;
        if (!r.ok) return setRepo({ kind: "failed", message: r.error.message });
        setRepo({ kind: "ok", info: r.data });
        const nextTip = r.data.current ?? r.data.branches[0] ?? "";
        setTip(nextTip);
        setBase(r.data.defaultBase !== null && r.data.defaultBase !== nextTip ? r.data.defaultBase : (r.data.branches.find((b) => b !== nextTip) ?? ""));
      });
    }, READ_MS);
    return () => clearTimeout(timer);
  }, [api, open, path]);

  const browse = async () => {
    const picked = await api.pickFolder();
    if (picked.ok && picked.data.path !== null) setPath(picked.data.path);
    else if (!picked.ok) setError(picked.error.message);
  };

  const info = repo.kind === "ok" ? repo.info : null;
  const fallbackTitle = tip !== "" && base !== "" ? `${tip} against ${base}` : "";
  const same = base !== "" && base === tip;
  const ready = info !== null && base !== "" && tip !== "" && !same && !starting;
  const start = async () => {
    if (!ready) return;
    setStarting(true);
    setError(null);
    const result = await api.newReview({ path: path.trim(), title: title.trim() === "" ? fallbackTitle : title.trim(), base, tip, instructions: instructions.trim() });
    setStarting(false);
    if (!result.ok) return setError(result.error.message);
    onOpenChange(false);
    setTitle("");
    setInstructions("");
    onStarted(result.data.review);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-describedby={undefined} size="form" data-new-review-dialog>
        <DialogHeader heading="New review" />
        <div className="grid min-h-0 gap-4 overflow-y-auto p-4">
          <label className="grid gap-1.5">
            <FieldLabel>Repository</FieldLabel>
            <span className="flex gap-2">
              <Input value={path} onChange={(e) => setPath(e.target.value)} placeholder="A folder in the repo, such as C:\code\hub" spellCheck={false} className="font-mono" autoFocus data-repo-path />
              <Button onClick={() => void browse()} data-repo-browse>
                <FolderOpen data-icon="inline-start" aria-hidden />
                Browse
              </Button>
            </span>
            <span className="flex min-h-4 items-center gap-1.5 text-xs text-fg-muted" aria-live="polite" data-repo-state={repo.kind}>
              {repo.kind === "reading" ? (
                <>
                  <Spinner className="size-3" aria-hidden />
                  Reading the repository
                </>
              ) : repo.kind === "failed" ? (
                <span className="text-danger">{repo.message}</span>
              ) : info !== null ? (
                `${info.name} · ${info.branches.length} branch${info.branches.length === 1 ? "" : "es"}${privateRuntime ? "" : " · it must be a project in T3 Code"}`
              ) : (
                privateRuntime ? "Choose a Git repository or linked worktree." : "The folder must be a git repository that is a project in T3 Code."
              )}
            </span>
          </label>
          <div className="grid gap-1.5">
            <div className="flex min-w-0 gap-3">
              <BranchSelect label="Tip: the branch under review" value={tip} onChange={setTip} branches={info?.branches ?? []} disabled={info === null} data="tip" />
              <BranchSelect label="Base: what it is measured against" value={base} onChange={setBase} branches={info?.branches ?? []} disabled={info === null} data="base" />
            </div>
            <span className="min-h-4 text-xs text-fg-muted" aria-live="polite">
              {same ? <span className="text-danger">The two branches are the same, so there is nothing between them to review.</span> : "The review covers everything on the tip that is not yet on the base."}
            </span>
          </div>
          <label className="grid gap-1.5">
            <FieldLabel aside="optional">Title</FieldLabel>
            <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={fallbackTitle === "" ? "Named after its branches" : fallbackTitle} data-review-title-field />
          </label>
          <label className="grid gap-1.5">
            <FieldLabel aside="optional">What to attend to</FieldLabel>
            <Textarea
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              onKeyDown={(e) => sendOnChord(e, () => void start())}
              placeholder="Anything the agent should look at closely, or leave out"
              className="max-h-thumb overflow-y-auto"
              data-review-instructions
            />
          </label>
          {error !== null && (
            <Callout tone="danger" heading="The review didn't start" data-new-review-error>
              <p className="wrap-anywhere">{error}</p>
            </Callout>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-4 border-t border-fg/10 px-4 py-3">
          <span className="min-w-0 text-xs text-fg-muted">{privateRuntime ? "An independent writer reviews committed changes. Uncommitted edits are excluded." : "Starts a T3 thread in the repository that writes the review. You watch it fill in."}</span>
          <span className="ml-auto flex shrink-0 items-center gap-1.5">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <SubmitKey disabled={!ready}>
              <Button variant="accent" disabled={!ready} onClick={() => void start()} data-new-review-start>
                {starting && <Spinner data-icon="inline-start" aria-hidden />}
                Start the review
              </Button>
            </SubmitKey>
          </span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
