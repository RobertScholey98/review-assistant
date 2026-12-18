import { ArrowRight, Check, CircleAlert, Copy, House, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import type { PrDescription, ReviewId } from "../../core/types";
import type { Blocker, Completion, VerificationView } from "../../core/verification/types";
import type { Api } from "../api";
import { localTimestamp } from "../time";
import { onDesktopClose } from "../closing";
import type { ReviewMemory } from "../navigation/storage";
import { confirmedTests, destination, groupOf, revisionName, testLabel } from "./status";
import { failureLine } from "./diagnostic";
import { draftBuffer, draftPatch, restoreDraft, sameText } from "./drafts";

/** Keep a 300-file review navigable without rendering every outstanding path at the same visual weight. */
function Remaining({ blockers, visit, verification }: {
  blockers: readonly Blocker[]; visit: (b: Blocker) => void; verification?: VerificationView | null;
}) {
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
        <Button variant="ghost" size="choice" data-blocker-plan={b.plan} onClick={() => visit(b)}>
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
    <section className="grid min-w-0 gap-3" data-completion="blocked">
      <h3 className="flex items-center gap-2 text-lg font-semibold">
        <CircleAlert aria-hidden className="size-5 text-warning" />
        Before you finish
        <span className="ml-auto text-sm font-normal text-fg-muted tabular-nums">
          {blockers.length} {blockers.length === 1 ? "check left" : "checks left"}
        </span>
      </h3>
      {Array.from(groups, ([name, group]) => (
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
  finish: () => void; suggest: () => void; recheck: () => void; home?: () => void;
};

function Preview({ text, label, disabled, use, suggestion }: {
  text: PrDescription; label: string; disabled: boolean; use: () => void; suggestion?: boolean;
}) {
  return (
    <div className="grid min-w-0 gap-2 border-l-2 border-accent pl-3" data-suggested-text={suggestion || undefined}>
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

function Ready({ api, review, state, finish, busy, suggest, recheck, home }: FinishProps) {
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
  const peer = state.ownership === "peer";
  const head = state.head!;
  useEffect(() => {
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

  const draft = edit ?? saved?.current ?? state.draft!;
  const update = (value: PrDescription, replace = false) => {
    setCopyError("");
    setCopied("");
    set(value);
    announce(replace ? "Draft replaced." : "");
    if (replace) {
      remember(draft);
      body.current?.focus();
    }
    buffer.current?.patch(draftPatch(value, head, state.ownership, replace ? draft : undefined));
  };
  const afterSave = async (action?: () => void) => {
    if (checking) return;
    setCopied("");
    setCopyError("");
    check(true);
    const ok = await buffer.current?.drain();
    if (!alive.current) return;
    check(false);
    setError(ok ? "" : "Couldn’t save your draft locally. Retry before continuing.");
    if (ok) action?.();
  };
  const copy = async (text: string, label: string) => {
    if (busy || checking) return;
    setCopyError("");
    setCopied("");
    check(true);
    try {
      const fresh = await api.verify(review);
      if (!alive.current) return;
      if (!fresh.ok || fresh.data.token !== state.token || fresh.data.head !== head ||
          fresh.data.ownership !== state.ownership || !fresh.data.readiness.ready || !confirmedTests(fresh.data)) {
        recheck();
        return;
      }
      await navigator.clipboard.writeText(text);
      setCopied(label + " copied");
    } catch {
      setCopyError("Couldn’t verify and copy this draft. Refresh and try again.");
    } finally {
      check(false);
    }
  };
  if (!saved) return savingError ? <div role="alert" className="flex items-center gap-2">
    <span className="text-danger wrap-anywhere">{savingError}</span>
    <Button onClick={() => { setError(""); retry(attempt + 1); }}>Retry</Button>
  </div> : <p role="status" className="text-fg-muted">Restoring your private draft…</p>;
  const { earlier } = saved;
  const disabled = checking || busy;
  const suggestion = state.suggestion;
  const preview = (text: PrDescription, label: string, generated = false) =>
    <Preview text={text} label={label} disabled={disabled || sameText(text, draft)} use={() => update(text, true)} suggestion={generated} />;
  return (
    <section className="grid min-w-0 gap-3" data-completion={state.completedAt ? "finished" : "ready"}>
      <div className="grid gap-1">
        <h3 className="flex items-center gap-2 text-lg font-semibold" aria-live="polite">
          {busy && !state.completedAt ? <Spinner /> : <Check aria-hidden className="size-5 text-success" />}
          {state.completedAt ? "Review finished locally" : busy ? "Checking review…" : "Ready to finish"}
        </h3>
        {state.completedAt ?
          <p className="text-fg-muted">Decision saved <time className="tabular-nums" dateTime={state.completedAt}>{localTimestamp(state.completedAt)}</time>. {peer ? "No reply or vote was submitted." : "No pull request was created."}</p> :
          <p className="text-fg-muted">Items and files approved · Feedback resolved · Required tests passed</p>}
      </div>
      <div className="grid gap-1 border-t border-border pt-3">
        <h4 className="font-semibold">{peer ? "Reply to the author" : "Your pull request"}</h4>
        {state.outdatedDescription && <p className="text-xs text-warning" data-outdated-description>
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
          <Button size="xs" disabled={checking} focusableWhenDisabled onClick={event => {
            const retry = event.currentTarget;
            void afterSave(() => {
              if (document.activeElement === retry) body.current?.focus();
            });
          }}>Retry save</Button>
        </div>}
        <div className="flex flex-wrap items-center gap-2">
          {!peer && <Button size="xs" disabled={disabled || !draft.title.trim()} onClick={() => void copy(draft.title, "Title")}>Copy title</Button>}
          <Button size="xs" disabled={disabled || !draft.body.trim()} onClick={() => void copy(draft.body, peer ? "Reply" : "Description")} data-copy-draft>
            <Copy aria-hidden />{peer ? "Copy reply" : "Copy description"}
          </Button>
          {copied && <span className="text-xs text-success" role="status">{copied}</span>}
        </div>
        {copyError && <p role="alert" className="text-danger">{copyError}</p>}
        <div className="mt-1 flex flex-wrap items-center gap-3 rounded-md bg-canvas p-3">
          <p className="min-w-0 flex-1 basis-meter text-xs text-fg-muted">
            {state.completedAt ? "Your draft stays local. You can still edit and copy it."
              : "Finish review saves your decision locally. Your draft stays private. Nothing is published and no vote is cast."}
          </p>
          {state.completedAt ? home &&
            <Button variant="accent" onClick={() => void afterSave(home)} disabled={checking} focusableWhenDisabled data-finish-home>
              <House aria-hidden />Back to all reviews
            </Button> :
            <Button variant="accent" onClick={() => void afterSave(finish)} disabled={disabled} focusableWhenDisabled data-finish-review>
              <Check aria-hidden />Finish review
            </Button>}
        </div>
        {undo && <div className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
          <Button size="xs" variant="ghost" data-undo-draft disabled={disabled || sameText(undo, draft)} onClick={() => update(undo, true)}>
            <RotateCcw aria-hidden />Restore previous text
          </Button>
          <span role="status">{message}</span>
        </div>}
        {!sameText(draft, state.draft!) && <details className="text-sm">
          <summary className="cursor-pointer py-1 text-fg-muted focus-visible:outline-2 focus-visible:outline-ring">Preview original draft</summary>
          {preview(state.draft!, "Use original draft")}
        </details>}
        {earlier && <details className="text-sm">
          <summary className="cursor-pointer py-1 text-fg-muted focus-visible:outline-2 focus-visible:outline-ring">
            Earlier private draft · {revisionName(earlier.head, head)}
          </summary>
          <p className="mb-2 text-xs text-warning">Check any claims about the earlier revision before sharing. <span className="font-mono wrap-anywhere select-all">{earlier.head}</span></p>
          {preview(earlier, "Use earlier text")}
        </details>}
      </div>
      {state.textAgent && <div className="grid min-w-0 gap-2 border-t border-border pt-3" data-suggestion={suggestion?.kind ?? "none"}>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="xs" data-suggest-text disabled={disabled || suggestion?.kind === "writing"} onClick={() => void afterSave(suggest)}>
            {suggestion?.kind === "writing" ? "Writing…" : suggestion ? "Suggest again" : peer ? "Suggest a reply" : "Suggest PR text"}
          </Button>
          <span className="text-xs text-fg-muted">{suggestion?.kind === "writing" ? suggestion.model : state.textAgent.model} · Low effort · Read-only</span>
        </div>
        <p className="text-xs text-fg-muted">
          {peer ? "The model receives the revision, item titles, changed paths and passed suites." :
            "The model receives the revision, item titles, changed paths, patch excerpts and passed suites."} Your edits and notes stay private.
        </p>
        {suggestion?.kind === "failed" && <p role="alert" className="text-sm text-danger">{suggestion.error}</p>}
        {suggestion?.kind === "ready" && <>
          <h5 className="text-xs font-medium" role="status">Suggested text · {suggestion.model}</h5>
          {preview(suggestion.text, "Use this text", true)}
        </>}
      </div>}
    </section>
  );
}

export function Finish({ visit, ...props }: FinishProps & { visit: (blocker: Blocker) => void }) {
  const { state } = props;
  if (!state.readiness.ready) return <Remaining blockers={state.readiness.blockers} verification={state.verification} visit={visit} />;
  if (!confirmedTests(state)) return <Remaining visit={visit} blockers={[{
    key: "tests", code: "tests_unavailable", message: "Couldn’t confirm the required tests for this revision. Refresh checks and review the suite results.",
  }]} />;
  if (!state.draft || !state.token || !state.head) return <p role="alert">Completion unavailable. Refresh checks to try again.</p>;
  return <Ready key={state.ownership + "/" + state.head + "/" + state.token} {...props} />;
}
