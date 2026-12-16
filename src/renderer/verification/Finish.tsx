import { ArrowRight, Check, Copy, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import type { PrDescription, ReviewId } from "../../core/types";
import type { Blocker, Completion } from "../../core/verification/types";
import type { Api } from "../api";
import { onDesktopClose } from "../closing";
import { groupOf } from "./status";
import { draftPatch, restoreDraft } from "./drafts";

/** Keep a 300-file review navigable without rendering every outstanding path at the same visual weight. */
function Remaining({ blockers, visit }: { blockers: readonly Blocker[]; visit: (b: Blocker) => void }) {
  const groups = new Map<string, Blocker[]>();
  for (const b of blockers) {
    const label = groupOf(b);
    const rows = groups.get(label) ?? [];
    rows.push(b);
    groups.set(label, rows);
  }
  return (
    <section className="grid min-w-0 gap-2" data-completion="blocked">
      <div className="grid gap-1">
        <h3 className="text-lg font-semibold">Before you finish · {blockers.length}</h3>
        <p className="text-fg-muted">Select a check to review it.</p>
      </div>
      {Array.from(groups, ([name, group]) => (
        <details key={name} className="border-t border-border pt-2" open={group.length < 8}>
          <summary className="cursor-pointer py-1 font-medium focus-visible:outline-2 focus-visible:outline-ring">{name} · {group.length}</summary>
          <ul className="pt-1">
            {group.map((b) => (
              <li key={b.key} data-blocker={b.code}>
                <Button variant="ghost" size="choice" data-blocker-plan={b.plan} onClick={() => visit(b)}>
                  <span className="min-w-0 flex-1 wrap-anywhere">{b.plan && !b.message.includes('"' + b.plan + '"') && <span className="mr-2 font-mono">{b.plan}</span>}{b.message}</span>
                  <ArrowRight aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
        </details>
      ))}
    </section>
  );
}

type FinishProps = {
  api: Api; review: ReviewId; state: Completion; busy: boolean;
  finish: () => void; suggest: () => void; recheck: () => void;
};

function Ready({ api, review, state, finish, busy, suggest, recheck }: FinishProps) {
  const [saved, restore] = useState<ReturnType<typeof restoreDraft>>();
  const [attempt, retry] = useState(0);
  const [edit, set] = useState<PrDescription>();
  const [savingError, setError] = useState("");
  const [copied, setCopied] = useState("");
  const [copyError, setCopyError] = useState("");
  const [checking, check] = useState(false);
  const alive = useRef(false);
  const lastWrite = useRef(0);
  const peer = state.ownership === "peer";
  const head = state.head!;
  useEffect(() => {
    alive.current = true;
    let active = true;
    void api.navigation(review).then((r) => {
      if (!active) return;
      if (!r.ok) return setError(r.error.message);
      restore(restoreDraft(r.data, head, state.ownership));
    }, () => { if (active) setError("Couldn’t load your private draft."); });
    return () => { active = false; alive.current = false; };
  }, [api, review, head, state.ownership, attempt]);

  const update = (value: PrDescription) => {
    setCopyError("");
    setCopied("");
    set(value);
    const at = Math.max(lastWrite.current + 0.001, performance.timeOrigin + performance.now());
    lastWrite.current = at;
    const saved = api.saveNavigation(review, { ...draftPatch(value, head, state.ownership), _writtenAt: at });
    const detach = onDesktopClose(async () => (await saved).ok || at !== lastWrite.current);
    void saved.finally(detach)
      .then((r) => { if (at === lastWrite.current) setError(r.ok ? "" : r.error.message); },
        () => { if (at === lastWrite.current) setError("Couldn’t save your draft. Edit again to retry."); });
  };
  const copy = async (text: string, label: string) => {
    if (busy || checking) return;
    setCopyError("");
    setCopied("");
    check(true);
    try {
      const fresh = await api.verify(review);
      if (!alive.current) return;
      if (!fresh.ok || fresh.data.token !== state.token || fresh.data.head !== head || !fresh.data.readiness.ready) {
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
  const draft = edit ?? saved.current ?? state.draft!;
  const { earlier } = saved;
  return (
    <section className="grid min-w-0 gap-2" data-completion={state.completedAt ? "finished" : "ready"}>
      <div className="grid gap-1">
        <h3 className="flex items-center gap-2 text-lg font-semibold">
          {busy ? <Spinner /> : <Check aria-hidden className="size-5 text-success" />}
          {busy ? "Checking review…" : state.completedAt ? "Review complete" : "Ready to finish"}
        </h3>
        <p className="text-fg-muted">Items and files approved · Feedback resolved · Required tests passed on <span className="font-mono">{head.slice(0, 8)}</span></p>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2">
        <h4 className="font-medium">{peer ? "Reply to the author" : "Pull request draft"}</h4>
        <Button size="xs" variant="ghost" disabled={checking || busy} onClick={() => update(state.draft!)}>
          <RotateCcw aria-hidden />Reset text
        </Button>
      </div>
      {state.outdatedDescription && <p className="text-sm text-fg-muted" data-outdated-description>
        The original description predates the final changes. Check the updated files before sharing.
      </p>}
      {state.textAgent && <div className="grid gap-2" data-suggestion={state.suggestion?.kind ?? "none"}>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="xs" variant="outline" data-suggest-text disabled={checking || busy || state.suggestion?.kind === "writing"} onClick={suggest}>
            {state.suggestion?.kind === "writing" ? "Writing…" : state.suggestion ? "Suggest again" : peer ? "Suggest a reply" : "Suggest a description"}
          </Button>
          <span className="text-xs text-fg-muted">{state.textAgent.model} · Low effort · Read-only</span>
        </div>
        {state.suggestion?.kind === "failed" && <p role="alert" className="text-sm text-danger">{state.suggestion.error}</p>}
        {state.suggestion?.kind === "ready" && <div className="grid gap-2 border-l-2 border-accent pl-3" data-suggested-text>
          {state.suggestion.text.title && <p className="font-medium wrap-anywhere">{state.suggestion.text.title}</p>}
          <p className="max-h-picker overflow-auto text-sm whitespace-pre-wrap wrap-anywhere">{state.suggestion.text.body}</p>
          <Button className="justify-self-start" size="xs" data-use-suggestion
            disabled={checking || busy || draft.title === state.suggestion.text.title && draft.body === state.suggestion.text.body}
            onClick={() => { if (state.suggestion?.kind === "ready") update(state.suggestion.text); }}>Use this text</Button>
        </div>}
      </div>}
      {earlier && <details className="text-sm text-fg-muted">
        <summary className="cursor-pointer focus-visible:outline-2 focus-visible:outline-ring">Earlier private draft · {earlier.head.slice(0, 8)}</summary>
        <p className="mt-2 whitespace-pre-wrap wrap-anywhere">{earlier.title && earlier.title + "\n"}{earlier.body}</p>
      </details>}
      {!peer && <label className="grid min-w-0 gap-1">
        <span className="text-xs text-fg-muted">Title</span>
        <Input data-pr-title readOnly={checking} value={draft.title} onChange={(e) => update({ ...draft, title: e.currentTarget.value })} />
      </label>}
      <label className="grid min-w-0 gap-1">
        <span className="text-xs text-fg-muted">{peer ? "Reply" : "Description"}</span>
        <Textarea className="max-h-picker" data-pr-body readOnly={checking} value={draft.body} onChange={(e) => update({ ...draft, body: e.currentTarget.value })} />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        {!peer && <Button variant="outline" size="xs" disabled={busy || checking || !draft.title.trim()} onClick={() => void copy(draft.title, "Title")}>Copy title</Button>}
        <Button variant="outline" disabled={busy || checking || !draft.body.trim()} onClick={() => void copy(draft.body, peer ? "Reply" : "Description")} data-copy-draft>
          <Copy aria-hidden />{peer ? "Copy reply" : "Copy description"}
        </Button>
        {copied && <span className="text-xs text-success" role="status">{copied}</span>}
        {!state.completedAt && <Button className="ml-auto" variant="accent" onClick={finish} disabled={busy || checking} data-finish-review>Finish review</Button>}
      </div>
      {copyError && <p role="alert" className="text-danger">{copyError}</p>}
      {savingError && <p role="alert" className="text-danger">{savingError}</p>}
      <p className="text-xs text-fg-muted">Your edits stay private. Finishing records a local decision only.</p>
    </section>
  );
}

export function Finish({ visit, ...props }: FinishProps & { visit: (blocker: Blocker) => void }) {
  const { state } = props;
  if (!state.readiness.ready) return <Remaining blockers={state.readiness.blockers} visit={visit} />;
  if (!state.draft || !state.token || !state.head) return <p role="alert">Completion unavailable. Refresh checks to try again.</p>;
  return <Ready key={state.token} {...props} />;
}
