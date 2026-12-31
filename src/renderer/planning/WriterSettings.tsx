import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import type { AgentSetup, ReviewView } from "../../core/types";
import type { Api } from "../api";
import { privateLabel } from "../navigation/copy";
import { RunApprovals } from "./RunApprovals";
import { WriterFields } from "./WriterFields";
import { MODEL } from "../../core/bridge/models";
import { notMade, useUnsaved } from "../closing";
import { madeNotice, type Notice } from "../notice";
import { writer } from "./choices";

type Props = {
  api: Api; view: ReviewView; setup: AgentSetup; close: () => void; refresh: () => void;
  /** The review's notices, for a change the server made and could not answer with. The dialog closes over it as over any other. */
  showNotice?: (notice: Notice) => void;
};

export function WriterSettings({ api, view, setup, close, refresh, showNotice }: Props) {
  const policy = view.sessions?.find(session => session.approvals)?.approvals;
  const [opened] = useState(() => ({ token: setup.token, agent: view.agent, policy }));
  const [first] = useState(() => opened.agent ?? writer("codex"));
  const [agent, choose] = useState(first);
  // The model can be an ID the user typed, and the picker that took it has closed by now.
  useUnsaved(!opened.policy && (agent.provider !== first.provider || agent.model !== first.model || agent.effort !== first.effort || agent.access !== first.access));
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const pending = useRef(false);
  const ownership = view.ownership ?? "mine";
  const access = ownership === "mine" && agent.access === "write" ? "write" : "ask";
  const model = agent.model.trim();
  const stale = setup.token !== opened.token;
  const invalid = !MODEL.test(model);
  const blocked = stale || !!setup.blocked || invalid;
  const retry = setup.retry;
  async function save(restart: boolean) {
    if (pending.current || blocked || (restart && (!retry || retry.blocked))) return;
    pending.current = true;
    setError("");
    setWorking(true);
    try {
      const result = await api.changeAgent(view.review.id, { token: opened.token, agent: { ...agent, access, model }, retry: restart });
      const refused = notMade(result);
      if (refused) setError(refused.message);
      else {
        if (!result.ok) showNotice?.(madeNotice(result.error, view.review.id));
        close();
      }
    } catch {
      setError("Couldn’t confirm the change. Check Writer details before trying again.");
    } finally {
      pending.current = false;
      setWorking(false);
      refresh();
    }
  }
  if (opened.policy) return (
    <Dialog open onOpenChange={open => { if (!open) close(); }}>
      <DialogContent size="form" data-review-settings>
        <DialogHeader heading="Writer settings" />
        <DialogBody>
          <DialogDescription>The provider, model and effort stay fixed until the run ends.</DialogDescription>
          {policy?.key === opened.policy.key && policy.run === opened.policy.run
            ? <RunApprovals api={api} review={view.review.id} policy={policy} refresh={refresh} />
            : <p role="status">This run is no longer active. Reopen Writer settings to see the current options.</p>}
        </DialogBody>
        <DialogFooter><Button variant="ghost" onClick={close}>Done</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !pending.current) close(); }}>
      <DialogContent size="form" data-review-settings>
        <DialogHeader heading={retry ? "Review writer" : "Change agent"} />
        <DialogBody>
          {retry && !stale && <Callout tone="warning" heading={retry.blocked ? "The writer can’t restart" : "No review items were published"}>
            <span className="wrap-anywhere">{privateLabel(retry.blocked ?? retry.reason)}</span>
          </Callout>}
          <DialogDescription>
            {retry && !retry.blocked ? "Restart with the original instructions and comparison. " : ""}
            {ownership === "peer" ? "New questions use this model." : "New questions and fixes use this model."}{" "}
            Follow-ups share earlier messages in that conversation with the selected provider.
          </DialogDescription>
          <div className="rounded-lg border border-border-strong bg-card p-1.5">
            <WriterFields api={api} scope="review" agent={agent} ownership={ownership} disabled={working}
              choose={next => { setError(""); choose(next); }} />
          </div>
          <p className="text-xs text-fg-muted">Questions and Learn always run read-only. Previous sessions stay in Writer details.</p>
          {invalid && <p role="alert" className="text-sm text-danger">Enter a model name, such as {writer(agent.provider).model}.</p>}
          {(stale || setup.blocked || error) && <Callout tone="danger" role="alert" heading="Check before saving">
            {stale ? "The comparison or settings changed. Close this window and reopen the settings." : setup.blocked ?? privateLabel(error)}
          </Callout>}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" disabled={working} onClick={close}>Cancel</Button>
          <Button variant={retry && !retry.blocked ? "outline" : "accent"} disabled={blocked || working}
            data-save-agent onClick={() => void save(false)}>{retry && !retry.blocked ? "Save only" : "Save"}</Button>
          {retry && !retry.blocked && <Button variant="accent" disabled={blocked || working}
            data-restart-writer onClick={() => void save(true)}>Save and restart writer</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
