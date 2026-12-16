import { ChevronRight, ExternalLink, RotateCcw, X } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Spinner } from "@/components/ui/spinner";
import { Hint } from "@/components/ui/tooltip";
import { isOpen } from "../core/machines";
import type { BranchWork, UserAction, ThreadN, ThreadView } from "../core/types";
import { Lines, PathText } from "./page";

/** Sends one of the user's actions and resolves to whether the server took it. */
export type Act = (action: UserAction) => Promise<boolean>;

/** The file diff a thread's branch asks the viewer for. */
export type OpenBranchDiff = (path: string, thread: ThreadN) => void;

/** What git knows of a worktree thread's branch, in the words that follow the branch's name. */
function workText(work: BranchWork, tip: string): string {
  if (work.state === "empty") return "no commits yet";
  if (work.state === "merged") return "merged";
  if (work.state === "missing") return "branch gone";
  return `${work.ahead} commit${work.ahead === 1 ? "" : "s"} ahead of ${tip}`;
}

/** What a thread holds: a start that is on its way or failed, the branch it owns and what git knows of it, or the tip it works on. */
function Holds({ thread: t, tip }: { thread: ThreadView; tip: string }) {
  if (t.phase.kind === "starting") {
    return (
      <span className="text-fg-muted">
        {t.hasActivity === undefined ? "is starting in T3" : "is starting"}
        <Spinner aria-hidden className="ml-1.5 inline size-3.5 align-text-bottom" />
      </span>
    );
  }
  if (t.phase.kind === "start_failed") return <span className="text-danger">couldn't start: {t.phase.error}</span>;
  if (t.thread === null) return <>didn't start</>;
  if (t.mode === "tip") {
    return (
      <>
        works on <span className="font-mono text-xs">{tip}</span>
      </>
    );
  }
  return (
    <>
      owns changes on branch <span className="font-mono text-xs">{t.branch}</span>
      {t.work !== null && <span data-thread-git> · {workText(t.work, tip)}</span>}
    </>
  );
}

/** The threads that are no longer open, closed or merged, folded away under their count. `children` are their lines. */
export function ClosedThreads({ count, children }: { count: number; children: ReactNode }) {
  return (
    <Collapsible>
      <CollapsibleTrigger className="group/fold flex h-7 items-center gap-1 rounded-md px-1 text-sm text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-ring" data-closed-threads>
        <ChevronRight aria-hidden className="size-4 transition-transform group-data-[panel-open]/fold:rotate-90" />
        {count} closed thread{count === 1 ? "" : "s"}
      </CollapsibleTrigger>
      <CollapsibleContent className="pt-2">
        <ul className="grid min-w-0">{children}</ul>
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * One thread on one line: what it holds, then the ways on from here. What the agent says and does is in T3, which Open
 * in T3 goes to. A branch that is ahead of the tip lists its files under the line, each a way into its diff. `lead`
 * names the item or the purpose, where a list holds threads of several. On a settled review Open in T3 is the only way
 * on.
 */
export function ThreadLine({
  thread: t,
  tip,
  act,
  onDiff,
  viewing,
  lead,
  activity,
  titled = true,
  settled = false,
}: {
  thread: ThreadView;
  tip: string;
  act: Act;
  onDiff: OpenBranchDiff;
  /** The path of this thread's branch the viewer shows, if any. */
  viewing: string | null;
  lead?: ReactNode;
  activity?: ReactNode;
  /** False where `lead` is the thread's title already, so the line starts at what the thread holds. */
  titled?: boolean;
  /** True on a settled review, where no thread retries, closes or reopens. */
  settled?: boolean;
}) {
  const files = t.work?.state === "ahead" ? t.work.files : [];
  return (
    <li className="grid min-w-0 gap-1 border-b border-border py-2 first:pt-0 last:border-b-0 last:pb-0" data-thread={t.n} data-phase={t.phase.kind} data-thread-work={t.work?.state}>
      {lead}
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <p className="min-w-0 flex-1 text-sm wrap-anywhere" data-thread-line>
          {titled && <>Thread "{t.title}" </>}
          <Holds thread={t} tip={tip} />
        </p>
        <span className="flex shrink-0 items-center gap-1">
          {activity}
          {t.link !== null && (
            <Button variant="ghost" size="xs" nativeButton={false} render={<a href={t.link} target="_blank" rel="noreferrer" />} aria-label={`Open in T3, thread "${t.title}"`} data-open-thread>
              <ExternalLink aria-hidden />
              Open in T3
            </Button>
          )}
          {!settled && t.phase.kind === "start_failed" && (
            <Button size="xs" onClick={() => void act({ kind: "retry_start", thread: t.n })} aria-label={`Retry thread "${t.title}"`} data-thread-retry>
              <RotateCcw aria-hidden />
              Retry
            </Button>
          )}
          {!settled && isOpen(t.phase.kind) && (
            <Hint label={t.hasActivity ? "Closes it here. The session keeps running." : "Closes it here. The thread in T3 and its branch are left as they are."} side="top" align="end">
              <Button variant="ghost" size="xs" onClick={() => void act({ kind: "close_thread", thread: t.n })} aria-label={`Close thread "${t.title}"`} data-thread-close>
                <X aria-hidden />
                Close
              </Button>
            </Hint>
          )}
          {/* A merged thread has neither: it is open again by itself once its branch is ahead of the tip. */}
          {!settled && t.phase.kind === "closed" && (
            <Button variant="ghost" size="xs" onClick={() => void act({ kind: "reopen_thread", thread: t.n })} aria-label={`Reopen thread "${t.title}"`} data-thread-reopen>
              <RotateCcw aria-hidden />
              Reopen
            </Button>
          )}
        </span>
      </div>
      {files.length > 0 && (
        <Collapsible>
          <CollapsibleTrigger className="group/fold flex h-6 items-center gap-1 rounded-md pr-1 text-xs text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-ring" data-thread-files>
            <ChevronRight aria-hidden className="size-3.5 transition-transform group-data-[panel-open]/fold:rotate-90" />
            {files.length} file{files.length === 1 ? "" : "s"}
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ul className="grid min-w-0 pl-4" aria-label="Files the branch changes">
              {files.map((f) => (
                <li key={f.path} className="flex min-w-0 items-center gap-3 py-1" data-branch-file={f.path}>
                  <PathText path={f.path} className="flex-1" />
                  <Lines change={f} />
                  <Button size="xs" aria-pressed={viewing === f.path} onClick={() => onDiff(f.path, t.n)} data-branch-diff={f.path}>
                    Full diff
                  </Button>
                </li>
              ))}
            </ul>
          </CollapsibleContent>
        </Collapsible>
      )}
    </li>
  );
}
