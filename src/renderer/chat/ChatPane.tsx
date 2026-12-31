import { ArrowUp, Bot, Check, FileText, LockKeyhole, MessagesSquare, Pencil, Quote, Square, Undo2, X } from "lucide-react";
import { Fragment, useContext, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { OverlayPanel } from "@/components/ui/popover";
import { Truncate } from "@/components/ui/truncate";
import { Button } from "@/components/ui/button";
import { ResizeHandle } from "@/components/ui/resize-handle";
import { Hint } from "@/components/ui/tooltip";
import { Spinner } from "@/components/ui/spinner";
import { chatWords, wantsSuggestion, type ChatAction, type ChatCitation, type ChatModel, type ChatPart } from "../../core/learning/chat";
import { EFFORT, MODEL } from "../../core/bridge/models";
import { preferredModel } from "../../core/prefs";
import { ModelPicker, ModelPreferences } from "../planning/ModelPicker";
import { useProviders } from "../planning/providerCache";
import { displayModel } from "../planning/modelCatalog";
import { Attachments, useChatFiles } from "./Attachments";
import { useDictation } from "./useDictation";
import type { ChainN, ItemId, ReviewView } from "../../core/types";
import type { Api } from "../api";
import type { Act } from "../api";
import { madeNotice, type Notice } from "../notice";
import { notMade } from "../closing";
import { useRefusal } from "../workspace/outcomes";
import type { ReviewMemory } from "../navigation/storage";
import type { PaneLimits } from "../hooks/use-pane-width";
import { PaneGrip } from "../panes/PaneGrip";
import { AnswerMarkdown } from "../feedback/AnswerReferences";
import { plainProse } from "../../core/voice";
import { providerName } from "../progress/labels";
import { Citation, type Editing } from "./Citation";
import type { ChatHandle } from "./context";
import { adrift, find, focused, front, isHTMLElement, listen, paintWords, viewOf, windowOfNode, working as workingIn } from "../panes/windows";
import { adjacentQuote, cursor, lengthOf, place, readDraft, spliceQuote, validDraft } from "./editor";

function revealQuote(cite: ChatCitation) {
  const root = find(cite.source === "chat" ? `[data-chat-answer="${Number(cite.turn)}"]` : "[data-chapter-active=true] [data-item-page], [data-review-page=overview], [data-review-page=item]:not(:has([data-chapter-active])) [data-item-page]");
  if (!root) return false;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  let text = "", node;
  while ((node = walker.nextNode())) {
    if (!node.parentElement?.getClientRects().length) continue;
    nodes.push(node as Text);
    text += node.textContent;
  }
  const displayed = cite.quote.replace(/`([^`\n]+)`/g, "$1");
  let start = text.indexOf(displayed);
  if (start < 0) return false;
  let end = start + displayed.length;
  const range = document.createRange();
  for (const node of nodes) {
    if (start >= 0 && start < node.length) range.setStart(node, start);
    if (end <= node.length) { range.setEnd(node, end); break; }
    start -= node.length;
    end -= node.length;
  }
  range.startContainer.parentElement?.scrollIntoView({ block: "center" });
  setTimeout(paintWords("chat-source", [range]), 2500);
  return true;
}

type PendingDraft = { expected?:string; revision?:number; turn: number; text: string; target: ItemId | null; fromCommand: boolean };

type Props = {
  handle: RefObject<ChatHandle | null>;
  api: Api;
  review: ReviewView;
  item: ItemId | null;
  memory: ReviewMemory;
  width: number;
  open: boolean;
  limits?: PaneLimits;
  resize: (next: number) => void;
  show: () => void;
  hide?: () => void;
  refresh: () => void;
  read: () => void;
  file: (path: string, line?: number, revision?: string) => void;
  comment: (item: ItemId, n: ChainN) => void;
  activity: () => void;
  act: Act;
  showNotice: (notice: Notice) => void;
};

export function ChatPane({ handle, api, review, item, memory, width, limits, resize, open, show, hide, refresh, read, file, comment, activity, act, showNotice }: Props) {
  const turns = review.chats?.find(chat => chat.item === item)?.turns ?? [];
  const last = turns.at(-1);
  const title = review.items.find(entry => entry.id === item)?.title;
  const closed = review.review.settledAt !== null;
  const owner = review.ownership !== "peer";
  const id = review.review.id;
  const field = "chat/" + JSON.stringify(item);
  const saved = memory.fields[field];
  const [seed, setSeed] = useState(() => ({ parts: validDraft(saved) ? saved : [], version: 0 }));
  const caret = useRef(lengthOf(seed.parts));
  const editor = useRef<HTMLDivElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState<Editing>();
  const [offer, setOffer] = useState<Editing>();
  const [failure, setFailure] = useState("");
  // Another item can be opened, or the review left, while a message is on its way.
  const refusal = useRefusal(id, showNotice);
  const refuse = (why: string) => refusal("Couldn't send your message", why, () => setFailure(why));
  const draftField = "chatComment/" + JSON.stringify(item);
  const [pendingDraft, updateDraft] = useState(() => memory.fields[draftField] as PendingDraft | undefined);
  const draft = pendingDraft && last && pendingDraft.turn === last.n && !last.comment && owner ? pendingDraft : undefined;
  const setDraft = (next?: PendingDraft) => {
    updateDraft(next);
    memory.patch({ [draftField]: next ?? null });
  };
  const [empty, setEmpty] = useState(!chatWords(seed.parts));
  const [posting, setPosting] = useState(false);
  const submitting = useRef(false);
  const scrollField = "chatScroll/" + JSON.stringify(item);
  const atEnd = useRef(typeof memory.fields[scrollField] !== "number");
  const opened = useRef(false);
  const working = last && ["waiting", "working", "blocked"].includes(last.state.kind);
  const busy = !!working || posting;
  const status = last?.state.kind;
  const tip = review.git.kind === "ok" ? review.git.tipSha : undefined;
  const modelKey = "chatModel/" + JSON.stringify(item);
  const { catalog } = useProviders(api.models);
  const [chosen, setModel] = useState<ChatModel | undefined>(() => {
    const choice = memory.fields[modelKey] as ChatModel | undefined;
    if (choice && (choice.provider === "codex" || choice.provider === "claudeAgent")
      && typeof choice.model === "string" && MODEL.test(choice.model) && typeof choice.effort === "string" && EFFORT.test(choice.effort)
    ) return { provider: choice.provider, model: choice.model, effort: choice.effort };
  });
  const settings = useContext(ModelPreferences)?.settings;
  const preferred = settings?.defaultProvider;
  const provider = preferred && preferred !== "auto" ? preferred : review.agent?.provider ?? "codex";
  const model = chosen ?? last?.model ?? preferredModel(settings, provider, catalog?.providers.find(p => p.provider === provider));
  const agent = providerName(model.provider);
  const composing = open && !closed && !draft && !posting;
  const uploads = useChatFiles(api, memory, item, composing, setFailure);
  const voice = useDictation(composing && !editing, words => {
    if (!editor.current) return;
    place(editor.current, caret.current);
    const { document } = viewOf(editor.current);
    const before = document.getSelection()?.focusNode;
    const pos = document.getSelection()?.focusOffset ?? 0;
    const text = before?.nodeType === Node.TEXT_NODE ? before.textContent ?? "" : "";
    document.execCommand("insertText", false, (/\S$/.test(text.slice(0, pos)) ? " " : "") + words + (/^\w/.test(text.slice(pos)) ? " " : ""));
  });
  // Saving or removing a citation replaces the editable DOM. Place the
  // caret as soon as React commits it so the next keystroke has a target.
  const [focusRequest, requestFocus] = useState(0);
  const focus = () => requestFocus(value => value + 1);
  useLayoutEffect(() => {
    if (!focusRequest || !editor.current) return;
    place(editor.current, caret.current);
    // The next words typed are meant for the box, so its window takes the keyboard too.
    const at = windowOfNode(editor.current);
    if (at !== workingIn()) front(at);
  }, [focusRequest]);
  const sync = (parts: ChatPart[]) => {
    setEmpty(!chatWords(parts));
    memory.patch({ [field]: parts });
    setFailure("");
  };
  function replace(parts: ChatPart[], offset: number) {
    caret.current = offset;
    sync(parts);
    setSeed(old => ({ parts, version: old.version + 1 }));
  }
  useImperativeHandle(handle, () => ({
    focus,
    attach(files) {
      const list = new DataTransfer();
      for (const file of files) list.items.add(file);
      void uploads.add(list.files);
    },
    cite(citation, anchor, selection) {
      if (closed) return;
      if (draft) { show(); setFailure("Finish or cancel the pending comment before adding another citation."); return; }
      setOffer(undefined);
      setEditing({ citation: { ...citation, tip: citation.tip ?? tip }, anchor, selection });
      viewOf(isHTMLElement(anchor) ? anchor : anchor.startContainer).getSelection()?.removeAllRanges();
    },
  }));
  useLayoutEffect(() => {
    const pane = log.current;
    if (!open || !pane) { opened.current = false; return; }
    if (atEnd.current) {
      const reply = pane.querySelector<HTMLElement>("[data-chat-answer='" + last?.n + "']");
      const start = reply && reply.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop;
      pane.scrollTop = start && !busy ? Math.max(0, start - 48) : pane.scrollHeight;
    } else if (!opened.current) pane.scrollTop = Number(memory.fields[scrollField]) || 0;
    opened.current = true;
  }, [open, last?.key, last?.comment, status, draft?.turn, width, failure, busy, memory, scrollField]);
  useEffect(() => {
    const savePosition = () => {
      const el = editor.current;
      if (el) caret.current = cursor(el) ?? caret.current;
    };
    return listen("document", "selectionchange", savePosition);
  }, []);
  // Comments are outside the article selection toolbar. Keep their quotes
  // in the item's private chat, even in a chapter with multiple articles.
  useEffect(() => {
    if (closed || editing || draft) return;
    // Each window keeps a selection of its own, so a click in one leaves words offered in another alone.
    const dismiss = (event: Event) => {
      const view = viewOf(event.target as Node);
      setOffer(old => old && viewOf((old.anchor as Range).startContainer) !== view ? old : undefined);
    };
    function select(event: Event) {
      const sel = viewOf(event.target as Node).getSelection();
      if (!sel || sel.isCollapsed || !sel.rangeCount) return dismiss(event);
      const anchor = sel.getRangeAt(0).cloneRange();
      const element = anchor.startContainer.nodeType === 1 ? anchor.startContainer as Element : anchor.startContainer.parentElement;
      const source = element?.closest<HTMLElement>("[data-chat-answer], [data-review-page=overview] [data-page-scroll], [data-chat-source]");
      const quote = sel.toString();
      if (!source || !source.contains(anchor.endContainer) || source.closest('[data-chapter-active="false"]') || !quote.trim() || quote.length > 8000) { setOffer(undefined); return; }
      const turn = Number(source.dataset.chatAnswer);
      const path = source.dataset.chatSource || undefined;
      setOffer({ anchor, selection: [anchor], citation: {
        source: turn ? "chat" : path ? "diff" : "review", quote, note: "", turn: turn || undefined, file: path, tip,
        line: Number(element?.closest<HTMLElement>("[data-diff-line]")?.dataset.new) || undefined,
      } });
    }
    const stops = [listen("document", "selectionchange", select), listen("document", "scroll", dismiss, true)];
    return () => stops.forEach(stop => stop());
  }, [closed, editing, draft, tip]);

  async function run(action: ChatAction) {
    if (submitting.current) return;
    submitting.current = true;
    const writing = !!focused()?.closest("[data-item-chat]");
    setPosting(true);
    setFailure("");
    atEnd.current = true;
    try {
      const result = await api.chat(id, action);
      const refused = notMade(result);
      if (refused) return refuse(refused.message);
      // Taken all the same, so the box is cleared as after any message. The refresh below reads the review again.
      if (!result.ok) showNotice(madeNotice(result.error, id));
      if (action.kind === "send" || action.kind === "comment") {
        if (action.kind === "send") uploads.clear();
        if (action.kind === "send" || !draft || draft.fromCommand) replace([], 0);
        setDraft(undefined);
        // The box takes no keys while the message is on its way, so the browser has dropped the focus from it by now.
        const box = editor.current;
        if (open && writing && box && windowOfNode(box) === workingIn() && (adrift(box) || focused()?.closest("[data-item-chat]"))) focus();
      }
      refresh();
    } catch {
      refuse("Couldn’t confirm the message. Check the conversation before trying again.");
    } finally { submitting.current = false; setPosting(false); }
  }
  const request = (target: ItemId, text: string) => {
    if (!last || !text.trim() || !owner) return;
    if(!draft?.expected || !draft.revision || draft.expected!==last.promotion) {
      setFailure("Review the latest suggestion and item before adding a request.");
      return;
    }
    void run({ kind: "comment", item, target, turn: last.n, text: text.trim(), expected:draft.expected,revision:draft.revision });
  };
  const send = (parts: ChatPart[]) => {
    if (closed || busy || uploads.loading || voice.active || (!chatWords(parts) && !uploads.files.length)) return;
    if (chatWords(parts).length > 32000) { setFailure("Shorten this message to 32,000 characters including excerpts."); return; }
    if (!uploads.files.length && parts.every(p => "text" in p) && wantsSuggestion(chatWords(parts))) {
      if (!owner) { setFailure("Only the author can request a change. You can still ask a question."); return; }
      if (last?.comment) { setFailure("This suggestion already has a comment. Open it below the answer."); return; }
      if (last?.suggestion) {
        setDraft({ turn: last.n, text: last.suggestion, target:item, fromCommand:true,
          expected:last.promotion,revision:review.items.find(i=>i.id===item)?.sourceRevision });
        return;
      }
    }
    void run({ item, kind: "send", key: crypto.randomUUID(), parts, model, files: uploads.files.map(file => file.id) });
  };
  const jump = (cite: ChatCitation) => {
    if (cite.file) { file(cite.file, cite.line, cite.tip); return; }
    if (cite.source === "review") read();
    requestAnimationFrame(() => {
      if (!revealQuote(cite)) setFailure("The exact passage isn’t visible. The original quote is still in Chat.");
    });
  };
  const save = (citation?: ChatCitation, submit?: boolean) => {
    if (!editing || !editor.current) return;
    const next = spliceQuote(readDraft(editor.current), editing.offset ?? caret.current, citation, editing.offset !== undefined);
    replace(next.parts, next.caret);
    setEditing(undefined);
    show();
    focus();
    if (submit) send(next.parts);
  };
  const anchor = offer?.anchor.getBoundingClientRect();
  const offered = viewOf((offer?.anchor as Range | undefined)?.startContainer);
  return <>
    {offer && anchor && createPortal(<OverlayPanel data-cite-offer style={{ position: "fixed", left: Math.max(4, Math.min(offered.innerWidth - 82, anchor.left)), top: anchor.top > 42 ? anchor.top - 36 : anchor.bottom + 6 }}
      ><Button onMouseDown={e => e.preventDefault()} onClick={() => handle.current?.cite(offer.citation, offer.anchor, offer.selection)} data-chat-cite><Quote /> Cite</Button></OverlayPanel>, offered.document.body)}
    {editing && <Citation editing={editing} save={save} busy={busy || uploads.loading || voice.active} close={() => {
      setEditing(undefined);
      if (editing.offset !== undefined) focus();
      else if (isHTMLElement(editing.anchor)) editing.anchor.focus({ preventScroll: true });
    }} />}
    {open && limits && <ResizeHandle edge="left" value={width} min={limits.min} max={limits.max} reset={limits.fallback} onValueChange={resize} aria-label="Chat width" />}
    <aside id="pane-chat" hidden={!open} aria-label="Private chat" data-item-chat className="relative flex min-h-0 min-w-0 shrink-0 flex-col bg-card" style={{ width }}
      {...uploads.drop}
      onKeyDown={e => {
        if (!e.currentTarget.contains(e.target as Node)) return;
        if (e.key === "Escape" && !e.defaultPrevented && !e.nativeEvent.isComposing) {
          e.preventDefault();
          if (draft) setDraft(undefined);
          else hide?.();
        }
      }}>
      {uploads.overlay}
      <div data-pane-heading data-pane-handle className="flex shrink-0 items-center gap-2 border-b border-border px-3">
        <PaneGrip pane="chat" />
        <MessagesSquare className="size-4" aria-hidden />
        <Truncate className="min-w-0 flex-1 font-semibold">{title ? plainProse(title) : "Overview chat"}</Truncate>
        <Hint label="Read-only chat. Messages and attachments go to the selected model." side="bottom" align="end">
          <span data-chat-private className="flex items-center gap-1 text-xs text-fg-muted" aria-label="Private">
            <LockKeyhole className="size-3.5" /><span>Private</span>
          </span>
        </Hint>
        {hide && <Button variant="ghost" size="icon-xs" aria-label="Close chat" onClick={hide}><X /></Button>}
      </div>
      <div ref={log} className="min-h-0 flex-1 overflow-y-auto p-4" tabIndex={0} aria-label="Conversation"
        onScroll={e => {
          const n = e.currentTarget;
          if (!open || !n.clientHeight) return;
          atEnd.current = n.scrollTop + n.clientHeight >= n.scrollHeight - 32;
          memory.patch({ [scrollField]: atEnd.current ? null : n.scrollTop });
        }}>
        <div role="log" className="mx-auto grid max-w-measure gap-4">
          {!turns.length && !posting && <div className="grid gap-2 rounded-xl rounded-bl-sm bg-muted px-3 py-3">
            <span className="flex items-center gap-2 text-sm font-semibold"><Bot className="size-4" aria-hidden />{agent}</span>
            <p className="text-base/relaxed">What would you like to understand about {item ? "this change" : "this review"}?</p>
          </div>}
          {turns.map(turn => {
            const receipt = turn.comment;
            const chain = receipt && review.itemChains.find(c => c.n === receipt.chain);
            const pending = !!chain?.expected?.pending.length;
            const stale = !!turn.read && turn.read.tip !== tip;
            return <Fragment key={turn.key}>
              <div className="ml-auto max-w-full min-w-0 rounded-xl rounded-br-sm bg-selected px-3 py-2 text-base/relaxed whitespace-pre-wrap wrap-anywhere" data-chat-user data-tint>
                <Attachments api={api} id={id} files={turn.files} />
                {turn.parts.map((p,i) => "text" in p ? p.text : <Fragment key={i}>
                  <button type="button" className="my-1 block max-w-full rounded-lg bg-card/70 px-2 py-1 text-left text-sm whitespace-pre-wrap wrap-anywhere hover:bg-card" onClick={() => jump(p)}>
                    <Quote className="mr-1 inline size-3 text-accent" />{p.quote.replace(/`([^`\n]+)`/g, "$1")}
                  </button>{p.note}
                </Fragment>)}
              </div>
              {turn.answer && <div className="min-w-0 rounded-xl rounded-bl-sm bg-muted px-3 py-2">
                <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-fg-muted"><Bot className="size-4" />
                  <Truncate>{turn.model ? providerName(turn.model.provider) + " · " + displayModel(turn.model.model) : review.agent ? providerName(review.agent.provider) : "Assistant"}</Truncate>
                  {stale && " · Earlier code"}</div>
                <div data-chat-answer={turn.n}><AnswerMarkdown className="text-base/relaxed" source={turn.answer} read={turn.read ?? undefined} git={review.git} /></div>
                {turn.suggestion && owner && !receipt && turn === last && !closed && !draft && <div className="mt-2 grid gap-2 border-t border-border pt-2">
                  <span className="text-xs font-medium text-fg-muted">Suggested comment</span>
                  <p className="text-sm/relaxed wrap-anywhere">{turn.suggestion}</p>
                  <Button className="justify-self-start" size="xs" disabled={busy} onClick={() => setDraft({ turn: turn.n, text: turn.suggestion!, target:item, expected:turn.promotion,revision:review.items.find(i=>i.id===item)?.sourceRevision,fromCommand:false })}><Pencil />Review comment</Button>
                </div>}
              </div>}
              {receipt && <div className="flex flex-wrap items-center gap-1 rounded-lg bg-canvas p-2 text-xs text-fg-muted" data-chat-receipt>
                <p className="w-full text-sm/relaxed text-fg wrap-anywhere">{receipt.text}</p>
                <Check className="size-3.5" />
                {chain && !chain.gone ? <Button size="xs" variant="ghost" onClick={() => comment(receipt.item, receipt.chain)}>
                  <FileText />Comment {receipt.chain}</Button> : "Comment removed"}
                {chain && !chain.gone && (pending ? "Pending" : chain.entries.some(e => e.kind === "request") ? "Sent" : "Withdrawn")}
                {pending && chain?.entries.length === 1 && <Button variant="ghost" size="xs" onClick={async () => {
                  setFailure("");
                  if (!chain.expected || !await act({ kind: "withdraw_chain", chain: receipt.chain, expected: chain.expected })) {
                    setFailure("Could not withdraw the request. Check the latest messages.");
                    refresh();
                  }
                }}><Undo2 />Undo</Button>}
              </div>}
              {(turn.state.kind === "failed" || turn.state.kind === "stopped") && <div className="grid gap-1 text-sm wrap-anywhere">
                <p>{turn.state.kind === "failed" ? turn.state.error : "Answer stopped."}</p>
                {turn === last && !closed && <Button size="xs" className="justify-self-start" disabled={busy} onClick={() => void run({ item, kind: "retry", turn: turn.n })}>Retry</Button>}
              </div>}
            </Fragment>;
          })}
          {busy && <div role="status" className="flex items-center gap-2 text-sm text-fg-muted">
            <Spinner />{status === "blocked" ? "Needs input" : working ? "Reading…" : "Saving…"}
            {status === "blocked" && <Button size="xs" onClick={activity}>Writer details</Button>}
          </div>}
        </div>
      </div>
      {!closed && <div className="max-h-1/2 shrink-0 overflow-auto border-t border-border bg-canvas p-3">
        {failure && <div className="mb-2 flex items-start gap-2 text-xs text-danger wrap-anywhere" role="alert">{failure}
          <Button variant="ghost" size="icon-xs" aria-label="Dismiss" onClick={() => setFailure("")}><X /></Button></div>}
        {draft && <CommentDraft key={draft.turn} draft={draft} edit={setDraft} item={item} review={review} busy={busy}
          cancel={() => { setDraft(undefined); focus(); }} add={request} />}
        <div hidden={!!draft} className="mx-auto max-w-measure rounded-xl bg-card p-2 ring-1 ring-border-strong focus-within:ring-2 focus-within:ring-ring">
          <Attachments api={api} id={id} files={uploads.files} remove={uploads.remove} />
          <div key={seed.version} ref={editor} contentEditable={!posting} role="textbox" aria-label="Chat message" aria-multiline="true"
            suppressContentEditableWarning data-chat-editor data-empty={empty || undefined}
            data-hint={turns.length ? "Ask a follow-up…" : item ? "Ask about this item…" : "Ask about this review…"}
            className="max-h-menu min-h-12 overflow-auto px-1 py-1 text-base/relaxed whitespace-pre-wrap wrap-anywhere"
            onPaste={e => {
              e.preventDefault();
              if (e.clipboardData.files.length) void uploads.add(e.clipboardData.files);
              else e.currentTarget.ownerDocument.execCommand("insertText", false, e.clipboardData.getData("text/plain"));
            }}
            onDrop={e => e.preventDefault()}
            onInput={e => sync(readDraft(e.currentTarget))}
            onKeyDown={e => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter") {
                e.preventDefault();
                if (e.shiftKey) e.currentTarget.ownerDocument.execCommand("insertText", false, "\n");
                else if (!e.repeat) send(readDraft(e.currentTarget));
              } else if ((e.key === "Backspace" || e.key === "Delete") && viewOf(e.currentTarget).getSelection()?.isCollapsed) {
                const parts = readDraft(e.currentTarget), off = adjacentQuote(parts, cursor(e.currentTarget) ?? 0, e.key === "Backspace");
                if (off === undefined) return;
                e.preventDefault();
                const next = spliceQuote(parts, off, undefined, true);
                replace(next.parts, next.caret); focus();
              }
            }}>
            {seed.parts.map((p,i) => "text" in p ? p.text :
              <span key={i} className="inline-flex max-w-full items-center gap-0.5 align-middle text-accent" contentEditable={false} data-chat-quote={JSON.stringify(p)}>
                <Hint label={p.quote} side="top"><button type="button" className="inline-flex min-w-0 items-center gap-1 hover:underline" onClick={() => jump(p)}>
                  <Quote className="size-3.5 shrink-0" /><Truncate>{p.quote}</Truncate>{p.note && <Truncate className="text-fg">{p.note}</Truncate>}
                </button></Hint>
                <button type="button" className="shrink-0 rounded-sm p-0.5 hover:bg-hover" aria-label="Edit citation" onClick={e => {
                  const range = document.createRange();
                  range.selectNodeContents(editor.current!); range.setEndBefore(e.currentTarget.parentElement!);
                  setEditing({ citation: p, anchor: e.currentTarget, offset: lengthOf(readDraft(range.cloneContents())) });
                }}><Pencil className="size-3.5" /></button>
              </span>)}
          </div>
          {voice.feedback}
          <div className="sticky bottom-0 mt-1 flex items-center gap-1 bg-card text-xs text-fg-muted">
            {uploads.button}
            <span className="flex-1" />
            <ModelPicker scope="chat" agent={model} read={api.models} disabled={posting}
              choose={({ provider, model, effort }) => {
                const choice = { provider, model, effort };
                setModel(choice);
                memory.patch({ [modelKey]: choice });
              }} />
            {voice.controls}
            {voice.active ? null : working && last ? <Button size="icon" variant="outline" disabled={posting} aria-label="Stop answer"
              onClick={() => void run({ item, kind: "stop", turn: last.n })}><Square /></Button>
              : <Button size="icon" variant="accent" disabled={(empty && !uploads.files.length) || posting || uploads.loading} aria-label="Send to private chat"
                onClick={() => editor.current && send(readDraft(editor.current))}><ArrowUp /></Button>}
          </div>
        </div>
      </div>}
    </aside>
  </>;
}

