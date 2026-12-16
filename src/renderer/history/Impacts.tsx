import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import type { Impact } from "../../core/history/types";
import type { ItemId, ReviewId } from "../../core/types";
import type { Api } from "../api";

export function ImpactButton({ api, impact, review, onSaved, onItem }: {
  api: Pick<Api, "reassess">; impact: Impact; review: ReviewId; onSaved: () => void; onItem?: (id: ItemId) => void;
}) {
  const [open, setOpen] = useState(false);
  const [selected, select] = useState<Set<ItemId>>(new Set());
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const total = new Set(impact.groups.flatMap((g) => g.items.map((item) => item.id))).size;
  async function confirm() {
    setBusy(true);
    try {
      const r = await api.reassess(review, impact.token, [...selected]);
      if (!r.ok) return setError(r.error.message);
      setOpen(false);
      onSaved();
    } catch {
      setError("Couldn’t confirm which items were reopened. Refresh before trying again.");
    } finally {
      setBusy(false);
    }
  }
  function toggle(items: readonly ItemId[], checked: boolean) {
    select((old) => {
      const next = new Set(old);
      for (const id of items) checked ? next.add(id) : next.delete(id);
      return next;
    });
  }
  return (
    <>
      <Button size="xs" variant="outline" data-impact onClick={() => { setError(""); setOpen(true); }}>
        {total} related {total === 1 ? "approval" : "approvals"}
      </Button>
      <Dialog open={open} onOpenChange={(v) => { if (!busy) setOpen(v); }}>
        <DialogContent size="form" data-impact-decisions>
          <DialogHeader heading="Check related approvals" />
          <DialogBody>
            <DialogDescription className="leading-relaxed">
              <span className="font-mono wrap-anywhere">{impact.path}</span> changed after you approved these items.
              Their files still import it. Select any behaviours you want to review again. Other approvals will stand.
            </DialogDescription>
            {impact.groups.map((g) => {
              const ids = g.items.map((item) => item.id);
              const checked = ids.filter((id) => selected.has(id)).length;
              return (
                <section className="grid gap-1 border-t border-border pt-3" key={g.reason}>
                  <label className="flex min-h-7 items-center gap-2 font-medium">
                    <Checkbox disabled={busy} checked={checked === ids.length} indeterminate={checked > 0 && checked < ids.length}
                      onCheckedChange={(v) => toggle(ids, v)} />
                    <span className="wrap-anywhere">{g.reason}</span>
                  </label>
                  {g.items.map((item) => (
                    <div key={item.id} className="ml-4 flex items-center justify-between gap-2">
                      <label className="flex min-h-8 items-center gap-2">
                        <Checkbox disabled={busy} checked={selected.has(item.id)} onCheckedChange={(v) => toggle([item.id], v)} />
                        {item.title}
                      </label>
                      {onItem && <Button size="xs" variant="ghost" disabled={busy} onClick={() => { setOpen(false); onItem(item.id); }}>Inspect</Button>}
                    </div>
                  ))}
                  <details className="ml-4 text-xs text-fg-muted">
                    <summary className="cursor-pointer">Show {g.files.length === 1 ? "file" : g.files.length + " files"}</summary>
                    {g.files.map((file) => <p className="py-1 font-mono wrap-anywhere" key={file}>{file}</p>)}
                  </details>
                </section>
              );
            })}
            <p className="text-xs text-fg-muted">
              Based on direct relative imports. Check indirect uses and aliases separately.
              {impact.incomplete && " Some source files could not be read."}
            </p>
            {error && <p role="alert" className="text-danger">{error}</p>}
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>Later</Button>
            <Button variant="accent" onClick={() => void confirm()} disabled={busy} data-impact-apply>
              {busy ? "Saving…" : selected.size ? "Reopen " + selected.size + (selected.size < total ? " and keep the rest" : "") : "Keep all approvals"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
