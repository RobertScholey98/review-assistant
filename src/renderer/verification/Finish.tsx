import { ArrowRight, Check, CircleAlert, Copy, House, LockKeyhole, RefreshCw, RotateCcw } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { Hint } from "@/components/ui/tooltip";
import type { PrDescription, ReviewId, ReviewView } from "../../core/types";
import type { Blocker, Completion, VerificationView } from "../../core/verification/types";
import type { Api } from "../api";
import { localTimestamp } from "../time";
import { displayModel, effortLabel } from "../planning/modelCatalog";
import { finishing, onDesktopClose } from "../closing";
import type { ReviewMemory } from "../navigation/storage";
import { canCopy, destination, groupOf, readyDraft, testLabel, type DraftSource } from "./status";
import { Commit } from "./Revision";
import { ReviewedFiles } from "./ReviewedFiles";
import { failureLine } from "./diagnostic";
import { decisionDraft, draftBuffer, draftPatch, restoreDraft, sameText } from "./drafts";

/** Keep a 300-file review navigable without rendering every outstanding path at the same visual weight. */
function Remaining({ blockers, visit, verification, busy, refresh }: {
  busy: boolean; refresh?: () => void;
  blockers: readonly Blocker[]; visit: (b: Blocker) => void; verification?: VerificationView | null;
}) {
  const stale = blockers.length > 0 && blockers.every(b => b.code === "tests_stale");
  const groups = new Map<string, Blocker[]>();
  for (const b of blockers) {
    const label = groupOf(b);
    const rows = groups.get(label) ?? [];
    rows.push(b);
    groups.set(label, rows);
  }
  const row = (b: Blocker) => {
    const suite = b.code === "tests_failed" && verification?.tests.find(t => t.plan === b.plan);
    const diagnostic = suite && suite.run && verification && ["Failed", "Timed out"].includes(testLabel(suite, verification))
      ? failureLine(suite.run.log) : undefined;
    return (
      <li key={b.key} data-blocker={b.code}>
        <Button variant="ghost" size="choice" data-blocker-plan={b.plan} disabled={busy} focusableWhenDisabled onClick={() => visit(b)}>
          <span className="grid min-w-0 flex-1 gap-1 wrap-anywhere">
            <span>{b.plan && !b.message.includes('"' + b.plan + '"') && <span className="mr-2 font-mono">{b.plan}</span>}{b.message}</span>
            {diagnostic && <span className="line-clamp-2 font-mono text-xs text-danger">{diagnostic}</span>}
          </span>
          <span className="flex shrink-0 items-center gap-1 text-xs text-accent">
            {destination(b)} <ArrowRight aria-hidden className="size-3.5" />
          </span>
        </Button>
      </li>
    );
  };
  return (
    <section className="grid min-w-0 gap-2" data-completion={refresh ? undefined : "blocked"}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h3 className="flex items-center gap-2 text-lg font-semibold" aria-live="polite">
          {busy ? <Spinner /> : <CircleAlert aria-hidden className="size-5 text-warning" />}
          {busy ? "Checking review…" : stale ? "Tests are out of date" : refresh ? "Checks need attention" : "Before you finish"}
        </h3>
        {!!blockers.length && <span className="text-sm text-fg-muted tabular-nums">
          {busy ? "Last check · " : ""}{blockers.length} {blockers.length === 1 ? "check left" : "checks left"}
        </span>}
        {refresh && <Button className="ml-auto" disabled={busy} focusableWhenDisabled onClick={refresh}>
          <RefreshCw aria-hidden />Check again
        </Button>}
      </div>
      {!blockers.length && <p className="text-fg-muted">Refresh checks to confirm this revision.</p>}
      {stale && <p className="text-fg-muted">Rerun the affected suites on a clean checkout of the reviewed commit.</p>}
      {blockers.length < 8 ? (
        <ul className="grid gap-1 divide-y divide-border">{blockers.map(row)}</ul>
      ) : Array.from(groups, ([name, group]) => (
        <details key={name} className="min-w-0 border-t border-border pt-2" open={group.length < 8}>
          <summary className="cursor-pointer py-1 text-xs font-medium text-fg-muted">
            {name}{group.length > 1 && " · " + group.length}
          </summary>
          <ul className="grid gap-1 pt-1">{group.map(row)}</ul>
        </details>
      ))}
    </section>
  );
}

type FinishProps = {
  api: Api; review: ReviewId; state: Completion; busy: boolean;
  finish: () => void; suggest: () => void; recheck: () => Promise<Completion | undefined>; refresh: () => void; home?: () => void;
  visit: (blocker: Blocker) => void;
  comparison?: Pick<ReviewView, "items" | "files" | "review" | "project">;
  openFile?: (path: string) => void;
};

