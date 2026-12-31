import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, ChevronRight, FolderGit2, FolderOpen, Play, Plus, Settings2 } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { permissions } from "./planning/WriterFields";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Truncate } from "@/components/ui/truncate";
import { Spinner } from "@/components/ui/spinner";
import { BlockedHint } from "@/components/ui/tooltip";
import { projectEnvironment, type Project } from "../core/verification/projects";
import type { ReviewId, ReviewListing } from "../core/types";
import type { Api } from "./api";
import { displayModel } from "./planning/modelCatalog";
import { useSetupSuggestion } from "./useSetupSuggestion";
import { notMade, useUnsaved } from "./closing";
import { madeNotice, type Notice } from "./notice";

/** `saved` gets null for a project the server saved and could not answer with. `showNotice` has said so by then. */
function Editor({ api, project, back, saved, showNotice }: {
  api: Api; project?: Project; back: () => void; saved: (project: Project | null) => void; showNotice?: (notice: Notice) => void;
}) {
  const [path, setPath] = useState(project?.path ?? "");
  const [access, setAccess] = useState(project?.writerAccess ?? "auto");
  const [setup, setSetup] = useState(project?.environment?.setup ?? "");
  const [command, setCommand] = useState(project?.environment?.command ?? "");
  const [previewUrl, setPreviewUrl] = useState(project?.environment?.previewUrl ?? "");
  // A setup a model suggested counts like a typed one until it is saved: the user asked for it.
  useUnsaved(path !== (project?.path ?? "") || access !== (project?.writerAccess ?? "auto") || setup !== (project?.environment?.setup ?? "")
    || command !== (project?.environment?.command ?? "") || previewUrl !== (project?.environment?.previewUrl ?? ""));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [suggested, setSuggested] = useState<{ model: string; reason: string; before: { setup: string; command: string; previewUrl: string } }>();
  const suggestButton = useRef<HTMLButtonElement>(null);
  const fill = (next: { setup?: string; command: string; previewUrl: string }) => {
    setSetup(next.setup ?? ""); setCommand(next.command); setPreviewUrl(next.previewUrl);
  };
  const suggestion = useSetupSuggestion(api, run => {
    if (!run.ok) return setError(run.error.message);
    const { state, agent } = run.data;
    if (state.kind === "failed") return setError(state.error);
    if (state.kind !== "ready") return;
    setSuggested({ model: agent.model, reason: state.suggestion.reason, before: { setup, command, previewUrl } });
    fill(state.suggestion.environment);
  });
  // An answer about one repository must not fill in the setup of another.
  const choosePath = (next: string) => { suggestion.cancel(); setAccess("auto"); setPath(next); };
  const unavailable = suggestion.model?.ok === false ? suggestion.model.error.message : null;
  const suggest = <Button ref={suggestButton} size="xs" variant="ghost" data-suggest-setup focusableWhenDisabled={!unavailable}
    disabled={busy || !path.trim() || !suggestion.model?.ok || !!suggestion.running}
    onClick={() => { setError(""); void suggestion.suggest(path); }}>Suggest setup</Button>;
  const custom = !!(setup.trim() || command.trim() || previewUrl.trim());
  const browse = async () => {
    setBusy(true);
    try {
      const r = await api.pickFolder();
      if (!r.ok) setError(r.error.message);
      else if (r.data.path) { choosePath(r.data.path); setError(""); }
    } finally { setBusy(false); }
  };
  const submit = async () => {
    const env = projectEnvironment.safeParse({ ...(setup.trim() && { setup }), command, previewUrl: previewUrl.trim() || "/" });
    if (custom && !command.trim()) return setError("Enter the command that starts the application.");
    if (custom && !env.success) return setError(env.error.issues[0]?.message ?? "Check your project settings.");
    setBusy(true);
    try {
      const r = await api.saveProject({
        id: project?.id, path, environment: custom && env.success ? env.data : null,
        ...(access !== (project?.writerAccess ?? "auto") && { writerAccess: access }),
      });
      const refused = notMade(r);
      if (refused) return setError(refused.message);
      if (!r.ok) showNotice?.(madeNotice(r.error));
      saved(r.ok ? r.data : null);
    } finally { setBusy(false); }
  };
  return <>
    <DialogHeader heading={project ? "Project setup" : "Add project"} />
    <DialogBody className="grid gap-4" data-project-editor>
      {project ? <div className="grid gap-1 wrap-anywhere">
        <h3 className="font-semibold">{project.name}</h3>
        <p className="font-mono text-xs text-fg-muted">{project.path}</p>
      </div> : <div className="grid gap-1.5">
        <label htmlFor="project-folder" className="font-medium">Repository</label>
        <div className="flex gap-2">
          <Input id="project-folder" value={path} onChange={e => choosePath(e.target.value)} placeholder="Path to a Git checkout" />
          <Button onClick={() => void browse()} disabled={busy}><FolderOpen aria-hidden />Browse</Button>
        </div>
      </div>}
      {(!project || project.writerAccess !== undefined) && (
        <div className="grid gap-1.5 border-t border-border pt-4">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium">New review writers</span>
            <Select<keyof typeof permissions> items={permissions} value={access} disabled={busy || !path.trim()}
              onValueChange={next => next && setAccess(next)}>
              <SelectTrigger data-project-writer-access={access} aria-label="New review writer permissions" aria-describedby="writer-access-hint">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(["ask", "auto", "write"] as const).map(mode => <SelectItem key={mode} value={mode}>{permissions[mode]}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <p id="writer-access-hint" className="text-sm text-fg-muted">
            {access === "write" ? "Writers can run commands and edit files without asking, including agent handoffs."
              : access === "auto" ? "Allow commands and file access while writing your new local reviews. Handoffs still ask."
              : "Writers ask before running commands and editing files."} Peer reviews always ask.
          </p>
        </div>
      )}
      <div className="grid gap-3 border-t border-border pt-4">
        <div className="flex items-center justify-between gap-2">
          <h3 className="mr-auto font-semibold">Development environment</h3>
          {custom && <Button size="xs" variant="ghost" disabled={busy} onClick={() => {
            setCommand(""); setSetup(""); setPreviewUrl(""); setError("");
          }}>Use detected scripts</Button>}
          {unavailable ? <BlockedHint name="Suggest setup" label={unavailable} side="bottom">{suggest}</BlockedHint> : suggest}
        </div>
        <label className="grid gap-1.5">Setup before each start (optional)
          <Input data-project-setup className="font-mono" placeholder="npm ci" value={setup} maxLength={4096} onChange={e => setSetup(e.target.value)} />
        </label>
        <label className="grid gap-1.5">Start command
          <Input data-project-command className="font-mono" placeholder="npm run dev" value={command} maxLength={4096} onChange={e => setCommand(e.target.value)} />
        </label>
        <label className="grid gap-1.5">Preview path or localhost URL
          <Input data-project-preview className="font-mono" placeholder="/ or http://localhost:5173/dashboard" value={previewUrl} maxLength={2048} onChange={e => setPreviewUrl(e.target.value)} />
          <span className="text-xs text-fg-muted">Use a path if your command reads PORT. A full localhost URL names the port the project usually uses. If that port is busy, the review's copy is followed to the port it gets.</span>
        </label>
        {suggestion.running ? <div className="flex items-center gap-2 text-sm" data-setup-running>
          <Spinner aria-hidden className="size-3.5 shrink-0" />
          <p role="status" className="min-w-0 flex-1 wrap-anywhere">{displayModel(suggestion.running.model)} is reading the repository. It runs nothing.</p>
          <Button size="xs" variant="ghost" data-cancel-suggestion onClick={() => { suggestion.cancel(); suggestButton.current?.focus(); }}>Cancel</Button>
        </div> : suggested && <div className="flex items-baseline gap-2 text-sm" data-setup-suggested>
          <p role="status" className="min-w-0 flex-1 wrap-anywhere">Suggested by {displayModel(suggested.model)}: “{suggested.reason}” Check the commands before you save.</p>
          <Button size="xs" variant="ghost" data-undo-suggestion onClick={() => { fill(suggested.before); setSuggested(undefined); suggestButton.current?.focus(); }}>Undo</Button>
        </div>}
        <p className="text-sm text-fg-muted">{custom
          ? "Saved locally for this repository. Run from the reviewed checkout in Verify → Application. Keep secrets out of commands."
          : "Leave these fields blank to use preview scripts from t3.json or start scripts from package.json."}</p>
      </div>
      {error && <p role="alert" className="text-danger wrap-anywhere">{error}</p>}
    </DialogBody>
    <DialogFooter>
      <Button variant="ghost" disabled={busy} onClick={back}>Cancel</Button>
      <Button data-project-save disabled={!path.trim() || busy} onClick={() => void submit()}>{project ? "Save" : "Add project"}</Button>
    </DialogFooter>
  </>;
}

export function ProjectSetup({ api, project, onSaved, showNotice }: { api: Api; project: Project; onSaved: () => void; showNotice?: (notice: Notice) => void }) {
  const [open, setOpen] = useState(false);
  return <>
    <Button size="xs" variant="ghost" data-project-settings onClick={() => setOpen(true)}><Settings2 aria-hidden />Project setup</Button>
    {open && <Dialog open onOpenChange={setOpen}>
      <DialogContent size="form">
        <Editor api={api} project={project} back={() => setOpen(false)} saved={() => { setOpen(false); onSaved(); }} showNotice={showNotice} />
      </DialogContent>
    </Dialog>}
  </>;
}

/** A project remembers how to start. The chosen review supplies the exact checkout. */
export function Projects({ api, reviews, close, create, launch, showNotice }: {
  api: Api; reviews: readonly ReviewListing[]; close: () => void; create: (path: string) => void; launch: (id: ReviewId) => void;
  showNotice?: (notice: Notice) => void;
}) {
  const [projects, setProjects] = useState<Project[]>();
  const [error, setError] = useState("");
  const [selected, select] = useState<Project>();
  const [editing, edit] = useState(false);
  const [turn, reload] = useState(0);
  useEffect(() => {
    let active = true;
    void api.projects().then(r => {
      if (!active) return;
      if (r.ok) setProjects(r.data);
      else setError(r.error.message);
    });
    return () => { active = false; };
  }, [api, turn]);
  const active = reviews.filter(r => r.projectId === selected?.id && !r.settledAt);
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent size="form" data-projects>
      {editing ? <Editor api={api} project={selected} back={() => edit(false)} showNotice={showNotice} saved={project => {
        edit(false);
        // Saved with no project in the answer: the list is read again, and shows it.
        if (project === null) {
          select(undefined);
          return reload(n => n + 1);
        }
        select(project);
        setProjects(rows => [project, ...(rows ?? []).filter(p => p.id !== project.id)]);
      }} /> : selected ? <>
        <DialogHeader heading={selected.name}>
          <Button variant="ghost" onClick={() => select(undefined)}><ArrowLeft aria-hidden />Projects</Button>
        </DialogHeader>
        <DialogBody className="grid gap-4">
          <p className="font-mono text-xs text-fg-muted wrap-anywhere">{selected.path}</p>
          <div className="grid gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-semibold">Project setup</h3>
              <Button size="xs" variant="ghost" data-edit-project onClick={() => edit(true)}><Settings2 aria-hidden />Edit</Button>
            </div>
            <p className="text-sm">New review writers · {permissions[selected.writerAccess ?? "ask"]}</p>
            {selected.environment ? <div className="grid gap-1 rounded-md bg-canvas p-3 font-mono text-sm wrap-anywhere">
              {selected.environment.setup && <span>{selected.environment.setup}</span>}
              <span>{selected.environment.command}</span>
              <span className="text-fg-muted">{selected.environment.previewUrl}</span>
            </div> : <p className="text-sm text-fg-muted">Uses scripts from t3.json and package.json in the reviewed checkout.</p>}
          </div>
          <section className="grid gap-2 border-t border-border pt-3">
            <h3 className="font-semibold">Run in a review</h3>
            {active.map(r => <Button key={r.id} size="choice" variant="ghost" data-project-review={r.id} onClick={() => launch(r.id)}>
              <Play aria-hidden /><span className="min-w-0 flex-1 wrap-anywhere">{r.title}<span className="block text-xs text-fg-muted">{r.tip}</span></span><ArrowRight aria-hidden />
            </Button>)}
            {!active.length && <p className="text-sm text-fg-muted">Create a review to choose the branch to run.</p>}
          </section>
        </DialogBody>
        <DialogFooter><Button onClick={() => create(selected.path)} data-project-new-review><Plus aria-hidden />New review</Button></DialogFooter>
      </> : <>
        <DialogHeader heading="Projects" />
        <DialogBody className="grid gap-1">
          {error ? <p role="alert" className="text-danger">{error}</p> : !projects ? <Spinner /> : !projects.length ?
            <p className="text-fg-muted">Add a repository to save its development setup across reviews.</p> :
            projects.map(p => <Button variant="ghost" size="choice" key={p.id} data-project-entry={p.id} onClick={() => select(p)}>
              <FolderGit2 aria-hidden />
              <span className="grid min-w-0 flex-1">
                <Truncate>{p.name}</Truncate>
                <Truncate className="text-xs text-fg-muted">{p.path}</Truncate>
              </span>
              <ChevronRight aria-hidden />
            </Button>)}
        </DialogBody>
        <DialogFooter><Button disabled={!projects} onClick={() => edit(true)} data-project-add><Plus aria-hidden />Add project</Button></DialogFooter>
      </>}
    </DialogContent>
  </Dialog>;
}
