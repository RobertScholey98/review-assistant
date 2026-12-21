import { digest } from "../decisions/ranges";
import type { Store } from "../store";
import { fail, ok, type GitState, type Result, type ReviewId } from "../types";
import { requestState } from "../review/requests";
import { partition, type PartAction, type Receipt } from "./types";

const stale = () => fail("invalid_action", "This request or the comparison changed. Check the current conversation.");
const stopped = new Set(["done", "cancelled", "legacy", "failed", "attention", "unsent"]);

/** No dispatch side effects. Follow up records a new message. Reopening a
 * decision never tells a writer to run. */
export function actOnPart(store: Store, id: ReviewId, action: PartAction, git: GitState, at: string): Result<null> {
  const book = store.parts;
  const repeat = book.replay<Receipt>(id, action.operation, action);
  if (repeat === false) return fail("invalid_action", "That operation already belongs to another action.");
  if (repeat) return ok(null);
  if (action.comparison !== digest(git)) return stale();
  const p = book.get(id, action.key);
  if (!p || p.expected !== action.expected || p.state === "superseded") return stale();
  const row = store.chain(id, p.chain);
  if (!row) return stale();
  const entry = row.facts.entries.find((e) => e.seq === p.seq);
  if (!entry) return stale();
  const pending = p.delivery === "pending";
  const waiting = !pending && !stopped.has(p.delivery);
  const outer = requestState(store, row);
  const same = outer.parts.filter((other) => other.seq === p.seq && other.state !== "superseded");
  const entries = [{ chain: p.chain, seq: p.seq }];
  let approve = false;
  switch (action.action) {
    case "follow_up": {
      if (store.records.get(id, "settings", "ownership") === "peer")
        return fail("invalid_action", "Keep feedback private on a peer review.");
      if (action.item && !p.targets.some((t) => t.item === action.item && t.current !== null)) return stale();
      if (action.seen && (git.kind !== "ok" || git.tipSha !== action.seen.tip || git.mergeBase !== action.seen.base)) return stale();
      const seq = (row.facts.entries.at(-1)?.seq ?? 0) + 1;
      store.insertChainEntry(id, p.chain, { kind: "request", text: action.text }, at);
      const follow = book.get(id, [p.chain, seq, 1].join("."))!;
      const items = action.item ? [action.item] : p.targets.map((t) => t.item);
      book.retarget(id, follow, items, at);
      book.source(
        { review: id, chain: p.chain, seq },
        {
          about: action.item ? { kind: "item", item: action.item } : { kind: "review" },
          itemRevision: action.item ? (store.item(id, action.item)?.revision ?? null) : null,
          surface: action.item ? "item" : "activity",
          at,
          exact: !!action.seen,
          tip: git.kind === "ok" ? git.tipSha : null,
          base: git.kind === "ok" ? git.mergeBase : null,
        },
        p.key,
      );
      entries.push({ chain: p.chain, seq });
      break;
    }
    case "target":
      if (
        waiting ||
        p.state !== "open" ||
        new Set(action.items.map((i) => i.item)).size !== action.items.length ||
        action.items.some(({ item, revision }) => store.item(id, item)?.revision !== revision)
      )
        return stale();
      book.retarget(
        id,
        p,
        action.items.map((i) => i.item),
        at,
      );
      break;
    case "split": {
      const parts = partition(p.quote, action.parts);
      if (waiting || p.state !== "open") return stale();
      if (!parts) return fail("invalid_action", "Use consecutive exact phrases from the original request. Keep all its qualifications.");
      book.replace(id, [p], parts, at, "reviewer");
      break;
    }
    case "merge": {
      const selected = new Map(action.others.map((o) => [o.key, o.expected]));
      selected.set(p.key, p.expected);
      if (
        waiting ||
        same.length < 2 ||
        same.length !== selected.size ||
        same.some((o) => o.state !== "open" || selected.get(o.key) !== o.expected)
      )
        return fail("invalid_action", "Merge only the current open parts of one request.");
      book.replace(id, same, [{ label: entry.text.slice(0, 90), quote: entry.text }], at, "reviewer");
      break;
    }
    case "withdraw":
      if ((!pending && p.batch === null) || p.state !== "open")
        return fail("invalid_action", "Withdraw only an unsent request. Check accepted work in Activity.");
      store.sends.cancel(id, p);
      book.transition(id, p, "withdrawn", at, "withdraw", { reason: action.reason });
      if (!same.some((o) => o.key !== p.key && o.state === "open")) store.records.set(id, "withdrawal", p.chain + "/" + p.seq, { at });
      break;
    case "resolve":
      if (git.kind !== "ok") return fail("git_unavailable", "Refresh the Git comparison before resolving a request.");
      if (p.state !== "open" || !stopped.has(p.delivery) || (p.delivery === "legacy" && outer.blocked))
        return fail("invalid_action", "Send or withdraw pending requests and wait for the writer to stop before resolving.");
      if (p.delivery === "attention" || p.delivery === "unsent")
        return fail("invalid_action", "Reconcile the stopped assignment in Activity first.");
      book.transition(id, p, "resolved", at, "resolve", { reason: action.reason });
      approve = true;
      break;
    case "reopen":
    case "undo": {
      if (waiting || (action.action === "reopen" && p.state === "open")) return stale();
      const next = action.action === "reopen" ? "open" : p.previous;
      if (!next || next === "superseded" || (action.action === "undo" && !["resolve", "reopen", "withdraw"].includes(p.last)))
        return stale();
      if (p.state === "withdrawn" && entry.kind !== "comment" && (entry.kind !== "request" || entry.round !== null)) return stale();
      if (
        next === "resolved" &&
        (!stopped.has(p.delivery) || ["attention", "unsent"].includes(p.delivery) || (p.delivery === "legacy" && outer.blocked))
      )
        return stale();
      if (next === "resolved") {
        // Undo restores the earlier decision. A fresh comparison must not
        // silently replace the evidence the reviewer accepted back then.
        const saved = store.records.get(id, "resolvedEvidence", p.key);
        if (git.kind !== "ok" || !saved || saved.version !== p.version - 1 || saved.tip !== git.tipSha || saved.mergeBase !== git.mergeBase)
          return stale();
      }
      if (next === "withdrawn" && !pending) return stale();
      book.transition(id, p, next, at, action.action, { reason: action.reason });
      if (p.state === "withdrawn") store.records.set(id, "withdrawal", p.chain + "/" + p.seq, null);
      if (next === "withdrawn" && !same.some((o) => o.key !== p.key && o.state === "open"))
        store.records.set(id, "withdrawal", p.chain + "/" + p.seq, { at });
      approve = next === "resolved";
      break;
    }
  }
  const after = requestState(store, store.chain(id, p.chain)!);
  // A private question remains its own decision. Resolving a change alone
  // must never approve an outstanding or subsequent private exchange.
  const complete = approve && !after.open.length && !after.outstanding && !row.facts.entries.some((e) => e.kind === "ask" && e.seq > p.seq);
  store.setChainApproved(id, p.chain, complete ? at : null);
  if (complete) store.records.set(id, "disposition", String(p.chain), after.disposition);
  book.remember(id, { operation: action.operation, entries }, action, at);
  return ok(null);
}