function EarlierDecision({ api, review, state, editing }: Pick<FinishProps, "api" | "review" | "state"> & { editing?: boolean }) {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<Awaited<ReturnType<typeof decisionDraft>>>();
  const [attempt, retry] = useState(0);
  const summary = useRef<HTMLElement>(null);
  const { earlierDecision, ownership } = state;
  const head = earlierDecision?.head;
  const inEditor = editing && head === state.head;
  useEffect(() => {
    if (!open || !head || inEditor) return;
    let active = true;
    void decisionDraft(api, review, head, ownership).then(
      result => { if (active) setSaved(result); },
      () => { if (active) setSaved({ error: "Couldn’t read your saved draft." }); },
    );
    return () => { active = false; };
  }, [api, review, head, ownership, open, inEditor, attempt]);
  if (!earlierDecision) return null;
  return (
    <details data-earlier-decision className="min-w-0 text-xs" onToggle={event => {
      setOpen(event.currentTarget.open);
      if (!event.currentTarget.open) setSaved(undefined);
    }}>
      <summary ref={summary} className="cursor-pointer py-1 font-medium">
        Earlier decision · <time className="tabular-nums" dateTime={earlierDecision.at}>{localTimestamp(earlierDecision.at, "second")}</time>
        {" "}<span className="inline-block font-normal text-fg-muted">{!state.head ? "Commit unknown" : head === state.head ? "Checks changed" : "Different commit"}</span>
      </summary>
      <p className="my-2">This local decision doesn’t cover the current checks. <Commit head={earlierDecision.head} label="Earlier commit" /></p>
      {inEditor ? <p className="text-fg-muted">Your latest draft for this commit is in the editor below.</p> :
        !saved ? <p role="status">Looking for a local draft…</p> : "error" in saved ?
        <div role="alert" className="flex flex-wrap items-center gap-2">
          <span className="text-danger wrap-anywhere">{saved.error}</span>
          <Button size="xs" onClick={() => {
            summary.current?.focus();
            setSaved(undefined);
            retry(attempt + 1);
          }}>Retry loading draft</Button>
        </div> :
        saved.text ? <div className="max-h-picker overflow-auto whitespace-pre-wrap wrap-anywhere" role="region" tabIndex={0} aria-label="Private draft for this commit">
          <p className="mb-2 text-xs text-fg-muted">Latest private draft for that commit · Read-only</p>
          {saved.text.title && ownership === "mine" && <p className="font-medium">{saved.text.title}</p>}
          <p>{saved.text.body}</p>
        </div> : <p className="text-fg-muted">No edited draft saved for this commit.</p>}
    </details>
  );
}

function ModelName({ id }: { id: string }) {
  const name = displayModel(id);
  if (name === id) return <span className="select-all wrap-anywhere">{id}</span>;
  return (
    <Hint side="top" label={id}>
      <span tabIndex={0} className="cursor-help rounded-sm underline decoration-dotted underline-offset-2 focus-visible:outline-2 focus-visible:outline-ring">
        {name}<span className="sr-only"> · Model ID {id}</span>
      </span>
    </Hint>
  );
}

function Preview({ text, label, disabled, use, suggestion }: {
  text: PrDescription; label: string; disabled: boolean; use: () => void; suggestion?: boolean;
}) {
  return (
    <div className="grid min-w-0 gap-2" data-suggested-text={suggestion || undefined}>
      <div className="max-h-picker overflow-auto whitespace-pre-wrap wrap-anywhere focus-visible:outline-2 focus-visible:outline-ring"
        tabIndex={0} role="region" aria-label={label}>
        {text.title && <p className="font-medium">{text.title}</p>}
        <p>{text.body}</p>
      </div>
      <Button className="justify-self-start" size="xs" data-use-suggestion={suggestion || undefined} disabled={disabled} onClick={use}>
        {label}
      </Button>
    </div>
  );
}