function CommentDraft({ draft, edit, review, item, busy, cancel, add }: {
  draft: PendingDraft; edit: (draft: PendingDraft) => void; review: ReviewView; item: ItemId | null; busy: boolean;
  cancel: () => void; add: (item: ItemId, text: string) => void;
}) {
  const { target, text: words } = draft;
  return <div className="mx-auto grid max-w-measure gap-2">
    {item === null && <Select value={target} disabled={busy} onValueChange={value => edit({ ...draft, target:value as ItemId,revision:review.items.find(i=>i.id===value)?.sourceRevision })}>
      <SelectTrigger aria-label="Which item should get this comment?"><SelectValue placeholder="Choose a review item">
        {target && plainProse(review.items.find(i => i.id === target)?.title ?? "")}
      </SelectValue></SelectTrigger>
      <SelectContent>{review.items.map(i => <SelectItem key={i.id} value={i.id}>{plainProse(i.title)}</SelectItem>)}</SelectContent>
    </Select>}
    <Textarea autoFocus disabled={busy} aria-label="Pending comment" value={words} maxLength={4000} rows={3} onChange={e => edit({ ...draft, text: e.target.value })} />
    <div className="flex items-center justify-end gap-2">
      <Button variant="ghost" disabled={busy} onClick={cancel}>Cancel</Button>
      <Button variant="accent" disabled={!target || !words.trim() || busy} onClick={() => target && add(target, words)}>Add to pending</Button>
    </div>
  </div>;
}
