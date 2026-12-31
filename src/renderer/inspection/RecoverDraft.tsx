import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { SourceTokens } from "../SourceTokens";
import { defaultSubject, type SourceDraft } from "./draft";
import { recoverText } from "./reconcile";
import { useUnsaved } from "../closing";

/** No writes here. The user applies a resolution to a new draft, then sees its diff against the new commit. */
export function RecoverDraft({ path, draft, latest, onPreview }: {
  path: string; draft: SourceDraft; latest: SourceDraft; onPreview: (value: string) => void;
}) {
  const resolution = useMemo(() => recoverText(draft.original, draft.value, latest.original), [draft, latest]);
  const [choice, setChoice] = useState<string>();
  // Either starting point is one press away again. Lines typed over one are not.
  useUnsaved(resolution.kind === "overlap" && choice !== undefined && choice !== resolution.current && choice !== resolution.mine);
  const value = resolution.kind === "disjoint" ? resolution.text
    : choice === undefined ? null : resolution.prefix + choice + resolution.suffix;
  const code = (label: string, body: string) => (
    <div className="grid min-w-0 gap-1">
      <p className="text-xs font-medium text-fg-muted">{label}</p>
      <pre className="tab-2 min-w-0 rounded-md bg-canvas p-2 font-mono text-xs/relaxed whitespace-pre-wrap wrap-anywhere">
        {body ? <SourceTokens path={path} text={body} /> : <span className="text-fg-muted">No lines</span>}
      </pre>
    </div>
  );
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-recover-draft>
      <div className="grid min-w-0 content-start gap-3 overflow-y-auto p-3 text-sm">
        {resolution.kind === "disjoint" ? <p>
          {value === latest.original ? "Your changes are already in the latest commit."
            : "The edits affect separate lines. Check the combined draft against the latest commit before saving."}
        </p> : <>
          <p>Both versions touch the same area near line {resolution.line}. Select your starting point, then edit the result if needed.</p>
          <details>
            <summary className="cursor-pointer text-xs text-fg-muted">Original version</summary>
            {code("Before either edit", resolution.base)}
          </details>
          {code("Latest commit", resolution.current)}
          {code("Your draft", resolution.mine)}
          <div className="flex flex-wrap gap-2">
            <Button size="xs" variant="outline" aria-pressed={choice === resolution.current} onClick={() => setChoice(resolution.current)}>Start from latest</Button>
            <Button size="xs" variant="outline" aria-pressed={choice === resolution.mine} onClick={() => setChoice(resolution.mine)} data-start-from-draft>Start from my draft</Button>
          </div>
          {choice !== undefined && <label className="grid min-w-0 gap-1 text-xs font-medium">
            Replacement lines
            <textarea rows={Math.min(18, Math.max(3, choice.split("\n").length))} spellCheck={false}
              className="tab-2 min-w-0 resize-y rounded-md border border-border bg-card p-2 font-mono font-normal"
              value={choice} onChange={(e) => setChoice(e.currentTarget.value)} data-recovery-text />
          </label>}
        </>}
      </div>
      <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-border px-3 py-2">
        <span className="min-w-0 flex-1 basis-menu text-xs wrap-anywhere text-fg-muted">
          {value === latest.original ? "There’s no change to commit. Go back to keep or discard your original draft."
            : value !== null && value !== draft.value && draft.subject?.trim() && draft.subject !== defaultSubject(path)
              ? <>Preview starts with “<bdi>{defaultSubject(path)}</bdi>”. You can restore the previous subject or the original draft.</>
              : "Preview replaces this draft. You can undo it before committing."}
        </span>
        <Button disabled={value === null || value === latest.original} onClick={() => value !== null && onPreview(value)} data-preview-recovery>
          Preview new draft
        </Button>
      </div>
    </div>
  );
}