function Editor({ api, review, state, finish, busy, suggest, recheck, refresh, home, source, blocked, visit, comparison, openFile }: FinishProps & {
  source: DraftSource; blocked: boolean;
}) {
  const [saved, restore] = useState<ReturnType<typeof restoreDraft>>();
  const [attempt, retry] = useState(0);
  const [edit, set] = useState<PrDescription>();
  const [savingError, setError] = useState("");
  const [copied, setCopied] = useState("");
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(""), 2500);
    return () => clearTimeout(timer);
  }, [copied]);
  const [copyError, setCopyError] = useState("");
  const [checking, check] = useState(false);
  const alive = useRef(false);
  const buffer = useRef<ReviewMemory | null>(null);
  const [undo, remember] = useState<PrDescription>();
  const [message, announce] = useState("");
  const body = useRef<HTMLTextAreaElement>(null);
  const retrySave = useRef<HTMLButtonElement>(null);
  const blockedAction = useRef<Element | null>(null);
  useLayoutEffect(() => {
    // An explicit action can fail above the editor. Leave background saves
    // and reviewers who have moved elsewhere alone.
    if (!checking && blockedAction.current) {
      if (document.activeElement === blockedAction.current) retrySave.current?.focus();
      blockedAction.current = null;
    }
  }, [checking, savingError]);
  const peer = state.ownership === "peer";
  const { head, completedAt } = source;
  const currentToken = useRef(state.token);
  useLayoutEffect(() => {
    currentToken.current = blocked || busy ? null : state.token;
    if (blocked || busy) setCopied("");
    if (busy) setCopyError("");
  }, [blocked, busy, state.token]);
  useLayoutEffect(() => {
    alive.current = true;
    let active = true;
    const { memory, release, created } = draftBuffer(api, review, () => setError("Couldn’t save your draft locally."));
    buffer.current = memory;
    // Keep a failed final save registered for desktop shutdown even after the dialog closes.
    if (created) memory.onClose(onDesktopClose(() => memory.drain()));
    const flush = () => memory.flush(true);
    window.addEventListener("pagehide", flush);
    void api.navigation(review).then((r) => {
      if (!active) return;
      if (!r.ok) return setError(r.error.message);
      memory.follow(r.data);
      const restored = restoreDraft({ ...r.data, ...memory.fields }, head, state.ownership);
      restore(restored);
      remember(restored.undo);
    }, () => { if (active) setError("Couldn’t load your private draft."); });
    return () => {
      active = false;
      alive.current = false;
      window.removeEventListener("pagehide", flush);
      void release();
    };
  }, [api, review, head, state.ownership, attempt]);

  const draft = edit ?? saved?.current ?? source.draft;
  const update = (value: PrDescription, replace?: "restore" | "replace") => {
    setCopyError("");
    setCopied("");
    set(value);
    announce(replace === "restore" ? "Previous text restored." : replace ? "Draft replaced." : "");
    if (replace) {
      remember(draft);
      body.current?.focus();
    }
    buffer.current?.patch(draftPatch(value, head, state.ownership, replace ? draft : undefined));
  };
  /** Resolves to whether the draft was saved and `action` was taken. */
  const afterSave = async (action: () => void, needsApproval = false) => {
    if (checking) return false;
    const initiator = document.activeElement;
    setCopied("");
    setCopyError("");
    check(true);
    const ok = await buffer.current?.drain();
    if (!alive.current) return false;
    if (!ok) blockedAction.current = initiator;
    check(false);
    setError(ok ? "" : "Couldn’t save your draft locally. Retry before continuing.");
    const taken = !!ok && (!needsApproval || currentToken.current === source.token);
    if (taken) action();
    return taken;
  };
  const copy = async (text: string, label: string) => {
    if (blocked || busy || checking || currentToken.current !== source.token) return;
    announce("");
    setCopyError("");
    setCopied("");
    check(true);
    try {
      const fresh = await recheck();
      if (!alive.current) return;
      if (!fresh || !canCopy(source, fresh)) {
        setCopyError("Nothing copied. Review the latest checks and try again.");
        return;
      }
      await navigator.clipboard.writeText(text);
      if (alive.current && currentToken.current === source.token) setCopied(label + " copied");
    } catch {
      setCopyError("Couldn’t verify and copy this draft. Refresh and try again.");
    } finally {
      check(false);
    }
  };
  const disabled = checking || busy;
  const remaining = blocked && <Remaining blockers={state.readiness.blockers} verification={state.verification}
    visit={saved ? b => void afterSave(() => visit(b)) : visit} busy={disabled} refresh={refresh} />;
  if (!saved) return <div className="grid min-w-0 gap-3" data-completion={blocked ? "blocked" : undefined}>
    {remaining}
    {savingError ? <div role="alert" className="flex flex-wrap items-center gap-2">
      <span className="text-danger wrap-anywhere">{savingError}</span>
      <Button onClick={() => { setError(""); retry(attempt + 1); }}>Retry loading draft</Button>
    </div> : <p role="status" className="text-fg-muted">Restoring your private draft…</p>}
  </div>;
  const { earlier } = saved;
  const suggestion = state.suggestion;
  const preview = (text: PrDescription, label: string, generated = false) =>
    <Preview text={text} label={label} disabled={disabled || sameText(text, draft)} use={() => update(text, "replace")} suggestion={generated} />;
  return (
    <section className="grid min-w-0 gap-3" data-completion={blocked ? "blocked" : completedAt ? "finished" : "ready"}>
      <div className="grid min-w-0 gap-2">
        {blocked ? remaining : <>
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <h3 tabIndex={-1} className="flex scroll-mt-4 items-center gap-2 text-lg font-semibold" aria-live="polite">
              {busy ? <Spinner /> : <Check aria-hidden className="size-5 text-success" />}
              {completedAt ? "Review finished locally" : busy ? "Checking review…" : "Ready to finish"}
            </h3>
            <Commit head={head} label="Reviewed commit" project={comparison?.project.name} branch={comparison?.review.tip}
              checking={busy} passed={state.verification?.tests.filter(test => test.required).map(test => test.plan)} />
          </div>
          <p className="text-fg-muted" role="status">{busy ? "Checking approvals, feedback and required tests…" :
            "Items and files approved · Feedback resolved · Required tests passed"}</p>
          {comparison && openFile && <ReviewedFiles comparison={comparison} disabled={disabled}
            visit={path => void afterSave(() => openFile(path), true)} />}
        </>}
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 empty:hidden">
          {state.earlierDecision ?
            <div className={blocked ? "min-w-0 flex-1 basis-menu" : "w-full"}>
              <EarlierDecision key={state.earlierDecision.head} api={api} review={review} state={state} editing />
            </div> :
            blocked && completedAt && <p className="text-xs text-fg-muted">
              Earlier decision · <time dateTime={completedAt}>{localTimestamp(completedAt, "second")}</time>
            </p>}
          {!blocked && <p className="min-w-0 flex-1 basis-menu">{completedAt ? <>
            Decision saved <time className="tabular-nums" dateTime={completedAt}>{localTimestamp(completedAt, "second")}</time>.{" "}
            {peer ? "No reply or vote was submitted." : "No pull request was created."}
          </> : peer ? "Finish saves your decision locally. No reply or vote is sent." : "Finish saves your decision locally. No pull request is created."}</p>}
          {completedAt ? home &&
            <Button className="ml-auto self-start" variant={blocked ? "ghost" : "outline"} onClick={() => void afterSave(home)} disabled={checking} focusableWhenDisabled data-finish-home>
              <House aria-hidden />Back to all reviews
            </Button> :
            !blocked && <Button key="finish" variant="accent" disabled={disabled} focusableWhenDisabled data-finish-review
              // Held from the click: the draft is saved first, and the decision is sent only once that has an answer.
              onClick={() => void finishing(afterSave(finish, true), Boolean)}>
              <Check aria-hidden />Finish review
            </Button>}
        </div>
      </div>
      <div className="grid gap-1 border-t border-border pt-3">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h4 className="flex items-center gap-1.5 font-semibold">
            <LockKeyhole aria-hidden className="size-3.5 text-fg-muted" />
            {peer ? "Private reply draft" : "Private pull request draft"}
          </h4>
          <p className="text-xs text-fg-muted">Checks don’t verify the draft text.</p>
        </div>
        {source.outdatedDescription && <p className="text-xs text-warning" data-outdated-description>
          The original PR description predates these changes. Check the draft against the final files.
        </p>}
      </div>
      <div className="grid min-w-0 gap-2">
        {!peer && <label className="grid min-w-0 gap-1">
          <span className="text-xs text-fg-muted">PR title</span>
          <Input data-pr-title readOnly={checking} value={draft.title} onChange={(e) => update({ ...draft, title: e.currentTarget.value })} />
        </label>}
        <label className="grid min-w-0 gap-1">
          <span className="text-xs text-fg-muted">{peer ? "Reply" : "PR description"}</span>
          <Textarea ref={body} className="min-h-shot max-h-menu" data-pr-body readOnly={checking} value={draft.body} onChange={(e) => update({ ...draft, body: e.currentTarget.value })} />
        </label>
        {savingError && <div role="alert" className="flex flex-wrap items-center gap-2 text-danger">
          {savingError}
          <Button ref={retrySave} disabled={checking} focusableWhenDisabled onClick={event => {
            const retry = event.currentTarget;
            void afterSave(() => {
              if (document.activeElement === retry) body.current?.focus();
            });
          }}>Retry save</Button>
        </div>}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {undo && <Button className="mr-auto" data-undo-draft disabled={disabled || sameText(undo, draft)}
            focusableWhenDisabled onClick={() => update(undo, "restore")}>
            <RotateCcw aria-hidden />Restore previous text
          </Button>}
          {!peer && <Button disabled={blocked || disabled || !draft.title.trim()} focusableWhenDisabled={checking || blocked}
            onClick={() => void copy(draft.title, "Title")}>Copy title</Button>}
          <Button disabled={blocked || disabled || !draft.body.trim()} focusableWhenDisabled={checking || blocked}
            onClick={() => void copy(draft.body, peer ? "Reply" : "Description")} data-copy-draft>
            <Copy aria-hidden />{peer ? "Copy reply" : "Copy description"}
          </Button>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1 text-sm">
          {message && <span className="mr-auto text-fg-muted" role="status">{message}</span>}
          {copyError && !blocked ? <p role="alert" className="text-danger">{copyError}</p> :
            <p role="status" className={copied && !blocked && !busy ? "text-success" : "text-fg-muted"}>
              {busy ? "Checking this revision…" : blocked ? <>
                {copyError && <span className="font-medium text-danger">Nothing copied. </span>}
                You can edit privately. Copy requires passing checks.
              </> : copied || "Copy rechecks this revision."}
            </p>}
        </div>
        {!blocked && !sameText(draft, source.draft) && <details className="text-sm">
          <summary className="cursor-pointer py-1 text-fg-muted focus-visible:outline-2 focus-visible:outline-ring">Preview original draft</summary>
          {preview(source.draft, "Use original draft")}
        </details>}
        {earlier && <details className="text-sm">
          <summary className="cursor-pointer py-1 text-fg-muted focus-visible:outline-2 focus-visible:outline-ring">
            Earlier private draft
          </summary>
          <p className="mb-2 text-xs text-warning">Check any claims before sharing. <Commit head={earlier.head} label="Earlier draft commit" /></p>
          {preview(earlier, "Use earlier text")}
        </details>}
      </div>
      {!blocked && state.textAgent && <div className="grid min-w-0 gap-2 border-t border-border pt-3" data-suggestion={suggestion?.kind ?? "none"}>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="xs" data-suggest-text focusableWhenDisabled disabled={disabled || suggestion?.kind === "writing"} onClick={() => void afterSave(suggest, true)}>
            {suggestion?.kind === "writing" ? "Writing…" : suggestion ? "Suggest again" : peer ? "Suggest a reply" : "Suggest PR text"}
          </Button>
          <span className="min-w-0 text-xs text-fg-muted">
            <ModelName id={suggestion?.kind === "writing" ? suggestion.model : state.textAgent.model} /> · {effortLabel(suggestion?.kind === "writing" ? suggestion.effort ?? "low" : state.textAgent.effort)} effort · Read-only
          </span>
        </div>
        <p className="text-xs text-fg-muted">
          {peer ? "The model receives the revision, item titles, changed paths and passed suites." :
            "The model receives the revision, item titles, changed paths, patch excerpts and passed suites."} Your edits and notes stay private.
        </p>
        {suggestion?.kind === "failed" && <p role="alert" className="text-sm text-danger">{suggestion.error}</p>}
        {suggestion?.kind === "ready" && <>
          <h5 className="text-xs font-medium" role="status">
            Suggested text{suggestion.model !== state.textAgent.model && <> · <ModelName id={suggestion.model} /></>}
          </h5>
          {preview(suggestion.text, "Use this text", true)}
        </>}
      </div>}
    </section>
  );
}

