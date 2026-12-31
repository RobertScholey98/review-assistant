import { useEffect, useState, useRef } from "react";
import { FileCode, ScanSearch, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { DialogBody, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import type { ReviewView } from "../../core/types";
import type { AdvisoryAction, AdvisoryEntry, AdvisoryPreview, AdvisoryRun, Assessor } from "../../core/assessment/advisoryTypes";
import type { Api } from "../api";
import { madeLine } from "../notice";

const names = { sonnet: "Sonnet 5.6 Medium", opus: "Opus 5.6 High" };
const stages = { inventory: "Reading the changes", comparison: "Checking the guide", editor: "Selecting warnings" };
const states = {
  running: "Checking",
  complete: "Assessment ready",
  failed: "Assessment unavailable",
  partial: "Partial assessment",
  interrupted: "Assessment interrupted",
  stopped: "Assessment stopped",
  stale: "Out of date",
};
type FileJump = (path: string) => void;

function Entry({ entry, onFile }: { entry: AdvisoryEntry; onFile: FileJump }) {
  return (
    <div className="grid min-w-0 gap-1">
      <p className="font-medium">{entry.title}</p>
      <p>{entry.reason}</p>
      {!!entry.references?.length && (
        <div className="grid gap-1 border-l border-border-strong pl-2 text-xs text-fg-muted">
          {entry.references.map((text, i) => (
            <p key={i}>{text}</p>
          ))}
        </div>
      )}
      <div className="flex min-w-0 flex-wrap gap-1">
        {entry.files.map(({ path, location }, i) => (
          <Button key={i} variant="ghost" size="choice" onClick={() => onFile(path)}>
            <FileCode aria-hidden />
            <span className="min-w-0 wrap-anywhere">
              {path} · {location}
            </span>
          </Button>
        ))}
      </div>
    </div>
  );
}

function Group({ name, rows, onFile }: { name: string; rows: AdvisoryEntry[]; onFile: FileJump }) {
  if (!rows.length) return null;
  return (
    <details className="border-t border-border py-2">
      <summary className="cursor-pointer font-medium">
        {name} · {rows.length}
      </summary>
      <div className="grid min-w-0 gap-4 pt-3">
        {rows.map((entry, i) => (
          <Entry key={i} entry={entry} onFile={onFile} />
        ))}
      </div>
    </details>
  );
}

function Scope({ preview: p }: { preview: AdvisoryPreview }) {
  return (
    <section className="grid min-w-0 gap-2" data-advisory-preview>
      <h3 className="font-semibold">What goes to Anthropic</h3>
      <p>
        {names[p.model]} will read the committed changes first. It will then see the guide titles and summaries, compare them with
        its reading and select up to three warnings.
      </p>
      <p className="text-fg-muted">
        Includes revision IDs, permitted patches, source context and the assessor’s earlier answers. Excludes private chats,
        approvals, writer reports, attachments and uncommitted work. Check the text for secrets.
      </p>
      <p className="font-mono text-xs">
        {p.base.slice(0, 10)} → {p.tip.slice(0, 10)}
      </p>
      {p.limitations.map((s, i) => (
        <p key={i} className="text-warning">
          {s}
        </p>
      ))}
      <details>
        <summary className="cursor-pointer font-medium">Source files · {p.files.length}</summary>
        {p.files.map((f) => (
          <details key={f.path} className="mt-2 min-w-0 pl-2">
            <summary className="cursor-pointer">{f.path}</summary>
            {f.metadata?.map((x) => (
              <p key={x}>{x}</p>
            ))}
            {f.patch && <pre className="mt-1 overflow-x-auto text-xs">{f.patch}</pre>}
            {f.source && (
              <>
                <p className="mt-2 font-medium">Context</p>
                <pre className="overflow-x-auto text-xs">{f.source}</pre>
              </>
            )}
          </details>
        ))}
      </details>
      <details>
        <summary className="cursor-pointer font-medium">Guide summaries · {p.guide.length}</summary>
        {p.guide.map((x, i) => (
          <div className="mt-2" key={i}>
            <p className="font-medium">
              i{i + 1} · {x.title}
            </p>
            <p>{x.summary}</p>
          </div>
        ))}
      </details>
      <p className="mt-2 border-t border-border pt-3 text-fg-muted">
        One check uses up to three starts on your Claude subscription. No automatic retries. Provider continuations may also
        count. Requires paid spend and extra usage off. Stops starting requests at 65% usage in any reported window.
      </p>
      <p className="text-fg-muted">
        The latest assessment and your feedback stay in this RC profile. Starting again replaces them.
      </p>
    </section>
  );
}

export function AdvisoryPanel({
  review,
  call,
  onFile,
}: {
  review: ReviewView;
  call: NonNullable<Api["advisory"]>;
  onFile: FileJump;
}) {
  const id = review.review.id;
  const [run, setRun] = useState<AdvisoryRun>();
  const [preview, setPreview] = useState<AdvisoryPreview>();
  const [model, choose] = useState<Assessor>("sonnet");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  // What is no failure: a step the server took and could not answer with.
  const [note, setNote] = useState("");
  const [reload, refresh] = useState(0);
  const seq = useRef(0);
  const running = run?.state === "running";
  const report = running ? undefined : run?.report;
  async function request(action: AdvisoryAction) {
    const own = ++seq.current;
    if (action.kind !== "status") {
      setBusy(true);
      setNote("");
    }
    setError("");
    const result = await call(id, action);
    if (own !== seq.current) return;
    setBusy(false);
    if (!result.ok && result.error.code === "applied") {
      // Done all the same, with no run to show for it. It says so, and the run is read again.
      setNote(madeLine(result.error));
      return request({ kind: "status" });
    }
    if (!result.ok) {
      setError(result.error.message);
      setPreview(undefined);
      return;
    }
    setRun(result.data.run);
    setPreview(result.data.preview);
    if (action.kind === "status" && result.data.run) choose(result.data.run.model);
  }
  useEffect(() => {
    void request({ kind: "status" });
    return () => {
      seq.current++;
    };
  }, [id, reload]);
  useEffect(() => {
    if (!running || busy || error) return;
    const timer = setTimeout(() => void request({ kind: "status" }), 1500);
    return () => clearTimeout(timer);
  }, [run, busy, error]);
  const disabled = busy || !!review.requestsPaused || !review.advisoryAvailable;
  return (
    <>
      <DialogBody className="min-w-0 flex-1 content-start">
        <div className="mx-auto grid w-full max-w-sheet min-w-0 gap-4 wrap-anywhere" data-advisory>
          <div className="grid gap-1">
            <h2 className="flex items-center gap-2 text-lg font-semibold">
              <ScanSearch aria-hidden className="size-5" />
              Check the guide
            </h2>
            <DialogDescription className="text-fg-muted">
              A second reading of the committed diff. Findings are advisory only. Your approvals, requests and Finish stay
              unchanged.
            </DialogDescription>
          </div>
          {note && <p role="status" className="text-fg-muted">{note}</p>}
          {error && (
            <div role="alert">
              <p className="text-danger">{error}</p>
              <Button variant="ghost" onClick={() => refresh((n) => n + 1)}>
                Refresh assessment
              </Button>
            </div>
          )}
          {review.requestsPaused && <p className="text-warning">Requests are paused.</p>}
          {preview ? (
            <Scope preview={preview} />
          ) : (
            <>
              {run && (
                <div role="status" className="grid gap-1" data-assessment-state={run.state}>
                  <h3 className="font-semibold">{running ? stages[run.stage] + "…" : states[run.state]}</h3>
                  <p className="text-xs text-fg-muted">
                    {names[run.model]} · {run.tip.slice(0, 10)} · {run.starts} of 3 starts · {new Date(run.at).toLocaleString()}
                  </p>
                  {run.reason && <p>{run.reason}</p>}
                  {running && <p>You can keep reading. Return here for results or to stop. Sent requests may still count.</p>}
                </div>
              )}
              {report && run && (
                <section className="grid min-w-0 gap-2" data-advisory-results>
                  <p className="text-fg-muted">
                    Only titles and summaries were compared. The guide may explain more elsewhere. Check the evidence before
                    acting.
                  </p>
                  {!!report.limitations.length && (
                    <details open className="text-warning">
                      <summary className="cursor-pointer">Limits · {report.limitations.length}</summary>
                      {report.limitations.map((t, i) => (
                        <p key={i} className="mt-1">
                          {t}
                        </p>
                      ))}
                    </details>
                  )}
                  {report.warnings.length === 0 && (
                    <p>No warnings selected. Review the full list for omissions and uncertainty.</p>
                  )}
                  {report.warnings.map((entry) => {
                    const slot = entry.slot!,
                      marked = run.disagreed.includes(slot);
                    return (
                      <section key={slot} className="grid min-w-0 gap-1 border-t border-border py-3">
                        <Entry entry={entry} onFile={onFile} />
                        <div>
                          <Button
                            variant="outline"
                            size="xs"
                            aria-pressed={marked}
                            disabled={busy}
                            onClick={() => void request({ kind: "disagree", run: run.id, slot, value: !marked })}
                          >
                            {marked ? "Disagreed · Undo" : "Disagree"}
                          </Button>
                        </div>
                      </section>
                    );
                  })}
                  <Group name="Unverified or unchecked" rows={report.unchecked} onFile={onFile} />
                  <Group name="Questioned guide claims" rows={report.claims} onFile={onFile} />
                  <Group name="Unexplained in the summaries" rows={report.gaps} onFile={onFile} />
                  <Group name="Proposed explanations" rows={report.links} onFile={onFile} />
                </section>
              )}
              {!running && (
                <section className="grid gap-2 border-t border-border pt-3">
                  <h3 className="font-medium">{run ? "New check" : "Choose an assessor"}</h3>
                  <Segmented
                    aria-label="Assessor"
                    value={model}
                    onValueChange={choose}
                    options={[
                      { value: "sonnet", label: names.sonnet },
                      { value: "opus", label: names.opus },
                    ]}
                  />
                  <p className="text-fg-muted">
                    Preview locally before sending anything. Each check needs your confirmation and uses up to three Claude
                    subscription starts.
                  </p>
                </section>
              )}
            </>
          )}
        </div>
      </DialogBody>
      <DialogFooter>
        {running && run ? (
          <Button variant="outline" disabled={busy} onClick={() => void request({ kind: "stop", run: run.id })}>
            <Square aria-hidden />
            Stop assessment
          </Button>
        ) : preview ? (
          <>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setPreview(undefined);
                refresh((x) => x + 1);
              }}
            >
              Cancel
            </Button>
            <Button
              variant="accent"
              disabled={disabled}
              onClick={() => void request({ kind: "start", token: preview.token, model: preview.model })}
            >
              Start assessment
            </Button>
          </>
        ) : (
          <Button variant="accent" disabled={disabled} onClick={() => void request({ kind: "preview", model })}>
            {busy ? "Checking…" : "Preview assessment"}
          </Button>
        )}
      </DialogFooter>
    </>
  );
}
