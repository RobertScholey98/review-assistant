import { ArrowRight, Check, Copy, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { ReviewId } from "../../core/types";
import type { Blocker, Completion } from "../../core/verification/types";
import type { Api } from "../api";

function groupOf(blocker: Blocker) {
  if (blocker.code.startsWith("tests_")) return "Verification";
  if (blocker.code === "item_parked") return "Parked";
  if (blocker.code.startsWith("conversation_")) return "Feedback";
  if (blocker.item) return "Review items";
  if (blocker.path) return "Files";
  return "Outstanding work";
}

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
    <section className="grid gap-3" data-completion="blocked">
      <div className="grid gap-1">
        <h3 className="text-lg font-semibold">Before you finish</h3>
        <p className="text-fg-muted">Open a check to go directly to the remaining work.</p>
      </div>
      {Array.from(groups, ([name, group]) => (
        <details key={name} className="border-t border-border pt-2" open={group.length < 8}>
          <summary className="cursor-pointer py-1 font-medium">{name} · {group.length}</summary>
          <ul className="pt-1">
            {group.map((b) => (
              <li key={b.key} data-blocker={b.code}>
                <Button variant="ghost" size="choice" onClick={() => visit(b)}>
                  <span className="min-w-0 flex-1 wrap-anywhere">{b.message}</span>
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

type Draft = { title: string; body: string };
const draftKey = "finishDraft";
function isDraft(value: unknown): value is Draft & { head: string } {
  return typeof value === "object" && value !== null && "title" in value && typeof value.title === "string" &&
    "body" in value && typeof value.body === "string" && "head" in value && typeof value.head === "string";
}

function Ready({ api, review, state, finish, busy, onStale }: {
  api: Api; review: ReviewId; state: Completion; finish: () => void; busy: boolean; onStale: (next: Completion) => void;
}) {
  const [draft, set] = useState<Draft>(state.draft!);
  const [earlier, keep] = useState<Draft>();
  const [savingError, setError] = useState("");
  const [copied, setCopied] = useState("");
  const [checking, check] = useState(false);
  const [requesting, setRequesting] = useState(false);
  const submitting = useRef(false);
  const edited = useRef(false);
  const lastWrite = useRef(0);
  const peer = state.ownership === "peer";
  const head = state.head!;
  useEffect(() => {
    let active = true;
    void api.navigation(review).then((r) => {
      if (!active || edited.current || !r.ok) return;
      const saved = r.data[draftKey];
      if (!isDraft(saved)) return;
      if (saved.head === head) set(saved);
      else keep(saved);
    });
    return () => { active = false; };
  }, [api, review, head]);

  const update = (value: Draft) => {
    edited.current = true;
    setCopied("");
    set(value);
    const at = performance.timeOrigin + performance.now();
    lastWrite.current = at;
    void api.saveNavigation(review, { [draftKey]: { title: value.title, body: value.body, head }, _writtenAt: at })
      .then((r) => { if (at === lastWrite.current) setError(r.ok ? "" : r.error.message); });
  };
  const suggest = async () => {
    if (submitting.current || !state.token) return;
    submitting.current = true;
    setRequesting(true);
    setError("");
    try {
      const next = await api.suggestDraft(review, state.token);
      if (next.ok) onStale(next.data);
      else setError(next.error.message);
    } catch {
      setError("Couldn’t confirm the request. Check Activity before trying again.");
    } finally {
      submitting.current = false;
      setRequesting(false);
    }
  };
  const copy = async (text: string, label: string) => {
    if (checking) return;
    setError("");
    check(true);
    try {
      const fresh = await api.verify(review);
      if (!fresh.ok) return setError(fresh.error.message);
      if (fresh.data.token !== state.token || !fresh.data.readiness.ready) {
        onStale(fresh.data);
        return setError("The review changed. Recheck it before copying.");
      }
      await navigator.clipboard.writeText(text);
      setCopied(label + " copied");
    } catch {
      setError("Couldn’t copy. Select the text and copy it manually.");
    } finally {
      check(false);
    }
  };
  return (
    <section className="grid min-w-0 gap-3" data-completion={state.completedAt ? "finished" : "ready"}>
      <div className="grid gap-1">
        <h3 className="flex items-center gap-2 text-lg font-semibold"><Check aria-hidden className="size-5 text-success" />
          {state.completedAt ? "Review complete" : "Ready to finish"}
        </h3>
        <p className="text-fg-muted">Every item and file is approved. Feedback is resolved and required tests passed on <span className="font-mono">{head.slice(0, 8)}</span>.</p>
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
          <Button size="xs" variant="outline" data-suggest-text disabled={requesting || checking || busy || state.suggestion?.kind === "writing"} onClick={() => void suggest()}>
            {requesting || state.suggestion?.kind === "writing" ? "Writing…" : state.suggestion ? "Suggest again" : peer ? "Suggest a reply" : "Suggest a description"}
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
        <summary className="cursor-pointer">Your draft from an earlier revision</summary>
        <p className="mt-2 whitespace-pre-wrap wrap-anywhere">{earlier.title && earlier.title + "\n"}{earlier.body}</p>
      </details>}
      {!peer && <label className="grid min-w-0 gap-1">
        <span className="text-xs text-fg-muted">Title</span>
        <Input data-pr-title value={draft.title} onChange={(e) => update({ ...draft, title: e.currentTarget.value })} />
      </label>}
      <label className="grid min-w-0 gap-1">
        <span className="text-xs text-fg-muted">{peer ? "Reply" : "Description"}</span>
        <Textarea className="max-h-picker" data-pr-body value={draft.body} onChange={(e) => update({ ...draft, body: e.currentTarget.value })} />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        {!peer && <Button variant="outline" size="xs" disabled={checking || !draft.title.trim()} onClick={() => void copy(draft.title, "Title")}>Copy title</Button>}
        <Button variant="outline" disabled={checking || !draft.body.trim()} onClick={() => void copy(draft.body, peer ? "Reply" : "Description")} data-copy-draft>
          <Copy aria-hidden />{peer ? "Copy reply" : "Copy description"}
        </Button>
        {copied && <span className="text-xs text-success" role="status">{copied}</span>}
        {!state.completedAt && <Button className="ml-auto" variant="accent" onClick={finish} disabled={busy || checking} data-finish-review>Finish review</Button>}
      </div>
      {savingError && <p role="alert" className="text-danger">{savingError}</p>}
      <p className="text-xs text-fg-muted">Finishing records a local decision. Nothing is published, merged or sent to the author.</p>
    </section>
  );
}

export function Finish({ api, review, state, visit, finish, busy, onStale }: {
  api: Api; review: ReviewId; state: Completion; visit: (blocker: Blocker) => void;
  finish: () => void; busy: boolean; onStale: (next: Completion) => void;
}) {
  return state.readiness.ready && state.draft && state.token && state.head
    ? <Ready key={state.token} api={api} review={review} state={state} busy={busy} finish={finish} onStale={onStale} />
    : <Remaining blockers={state.readiness.blockers} visit={visit} />;
}
