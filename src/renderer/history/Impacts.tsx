import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import type { Impact } from "../../core/history/types";
import type { ItemId, ReviewId } from "../../core/types";
import { notMade } from "../closing";
import { madeNotice, type Notice } from "../notice";
import type { Api } from "../api";
import { plainLabel } from "../navigation/copy";

export function ScanLimits({ notes }: { notes?: readonly string[] }) {
  if (!notes?.length) return null;
  return (
    <details className="text-sm text-fg-muted" data-impact-limits>
      <summary className="cursor-pointer text-warning">Some dependencies need a manual check</summary>
      <ul className="mt-1 grid list-disc gap-1 pl-5">
        {notes.map(note => <li key={note} className="wrap-anywhere">{note}</li>)}
      </ul>
    </details>
  );
}

export function ImpactButton({ api, impact, review, onSaved, onItem, showNotice }: {
  api: Pick<Api, "reassess">; impact: Impact; review: ReviewId; onSaved: () => void; onItem?: (id: ItemId) => void;
  /** The review's notices, for a decision the server took and could not answer with. The dialog closes over it as over any other. */
  showNotice?: (notice: Notice) => void;
}) {
  const [open, setOpen] = useState(false);
  const [selected, select] = useState<Set<ItemId>>(new Set());
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const total = new Set(impact.groups.flatMap((g) => g.items.map((item) => item.id))).size;
  async function confirm() {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    try {
      const r = await api.reassess(review, impact.token, [...selected]);
      const refused = notMade(r);
      if (refused) return setError(refused.message);
      if (!r.ok) showNotice?.(madeNotice(r.error, review));
      setOpen(false);
      onSaved();
    } catch {
      setError("Couldn’t confirm which items were reopened. Refresh before trying again.");
    } finally {
      saving.current = false;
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
        {impact.property ? "Check " + impact.property : "Check " + total + " related " + (total===1?"approval":"approvals")}
      </Button>
      <Dialog open={open} onOpenChange={(v) => { if (!busy) setOpen(v); }}>
        <DialogContent size="form" data-impact-decisions>
          <DialogHeader heading="Check related approvals" />
          <DialogBody>
            <DialogDescription className="leading-relaxed">
              {impact.property ? <>Check every possible use of <code>{impact.property}</code> in this comparison.</> : impact.previousPath ? <>
                An import that used to resolve to <span className="font-mono wrap-anywhere">{impact.previousPath}</span>
                {" now resolves to "}<span className="font-mono wrap-anywhere">{impact.path}</span>.
              </> : <>
                These items depend on <span className="font-mono wrap-anywhere">{impact.path}</span>, which changed after approval.
              </>} Select any behaviours to review again. Other approvals will stand.
            </DialogDescription>
            {impact.groups.map((g) => {
              const ids = g.items.map((item) => item.id);
              const checked = ids.filter((id) => selected.has(id)).length;
              return (
                <section className="grid gap-1 border-t border-border pt-3" key={g.reason}>
                  <label className="flex min-h-7 items-center gap-2 font-medium">
                    {!!ids.length && <Checkbox disabled={busy} checked={checked === ids.length} indeterminate={checked > 0 && checked < ids.length}
                      onCheckedChange={(v) => toggle(ids, v)} />}
                    <span className="wrap-anywhere">{g.via?.length ? g.reason.replace(" through " + g.via.join(" and "), "") : g.reason}</span>
                  </label>
                  {g.via?.length ? <p className="ml-4 text-xs text-fg-muted" data-impact-via>
                    Re-exported through <span className="font-mono wrap-anywhere">{g.via.join(" → ")}</span>
                  </p> : null}
                  {g.items.map((item) => (
                    <div key={item.id} className="ml-4 flex items-center justify-between gap-2">
                      <label className="flex min-h-8 items-center gap-2">
                        <Checkbox disabled={busy} checked={selected.has(item.id)} onCheckedChange={(v) => toggle([item.id], v)} />
                        <span className="wrap-anywhere">{plainLabel(item.title)}</span>
                      </label>
                      {onItem && <Button size="xs" variant="ghost" aria-label={"Inspect " + plainLabel(item.title)} disabled={busy} onClick={() => { setOpen(false); onItem(item.id); }}>Inspect</Button>}
                    </div>
                  ))}
                  <details className="ml-4 text-xs text-fg-muted">
                    <summary className="cursor-pointer">Show {g.files.length === 1 ? "file" : g.files.length + " files"}</summary>
                    {g.files.map((file) => <p className="py-1 font-mono wrap-anywhere" key={file}>{file}</p>)}
                  </details>
                </section>
              );
            })}
            <ScanLimits notes={impact.notes} />
            {!impact.property && <p className="text-xs text-fg-muted">
              Checked local imports, aliases and re-exports. A caller that passes data to another component can affect it without an import.
            </p>}
            {error && <p role="alert" className="text-danger">{error}</p>}
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>Later</Button>
            <Button variant="accent" onClick={() => void confirm()} disabled={busy} data-impact-apply>
              {busy ? "Saving…" : selected.size ? "Reopen " + selected.size + (selected.size < total ? " and keep the rest" : "") : impact.property ? "Accept these effects" : "Keep all approvals"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
