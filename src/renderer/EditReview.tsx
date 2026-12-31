import { Pencil } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FieldLabel } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverFooter, PopoverHeader, PopoverTrigger } from "@/components/ui/popover";
import { parseRef, type ReviewView } from "../core/types";
import type { Act } from "./api";
import { useUnsaved } from "./closing";

/**
 * The review's title and its two branches. Pointing it at other branches is the way back when git can no longer read
 * one of them, such as after a branch is renamed. Approvals, threads and the items' words are kept either way. A
 * settled review keeps its branches, so only its title can change.
 */
export function EditReview({ review, act, open, onOpenChange }: { review: ReviewView; act: Act; open: boolean; onOpenChange: (open: boolean) => void }) {
  const r = review.review;
  /** The fields typed in since the form opened. One left alone shows the review as it is now, which can change under the form. */
  const [typed, setTyped] = useState<{ title?: string; base?: string; tip?: string }>({});
  const { title = r.title, base = r.base, tip = r.tip } = typed;
  const [saving, setSaving] = useState(false);
  const settled = r.settledAt !== null;
  // Only an opening starts again: the review changes under an open form when the title is saved, and the branches typed
  // next to it are still waiting for their own answer then.
  useEffect(() => {
    if (open) setTyped({});
  }, [open]);

  const [b, t] = [base.trim(), tip.trim()];
  const bad = parseRef(b) === null ? "Base" : parseRef(t) === null ? "Tip" : null;
  const why = title.trim() === "" ? "The review needs a title." : bad !== null ? `${bad} isn't a branch, tag or commit name git would take.` : b === t ? "The two branches are the same, so there is nothing between them." : null;
  const renamed = title.trim() !== r.title;
  const moved = b !== r.base || t !== r.tip;
  // Closing drops the edits, so only an open form has any.
  useUnsaved(open && (renamed || moved));
  const save = async () => {
    if (why !== null || saving) return;
    setSaving(true);
    const done = (!renamed || (await act({ kind: "rename", title: title.trim() }))) && (!moved || (await act({ kind: "set_refs", base: b, tip: t })));
    setSaving(false);
    if (done) onOpenChange(false);
  };
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger
        render={
          <Button variant="ghost" size="xs" data-edit-review>
            <Pencil aria-hidden />
            Edit
          </Button>
        }
      />
      <PopoverContent size="md" align="end">
        <PopoverHeader
          heading="Edit the review"
          description={settled ? "This review is settled, so only its title can change. Bring it back to change a branch." : "Changing a branch changes what the review compares. Approvals, threads and the items' words are kept."}
        />
        <label className="grid gap-1.5">
          <FieldLabel>Title</FieldLabel>
          <Input value={title} onChange={(e) => setTyped((t) => ({ ...t, title: e.target.value }))} data-edit-title />
        </label>
        <div className="flex gap-3">
          <label className="grid min-w-0 flex-1 gap-1.5">
            <FieldLabel>Tip</FieldLabel>
            <Input value={tip} onChange={(e) => setTyped((t) => ({ ...t, tip: e.target.value }))} spellCheck={false} disabled={settled} className="font-mono" data-edit-tip />
          </label>
          <label className="grid min-w-0 flex-1 gap-1.5">
            <FieldLabel>Base</FieldLabel>
            <Input value={base} onChange={(e) => setTyped((t) => ({ ...t, base: e.target.value }))} spellCheck={false} disabled={settled} className="font-mono" data-edit-base />
          </label>
        </div>
        <PopoverFooter hint={why ?? undefined}>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="accent" disabled={why !== null || saving || (!renamed && !moved)} onClick={() => void save()} data-edit-save>
            Save
          </Button>
        </PopoverFooter>
      </PopoverContent>
    </Popover>
  );
}
