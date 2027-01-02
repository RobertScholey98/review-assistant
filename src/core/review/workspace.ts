import { isDeepStrictEqual } from "node:util";
import type { Coverage } from "../coverage";
import { fileIdentity } from "../decisions/ranges";
import { SETTLED_REFUSAL } from "../conversation";
import { fail, ok, type WorkspaceMark, type Result, type ReviewId } from "../types";
import type { ReviewContext } from "./context";
import type { ReviewReadings } from "./readings";
import type { Origin } from "../sync/client";
import { lookedAgain, stale } from "../sync/stale";

/** What a file decision is told when its selection can't be one of the file's. */
const MALFORMED_SELECTION = "a file decision names the file's changes by their place, each once and in order. With `block` it checks or unchecks that one change of the selection in `previous`, and without it `value` is \"all\" or empty";

/** Stores navigation and validates reading marks against the current comparison. */
export class WorkspaceMarks {
  readonly #ctx: ReviewContext;
  readonly #reads: ReviewReadings;
  readonly #coverage: Coverage;

  constructor(ctx: ReviewContext, reads: ReviewReadings, coverage: Coverage) {
    this.#ctx = ctx;
    this.#reads = reads;
    this.#coverage = coverage;
  }

  /**
   * The fields a window saved for the review. `_writtenAt` beside them is the highest stamp any of them carries. A page
   * stamps its own saves above it, so what it saves is the newer value even when its clock is behind the clock of the
   * page that saved before it.
   */
  navigation(id: ReviewId): Result<Record<string, unknown>> {
    if (this.#ctx.found(id) === null) return this.#ctx.missing(id);
    const stamp = this.#ctx.store.navigationStamp(id);
    return ok({ ...this.#ctx.store.navigation(id), ...(stamp !== null && { _writtenAt: stamp }) });
  }

  saveNavigation(id: ReviewId, patch: Record<string, unknown>): Result<null> {
    if (this.#ctx.found(id) === null) return this.#ctx.missing(id);
    const at = patch._writtenAt ?? Date.now();
    // A stamp is a time, so one far ahead is refused: it would hold its fields against every later save. A page that
    // follows the highest stamp held is ahead of a clock that went back, and is taken.
    const latest = Math.max(Date.now(), this.#ctx.store.navigationStamp(id) ?? 0) + 60_000;
    // One source draft may contain a full 1 MiB file and its replacement, plus JSON escaping.
    // Keep the smaller ceiling for ordinary UI state and a hard cap on the whole request.
    const ordinary = Object.fromEntries(Object.entries(patch).filter(([key]) => !/^sourceDraft\/[0-9a-f]{64}$/.test(key)));
    if (typeof at !== "number" || !Number.isFinite(at) || at < 0 || at > latest ||
      Object.keys(patch).length > 128 || Object.keys(patch).some((key) => ["__proto__", "constructor", "prototype"].includes(key)) ||
      Buffer.byteLength(JSON.stringify(ordinary)) > 2_000_000 || Buffer.byteLength(JSON.stringify(patch)) > 24 * 1024 * 1024) return fail("usage", "Invalid workspace data or timestamp.");
    this.#ctx.store.saveNavigation(id, patch, at);
    return ok(null);
  }

  async workspace(id: ReviewId): Promise<Result<WorkspaceMark[]>> {
    const found = this.#ctx.found(id);
    if (!found) return this.#ctx.missing(id);
    const live = await this.#reads.liveUnlessSettled(found.review, found.project);
    return ok(await this.#coverage.workspace(found.project.repoPath, id, live, this.#ctx.store.workspace(id)));
  }

  async mark(id: ReviewId, mark: WorkspaceMark, origin?: Origin): Promise<Result<WorkspaceMark>> {
    return this.#ctx.inTurn(id, async (): Promise<Result<WorkspaceMark>> => {
      const found = this.#ctx.found(id);
      if (!found) return this.#ctx.missing(id);
      if (mark.kind !== "file") {
        if (this.#ctx.store.item(id, mark.item) === null) return fail("not_found", "This item is no longer in the review.");
        if (mark.kind === "park" && mark.reminder?.chain !== undefined) {
          const row = this.#ctx.store.chain(id, mark.reminder.chain);
          if (!row) return fail("not_found", "Choose a conversation from this review.");
          const { seq, reason } = mark.reminder;
          const kind = reason === "feedback" ? "request" : "ask";
          if (seq !== undefined && !row.facts.entries.some(e => e.seq === seq && e.kind === kind))
            return fail("invalid_action", "Choose a matching question or change request from this conversation.");
        }
        if (mark.kind === "note") {
          const { previous, previousNotes, ...saved } = mark;
          if (saved.notes && (saved.value !== saved.notes.map(n => n.text).join("\n\n") ||
            saved.notes.some(n => n.about.item !== mark.item || !n.text.trim() ||
              (n.about.kind === "diff" && n.about.diff.lines && n.about.diff.lines.from > n.about.diff.lines.to)) ||
            JSON.stringify(saved.notes).length > 160000)) return fail("invalid_action", "Check each note and its source before saving.");
          return this.#ctx.store.effect(origin, () => {
            const current = this.#ctx.store.workspace(id).find(m => m.kind === "note" && m.item === mark.item);
            const notes = (current?.kind === "note" && current.notes) || [];
            // Saved again after an answer that never came. What the user saw before the first save is no longer stored.
            if ((current?.value ?? "") === saved.value && isDeepStrictEqual(notes, saved.notes ?? [])) return ok(saved);
            if ((previous !== undefined && (current?.value ?? "") !== previous) || (previousNotes !== undefined && !isDeepStrictEqual(notes, previousNotes)))
              return fail("invalid_action", "Your notes changed in another window. Keep your draft and reopen the review before saving.");
            // An emit is heard in a later microtask, which is after the commit.
            if (this.#ctx.store.mark(id, saved)) this.#ctx.emit({ kind: "marks", review: id });
            return ok(saved);
          });
        }
        if (mark.kind === "park") return this.#park(id, mark, origin);
        // The write was asked for whether or not it changed the row, so its operation counts as applied either way.
        const { changed } = this.#ctx.store.effect(origin, () => ({ changed: this.#ctx.store.mark(id, mark) }));
        if (changed) this.#ctx.emit({ kind: "marks", review: id });
        return ok(mark);
      }
      const { review, project } = found;
      if (review.settledAt !== null) return fail("invalid_action", SETTLED_REFUSAL);
      const live = await this.#reads.liveOf(review, project, true);
      if (live.git.kind !== "ok") return fail("git_unavailable", live.git.reason);
      const file = live.files.find((f) => f.path === mark.path);
      if (!file || fileIdentity(file, live) !== mark.fingerprint) {
        this.#ctx.changed(id);
        return stale("code_changed", { revision: null, token: file ? fileIdentity(file, live) : null }, "changed");
      }
      const proof = await this.#coverage.proof(project.repoPath, live, file).catch(() => null);
      if (!proof) return fail("git_unavailable", "Couldn't verify this file. Refresh the comparison and try again.");
      const look = await this.#reads.lookAgain(review, project, live);
      if (look !== "same") return lookedAgain(look);
      const comparison = live.git;
      const decided = this.#ctx.store.effect(origin, () => {
        const legacy = () => this.#ctx.store.workspace(id).find((m): m is Extract<WorkspaceMark, { kind: "file" }> => m.kind === "file" && m.path === mark.path);
        const next = this.#coverage.decide(id, proof, mark, legacy);
        if (next.ok) this.#ctx.store.decisions.record(id, comparison, this.#ctx.at(), next.decision,
          { read: { comparison, revision: null, hash: next.decision.fingerprint, token: mark.fingerprint }, origin });
        // A mark can be stored although its answer is lost, and the same mark then comes again and meets its own
        // decision. That one is answered as made: what is stored is already what it asks for.
        const made = !next.ok && next.why === "conflict" ? this.#coverage.repeated(id, proof, mark, origin, legacy) : null;
        return made ? { ok: true as const, decision: made, again: true as const } : next;
      });
      // A selection that can't be one of the file's is the caller's mistake. Nothing moved, so nobody is told to read again.
      if (!decided.ok && decided.why === "malformed") return fail("usage", MALFORMED_SELECTION);
      const { decision } = decided.ok ? decided : { decision: null };
      // Sent again, so nothing was stored now: nobody is told, and there are no commits to pin.
      if (decision && "again" in decided) return ok({ kind: "file", path: decision.path, fingerprint: decision.fingerprint, value: decision.value });
      this.#ctx.changed(id);
      // With no `previous` there is nothing to compare, so nothing is known to have moved.
      if (!decided.ok && decided.why === "unsaid") return fail("invalid_action", "The file decisions no longer match what you saw. Check the latest approvals and try again.");
      if (!decision) return stale("decided_elsewhere", { revision: null, token: fileIdentity(file, live) }, "changed");
      await this.#ctx.pins.hold(id);
      return ok({ kind: "file", path: decision.path, fingerprint: decision.fingerprint, value: decision.value });
    });
  }

  /**
   * Parks an item or takes it back. A reminder that changed since the user saw it is not written over. A mark that is
   * stored already is answered as saved whatever the user saw, since it can be one sent again after no answer came.
   */
  #park(id: ReviewId, { previous, ...mark }: Extract<WorkspaceMark, { kind: "park" }>, origin?: Origin): Result<WorkspaceMark> {
    const { store } = this.#ctx;
    return store.effect(origin, (): Result<WorkspaceMark> => {
      const current = store.workspace(id).find((m) => m.kind === "park" && m.item === mark.item);
      const held = current?.kind === "park" ? current.reminder ?? null : false;
      if (isDeepStrictEqual(held, mark.value ? mark.reminder ?? null : false)) return ok(mark);
      if (previous !== undefined && !isDeepStrictEqual(held, previous))
        return fail("invalid_action", "This reminder changed in another window. Check it before you try again.");
      store.mark(id, mark);
      store.advanceDecision(id);
      // An emit is heard in a later microtask, which is after the commit.
      this.#ctx.emit({ kind: "review", review: id });
      return ok(mark);
    });
  }
}