/** Verify keys this component by review, owner and full head. Invalidating a
 * decision must not reset the private editor, its undo history or its selection. */
export function Finish(props: FinishProps & { previous?: DraftSource }) {
  const { state, visit, previous } = props;
  const current = readyDraft(state);
  const source = current ?? (previous?.review === props.review && previous.head === state.head &&
    previous.ownership === state.ownership ? previous : undefined);
  if (!source && !state.readiness.blockers.length && !state.token) {
    return <div className="flex flex-wrap items-center gap-2">
      <p role="alert">Completion unavailable.</p>
      <Button disabled={props.busy} focusableWhenDisabled onClick={props.refresh}><RefreshCw aria-hidden />Check again</Button>
    </div>;
  }
  const blockers = state.readiness.blockers.length ? state.readiness.blockers : [{
    key: "tests", code: "tests_unavailable" as const, message: "Couldn’t confirm the required tests for this revision. Refresh checks and review the suite results.",
  }];
  if (!source) return <>
    <Remaining blockers={blockers} verification={state.verification} visit={visit} busy={props.busy} />
    {state.earlierDecision && <EarlierDecision key={state.earlierDecision.head} api={props.api} review={props.review} state={state} />}
  </>;
  return <Editor {...props} source={source} blocked={!current} />;
}
