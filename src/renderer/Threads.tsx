import { ExternalLink, GitBranch, GitMerge, RotateCcw, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { SubmitKey } from "@/components/ui/kbd";
import { Textarea } from "@/components/ui/textarea";
import { Hint } from "@/components/ui/tooltip";
import { Truncate } from "@/components/ui/truncate";
import { canSend, MODE_LABEL, PHASE_LABEL } from "../core/machines";
import type { BranchWork, ItemId, RobAction, ThreadMessageView, ThreadN, ThreadView } from "../core/types";
import { sendOnChord } from "./Composer";
import { Markdown } from "./Markdown";
import { Lines } from "./page";
import { PHASE, PhaseMark, TONE_TEXT } from "./status";
import { age } from "./time";

/** Sends one of Rob's actions and resolves to whether the server took it. */
export type Act = (action: RobAction) => Promise<boolean>;

/** The file diff a thread's branch asks the viewer for. */
export type OpenBranchDiff = (path: string, thread: ThreadN) => void;

const NOTES_SHOWN = 3;
/** A reply longer than this folds, so one long message doesn't push the review's own words off the page. */
const LONG_REPLY = 700;

/** The way to the thread in T3. It stands out when the thread waits there for Rob's answer. */
function openLink(link: string, wanted = false) {
  return (
    <Button variant={wanted ? "outline" : "ghost"} size="xs" nativeButton={false} render={<a href={link} target="_blank" rel="noreferrer" />} data-open-thread>
      <ExternalLink aria-hidden />
      Open in T3
    </Button>
  );
}

/** What a worktree thread's branch holds against the tip, and the files it changes, each a way into its diff. */
function Work({ work, tip, thread, viewing, onDiff }: { work: BranchWork; tip: string; thread: ThreadN; viewing: string | null; onDiff: OpenBranchDiff }) {
  const says =
    work.state === "empty"
      ? "No commits yet"
      : work.state === "merged"
        ? `Merged into ${tip}`
        : work.state === "missing"
          ? "The branch is gone"
          : `${work.ahead} commit${work.ahead === 1 ? "" : "s"} ahead of ${tip}`;
  const Icon = work.state === "merged" ? GitMerge : GitBranch;
  return (
    <div className="grid min-w-0 gap-1.5" data-thread-work={work.state}>
      <p className="flex min-w-0 items-center gap-1.5 text-xs text-fg-muted">
        <Icon aria-hidden className={cn("size-3.5 shrink-0", work.state === "merged" && "text-success")} />
        <span className="min-w-0 font-mono wrap-anywhere">{work.branch}</span>
        <span aria-hidden>·</span>
        <span className={cn("shrink-0", work.state === "ahead" && "font-medium text-fg")}>{says}</span>
      </p>
      {work.files.length > 0 && (
        <ul className="flex min-w-0 flex-wrap gap-1.5" aria-label="Files the branch changes">
          {work.files.map((f) => (
            <li key={f.path} className="flex min-w-0">
              <Button size="xs" className="max-w-full min-w-0" aria-pressed={viewing === f.path} onClick={() => onDiff(f.path, thread)} data-branch-file={f.path}>
                <Truncate className="font-mono">{f.path.split("/").pop() ?? f.path}</Truncate>
                <Lines change={f} />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Message({ message }: { message: ThreadMessageView }) {
  const mine = message.role === "user";
  return (
    <div className={cn("grid min-w-0 gap-1", mine && "border-l-2 border-border-strong pl-3")} data-message={message.role}>
      <span className="text-xs font-medium text-fg-muted">{mine ? "You" : "Agent"}</span>
      {mine ? <p className="min-w-0 text-sm/relaxed whitespace-pre-wrap wrap-anywhere">{message.text}</p> : <Markdown source={message.text} />}
      {message.truncated && <span className="text-xs text-fg-muted">The rest is in T3.</span>}
    </div>
  );
}

/** A long reply behind a fold, opened where it stands. */
function Reply({ message }: { message: ThreadMessageView }) {
  const long = message.text.length > LONG_REPLY;
  const [open, setOpen] = useState(false);
  return (
    <div className="grid min-w-0 gap-1.5" data-thread-reply>
      <div className={cn("min-w-0", long && !open && "line-clamp-6")}>
        <Markdown source={long && !open ? `${message.text.slice(0, LONG_REPLY)}…` : message.text} />
      </div>
      {message.truncated && <span className="text-xs text-fg-muted">The rest is in T3.</span>}
      {long && (
        <Button variant="ghost" size="xs" className="justify-self-start" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {open ? "Show less" : "Show the whole reply"}
        </Button>
      )}
    </div>
  );
}

/**
 * One thread, live: its phase, what Rob asked, the agent's progress lines and latest reply, what its branch holds, and
 * the ways on from here. `lead` names the item it belongs to, where a list holds threads of several.
 */
export function ThreadCard({
  thread: t,
  tip,
  now,
  act,
  onDiff,
  viewing,
  lead,
}: {
  thread: ThreadView;
  tip: string;
  now: number;
  act: Act;
  onDiff: OpenBranchDiff;
  /** The path of this thread's branch the viewer shows, if any. */
  viewing: string | null;
  lead?: ReactNode;
}) {
  const kind = t.phase.kind;
  const phase = PHASE[kind];
  const [followUp, setFollowUp] = useState("");
  const [sending, setSending] = useState(false);
  const [allNotes, setAllNotes] = useState(false);
  const [talk, setTalk] = useState(false);
  const reply = [...t.messages].reverse().find((m) => m.role === "assistant");
  const notes = allNotes ? t.notes : t.notes.slice(-NOTES_SHOWN);
  const send = async () => {
    const text = followUp.trim();
    if (text === "" || sending) return;
    setSending(true);
    if (await act({ kind: "send", thread: t.n, message: text })) setFollowUp("");
    setSending(false);
  };
  return (
    <article className="grid min-w-0 gap-3 rounded-md p-3 ring-1 ring-border" aria-label={`Thread ${t.n}: ${PHASE_LABEL[kind]}`} data-thread={t.n} data-phase={kind}>
      <header className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <span className={cn("flex min-w-0 items-center gap-1.5 text-sm font-medium", TONE_TEXT[phase.tone])} data-thread-phase>
          <PhaseMark phase={kind} />
          {PHASE_LABEL[kind]}
        </span>
        <span className="text-xs text-fg-muted tabular-nums">
          Thread {t.n} · {MODE_LABEL[t.mode]} · {age(t.activeAt, now)}
          {t.revisions > 0 ? (t.scope.kind === "item" ? " · rewrote the item" : ` · wrote ${t.revisions} item${t.revisions === 1 ? "" : "s"}`) : ""}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {t.link !== null && openLink(t.link, kind === "asking")}
          {kind === "start_failed" && (
            <Button size="xs" onClick={() => void act({ kind: "retry_start", thread: t.n })} data-thread-retry>
              <RotateCcw aria-hidden />
              Try again
            </Button>
          )}
          {t.open ? (
            <Hint label="Takes the item out of this thread. T3 and the branch are left as they are." side="top" align="end">
              <Button variant="ghost" size="xs" onClick={() => void act({ kind: "close_thread", thread: t.n })} data-thread-close>
                <X aria-hidden />
                Close
              </Button>
            </Hint>
          ) : (
            <Button variant="ghost" size="xs" onClick={() => void act({ kind: "reopen_thread", thread: t.n })} data-thread-reopen>
              <RotateCcw aria-hidden />
              Reopen
            </Button>
          )}
        </span>
      </header>
      {lead}
      {t.phase.kind === "start_failed" && <p className="text-sm text-danger">{t.phase.error}</p>}
      {kind === "lost" && <p className="text-sm text-fg-muted">T3 no longer has this thread. Close it, and start another if the work still matters.</p>}
      {kind === "asking" && <p className="text-sm text-fg-muted">The agent is waiting for your answer in T3 before it goes on.</p>}
      {kind === "failed" && <p className="text-sm text-fg-muted">Open it in T3 to see why, or send a follow-up to try again.</p>}
      {t.checkError !== null && <p className="text-xs text-warning">T3 didn't answer the last check ({t.checkError}). This is what it last said.</p>}
      {t.message !== null && t.message !== "" && !talk && (
        <p className="line-clamp-3 min-w-0 border-l-2 border-border-strong pl-3 text-sm/relaxed text-fg-muted wrap-anywhere" data-thread-ask>
          {t.message}
        </p>
      )}
      {t.notes.length > 0 && (
        <ol className="grid min-w-0 gap-1" aria-label="What the agent has done" data-thread-notes>
          {t.notes.length > NOTES_SHOWN && (
            <li>
              <Button variant="ghost" size="xs" aria-expanded={allNotes} onClick={() => setAllNotes((o) => !o)}>
                {allNotes ? "Show the latest only" : `Show ${t.notes.length - NOTES_SHOWN} earlier`}
              </Button>
            </li>
          )}
          {notes.map((note, i) => (
            <li key={note.seq} className="flex min-w-0 items-baseline gap-2 text-sm" data-note={note.seq}>
              <span className={cn("w-8 shrink-0 text-right text-xs text-fg-muted tabular-nums")}>{age(note.at, now)}</span>
              <span className={cn("min-w-0 wrap-anywhere", i === notes.length - 1 && kind === "working" ? "text-fg" : "text-fg-muted")}>{note.text}</span>
            </li>
          ))}
        </ol>
      )}
      {talk ? (
        <div className="grid min-w-0 gap-3" data-thread-talk>
          {t.messages.map((m, i) => (
            <Message key={i} message={m} />
          ))}
        </div>
      ) : (
        reply !== undefined && <Reply message={reply} />
      )}
      {t.messages.length > (reply === undefined ? 0 : 1) + (t.message === null ? 0 : 1) || talk ? (
        <Button variant="ghost" size="xs" className="justify-self-start" aria-expanded={talk} onClick={() => setTalk((o) => !o)}>
          {talk ? "Show the latest reply only" : `Show the last ${t.messages.length} messages`}
        </Button>
      ) : null}
      {t.work !== null ? (
        <Work work={t.work} tip={tip} thread={t.n} viewing={viewing} onDiff={onDiff} />
      ) : (
        t.mode === "tip" &&
        t.thread !== null && (
          <p className="flex min-w-0 items-center gap-1.5 text-xs text-fg-muted">
            <GitBranch aria-hidden className="size-3.5 shrink-0" />
            Works on <span className="font-mono">{tip}</span> itself, so its commits show in the review at once.
          </p>
        )
      )}
      {t.open && canSend(kind) && (
        <div className="flex min-w-0 items-end gap-2" data-follow-up>
          <Textarea
            value={followUp}
            onChange={(e) => setFollowUp(e.target.value)}
            onKeyDown={(e) => sendOnChord(e, () => void send())}
            placeholder={kind === "working" || kind === "queued" ? "Follow up: it goes in as the thread's next turn" : "Follow up"}
            aria-label={`Follow up on thread ${t.n}`}
            rows={1}
            className="max-h-shot min-h-7 flex-1 resize-none overflow-y-auto py-1"
          />
          <SubmitKey disabled={followUp.trim() === "" || sending}>
            <Button disabled={followUp.trim() === "" || sending} onClick={() => void send()} data-follow-up-send>
              Send
            </Button>
          </SubmitKey>
        </div>
      )}
    </article>
  );
}

/** One thread on one line, for a list across the review: its phase, the item it belongs to, and how long ago it moved. */
export function ThreadRow({ thread: t, now, title, onOpen }: { thread: ThreadView; now: number; title: string; onOpen: (() => void) | null }) {
  const kind = t.phase.kind;
  return (
    <li className="flex min-w-0 items-center gap-3 border-b border-border py-2 last:border-b-0" data-thread-row={t.n} data-phase={kind}>
      <span className={cn("flex w-menu shrink-0 items-center gap-1.5 text-sm font-medium", TONE_TEXT[PHASE[kind].tone])}>
        <PhaseMark phase={kind} />
        <Truncate>{PHASE[kind].short}</Truncate>
      </span>
      {onOpen === null ? (
        <span className="flex min-w-0 flex-1 text-sm">
          <Truncate>{title}</Truncate>
        </span>
      ) : (
        <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 rounded-sm text-left text-sm outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
          <Truncate>{title}</Truncate>
        </button>
      )}
      <span className="shrink-0 text-xs text-fg-muted tabular-nums">{age(t.activeAt, now)}</span>
      {t.link !== null && openLink(t.link)}
    </li>
  );
}

/** The item a thread belongs to, or null for a thread about the review as a whole. */
export const threadItem = (t: ThreadView): ItemId | null => (t.scope.kind === "item" ? t.scope.item : null);
