import { useCallback, useEffect, useRef, useState } from "react";
import type { SetupModel, SetupRun } from "../core/verification/suggest";
import type { Result } from "../core/types";
import type { Api } from "./api";

const READ_MS = 800;

/**
 * One suggested setup at a time, from the request to its answer. `finished` is called once for a run that was not
 * cancelled. Closing the dialog cancels, since nobody is left to read the answer.
 */
export function useSetupSuggestion(api: Api, finished: (run: Result<SetupRun>) => void) {
  const [model, setModel] = useState<Result<SetupModel>>();
  const [running, setRunning] = useState<SetupModel>();
  const current = useRef<{ key?: string }>(undefined);
  const answer = useRef(finished);
  useEffect(() => { answer.current = finished; });

  const cancel = useCallback(() => {
    const job = current.current;
    current.current = undefined;
    setRunning(undefined);
    // A request still on its way has no key yet. `suggest` cancels that run when it learns it.
    if (job?.key) void api.cancelSetup(job.key);
  }, [api]);
  useEffect(() => {
    let mounted = true;
    void api.setupModel().then(r => { if (mounted) setModel(r); });
    return () => { mounted = false; cancel(); };
  }, [api, cancel]);

  const suggest = async (path: string) => {
    if (current.current || !model?.ok) return;
    const job: { key?: string } = current.current = {};
    setRunning(model.data);
    let run = await api.suggestSetup(path);
    if (run.ok) job.key = run.data.key;
    if (current.current !== job) {
      if (job.key) void api.cancelSetup(job.key);
      return;
    }
    if (run.ok) setRunning(run.data.agent);
    while (run.ok && run.data.state.kind === "working") {
      await new Promise(done => setTimeout(done, READ_MS));
      if (current.current !== job) return;
      run = await api.readSetup(run.data.key);
      if (current.current !== job) return;
    }
    current.current = undefined;
    setRunning(undefined);
    answer.current(run);
  };
  return { model, running, suggest, cancel };
}
