import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogHeader } from "@/components/ui/dialog";
import type { Result, ReviewId, SessionActivity, ThreadView } from "../core/types";
import type { Api } from "./api";

/** Fetch only on demand. The snapshot stays still while the reviewer reads it. */
export function ActivityButton({ api, review, thread }: { api: Api; review: ReviewId; thread: ThreadView }) {
  const [open, setOpen] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState<Result<SessionActivity> | null>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!open) return;
    let current = true;
    setLoading(true);
    void api.activity(review, thread.n).then((value) => {
      if (!current) return;
      setResult(value);
      setLoading(false);
    });
    return () => { current = false; };
  }, [api, review, thread.n, open, refresh]);

  const session = result?.ok ? result.data : null;
  return (
    <>
      <Button variant="ghost" size="xs" onClick={() => { setResult(null); setOpen(true); }} aria-label={`Activity for ${thread.title}`}>
        Activity
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent aria-describedby={undefined} data-session-activity>
          <DialogHeader heading="Session activity">
            <Button variant="ghost" size="xs" disabled={loading} onClick={() => setRefresh((n) => n + 1)}>
              {loading ? "Reading…" : "Refresh"}
            </Button>
          </DialogHeader>
          <DialogBody aria-busy={loading}>
            <div>
              <h3 className="font-medium wrap-anywhere">{thread.title}</h3>
              {session && <p className="text-fg-muted">{session.thread.providerInstanceId} · {session.thread.model} · {session.thread.status}</p>}
            </div>
            {result && !result.ok && <p role="alert" className="text-danger wrap-anywhere">{result.error.message}</p>}
            {session && (
              <>
                {session.error && <p role="alert" className="text-danger wrap-anywhere">{session.error}</p>}
                {session.thread.pendingRequestCount > 0 && <p role="status" className="text-warning">Waiting for input. This preview can only display the session.</p>}
                {session.messages.length === 0 && <p className="text-fg-muted">No messages yet.</p>}
                {session.messages.length === 20 && <p className="text-fg-muted">Showing the latest 20 messages.</p>}
                {session.messages.map((message, i) => (
                  <section key={i} className="grid gap-1 border-t border-border pt-3">
                    <h4 className="text-xs font-medium text-fg-muted">{message.role === "assistant" ? "Assistant" : message.role === "system" ? "System" : "Request"}</h4>
                    <p className="whitespace-pre-wrap wrap-anywhere">{message.text}</p>
                  </section>
                ))}
              </>
            )}
          </DialogBody>
        </DialogContent>
      </Dialog>
    </>
  );
}
