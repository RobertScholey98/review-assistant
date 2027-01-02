import type { Auth, Format, RequestFor } from "../core/http/route";
import type { ui } from "../core/http/ui";
import type { LearnN } from "../core/learning/types";
import type { ActionMade } from "../core/review/actions";
import type { Reviews } from "../core/reviews";
import { DESKTOP, type ClientId, type Origin } from "../core/sync/client";
import { OPERATION_HEADER, readOperation, unread, type ActionKept, type WriteKind } from "../core/sync/operations";
import { fail, ok, parseReviewId, type Result, type ReviewId, type WorkspaceMark } from "../core/types";

type Routes = typeof ui;

/**
 * The UI routes that are a GET. A route's type doesn't say its method, so they are named here. A new route compiles
 * only once it is in this list or in `WRITES`, and `test/httpOperations.test.ts` checks that the two lists split the
 * routes by method.
 */
type Reads = Named<
  | "home" | "list" | "view" | "item" | "blob" | "agentDefaults" | "models" | "activity" | "session" | "journal" | "chatFile"
  | "learnList" | "learn" | "diff" | "navigation" | "workspace" | "positions" | "repo" | "projects" | "setupModel" | "readSetup" | "prefs"
  | "about" | "update" | "devices"
>;
type Named<K extends keyof Routes> = K;

/** A route of the UI listener that is a POST or a DELETE. */
export type WriteName = Exclude<keyof Routes, Reads>;
type AnswerOf<K extends keyof Routes> = ReturnType<Routes[K]> extends RequestFor<Auth, infer T, Format> ? T : never;

/** One request, as far as its kind can depend on it. The body is as it came, before the handler has checked it. */
type Asked = { readonly service: Reviews; readonly client: ClientId; readonly params: Readonly<Record<string, string>>; readonly body: unknown };

/** How one request is run once, and what is kept of its answer. */
type Operation<T> = {
  readonly kind: WriteKind;
  /** What the body named, for the row. Never anything else of the body. */
  readonly label: string | null;
  /** The service keeps its own receipt under the body's `operation`, so the header's ID is passed on to it. */
  readonly passesId?: true;
  /** What to keep of a success. Undefined keeps nothing. */
  readonly keep: (data: T) => unknown;
  /**
   * The answer again from what was kept, which is undefined when nothing was. `body` is the body the handler was given,
   * which has the header's ID in it where the ID is passed on.
   */
  readonly rebuild: (kept: unknown, body: unknown) => Promise<Result<T>> | Result<T>;
};

/** Null says the request is no operation: it runs every time, and no row is written even when it carries an ID. */
type Classify<T> = (asked: Asked) => Operation<T> | null;

/** What a body names in one of its fields, when that is a plain word. Nothing else of a body reaches a row. */
const named = (body: unknown, field = "kind"): string | null => {
  const value = typeof body === "object" && body !== null ? (body as Record<string, unknown>)[field] : undefined;
  return typeof value === "string" && /^[a-z_]{1,40}$/.test(value) ? value : null;
};

const reviewIn = (params: Asked["params"]): ReviewId | null => {
  try {
    return parseReviewId(decodeURIComponent(params.review ?? ""));
  } catch {
    return null;
  }
};

const inReview = <T>(params: Asked["params"], read: (id: ReviewId) => Promise<Result<T>> | Result<T>): Promise<Result<T>> | Result<T> => {
  const id = reviewIn(params);
  return id === null ? fail("not_found", `"${params.review}" is not a review id (r_…)`) : read(id);
};

const none = (): null => null;

/** A small answer, kept whole and given again as it was. */
const keptWhole = <T>(kind: WriteKind, label: string | null): Operation<T> => ({
  kind,
  label,
  keep: (data) => data,
  rebuild: (kept) => (kept === undefined ? fail("applied", "This was done before, and its answer was not kept. Read the current state to see where things stand.") : ok(kept as T)),
});

/** A write with a small answer. `field` is the body's field that names what was asked. */
const whole = <T>(kind: WriteKind = "plain", field?: string): Classify<T> => ({ body }) => keptWhole(kind, field === undefined ? null : named(body, field));

/** An answer that is large or shows current state. Nothing of it is kept, and a replay reads it again. */
const derived = <T>(read: (asked: Asked) => Promise<Result<T>> | Result<T>, field?: string): Classify<T> => (asked) => ({
  kind: "plain",
  label: field === undefined ? null : named(asked.body, field),
  keep: () => undefined,
  rebuild: () => read(asked),
});

/** A route that writes for some of the kinds its body can name, and only reads for the others. */
const when = <T>(writes: (kind: string | null) => boolean, then: Classify<T>): Classify<T> => (asked) => (writes(named(asked.body)) ? then(asked) : null);

/** The actions whose service method keeps a receipt in `request_operation` for its client, committed with what it wrote. */
const RECEIPT_ACTIONS = new Set(["send_round", "part", "treatment"]);

/**
 * The mark as the workspace holds it now, which is what a mark answers. The workspace keeps no mark that is off, empty
 * or selects nothing, so a mark that isn't there is answered as that.
 */
async function heldMark(service: Reviews, id: ReviewId, asked: WorkspaceMark): Promise<Result<WorkspaceMark>> {
  const marks = await service.workspace(id);
  if (!marks.ok) return marks;
  if (asked.kind === "file") {
    const held = marks.data.find((mark) => mark.kind === "file" && mark.path === asked.path);
    return ok(held ?? { kind: "file", path: asked.path, fingerprint: asked.fingerprint, value: [] });
  }
  const held = marks.data.find((mark) => mark.kind === asked.kind && mark.item === asked.item);
  if (held) return ok(held);
  return ok(asked.kind === "note" ? { kind: "note", item: asked.item, value: "" } : { kind: asked.kind, item: asked.item, value: false });
}

/**
 * The answer again of a write on a review, read from the review as it is now. It is reached only once the write was
 * made, so a review that can't be read now is said as that, in the same words as the first answer would have said it.
 */
async function readAgain<T>(read: () => Promise<Result<T>>): Promise<Result<T>> {
  try {
    const answer = await read();
    return answer.ok ? answer : unread();
  } catch {
    return unread();
  }
}

/** The review's checks as they are now, which is what these writes answer. */
const completion: Classify<AnswerOf<"verify">> = derived(({ service, params }) => inReview(params, (id) => readAgain(() => service.verify(id))), "kind");

/**
 * Every POST and DELETE route of the UI listener, and how a request to it is kept from being applied twice. See
 * `WriteKind` for the three kinds. A route is `plain` unless something better is known of it.
 */
const WRITES: { readonly [K in WriteName]: Classify<AnswerOf<K>> } = {
  // Settling a v1 review that is settled already changes nothing.
  settleV1: none,
  // A read of the repository.
  inspectPlan: none,
  createPlan: whole(),
  newReview: whole(),
  // Opens files in the editor on this machine and writes nothing.
  openEditor: none,
  act: ({ service, client, params, body }) => {
    const kind = named(body);
    // A check reads git again and writes nothing.
    if (kind === "check") return null;
    // The quick undo puts back what one process remembers of the last approval, and the next host remembers none of it.
    const quickUndo = kind === "unapprove" && (body as { restore?: unknown }).restore === true;
    // Accepting a fix stores its decisions, and what it answers, in one transaction with the row. Resolving without a
    // fix does not.
    const acceptsFix = kind === "approve_chain" && typeof (body as { fix?: unknown }).fix === "string";
    const how: WriteKind = kind !== null && RECEIPT_ACTIONS.has(kind) ? "receipt"
      : kind === "approve" || (kind === "unapprove" && !quickUndo) || acceptsFix ? "atomic" : "plain";
    return {
      kind: how,
      label: kind,
      ...(how === "receipt" && { passesId: true as const }),
      // Nothing of the answer is kept here. The view is large and shows current state, a send's receipt is in the
      // review's own receipts, and the quick undo is offered by the first answer alone, since only the process that made
      // the approval can do it. What accepting a fix answered is kept by the transaction that stored its decisions.
      keep: () => undefined,
      // Reached only once the action was made, so the body is an action. Only what accepting a fix answered is taken
      // from what the row kept. A row an earlier build wrote can hold a quick undo too, and no replay offers one.
      rebuild: (kept, made) => inReview(params, (id) => {
        const fixAccepted = (kept as ActionKept | undefined)?.fixAccepted;
        return readAgain(() => service.shown(id, made as ActionMade, client, fixAccepted === undefined ? undefined : { fixAccepted }));
      }),
    };
  },
  deleteReview: whole(),
  // The page asks for this by itself as it loads, to have the providers listed.
  startModels: none,
  writerApprovals: whole(),
  changeAgent: whole(),
  control: whole("plain", "action"),
  // Only a rename writes. The rest are reads.
  topics: when((kind) => kind === "rename", whole("plain", "kind")),
  // A check reads the writer of an assignment again and records what it finds, as often as it is asked.
  coordinate: when((kind) => kind !== "check", whole("plain", "kind")),
  // An attachment is up to 32 MB and is never digested. It and its removal go by the file's own ID, a message by the
  // key of its click, and a comment is made once for one answer, so the service applies none of them twice.
  chat: when((kind) => kind === "retry" || kind === "stop", whole("plain", "kind")),
  converse: () => ({ ...keptWhole<AnswerOf<"converse">>("receipt", null), passesId: true }),
  openLearn: whole(),
  learnAction: derived(({ service, params }) => inReview(params, (id) => service.learn(id, Number(params.learn) as LearnN)), "kind"),
  adaptWriting: whole(),
  // Kept in memory only, and a second one finds nothing to remove.
  dismissAdaptation: none,
  startChain: whole(),
  startAsk: whole(),
  // A read.
  fixPreview: none,
  // A status is a read, and a preview only shows what a run would send.
  advisory: when((kind) => kind !== "status" && kind !== "preview", derived(({ service, params }) => inReview(params, (id) =>
    service.advisory ? service.advisory.handle(id, { kind: "status" }) : fail("not_found", "Advisory is unavailable in this build.")), "kind")),
  // A body that names a key reads the answer of a job that was started before.
  advice: (asked) => (typeof asked.body === "object" && asked.body !== null && "key" in asked.body ? null : whole<AnswerOf<"advice">>("plain", "kind")(asked)),
  // A check reads the state of the checks and runs nothing.
  verify: when((kind) => kind !== "check", completion),
  suggestDraft: completion,
  finish: completion,
  // A read.
  history: none,
  revert: whole(),
  // The reopenings land with the mark on the row, and the answer says nothing.
  reassess: () => ({ kind: "atomic", label: null, keep: () => undefined, rebuild: () => ok(null) }),
  // A read.
  imports: none,
  // A read.
  source: none,
  saveSource: whole(),
  // A patch of up to 24 MB that the page stamps and saves over and over. It is never digested or recorded. The store
  // takes a field only from a stamp above the one it holds, so a patch sent again changes nothing.
  saveNavigation: none,
  // Where this client is reading. The client numbers its moves, and the host takes none whose number is not higher
  // than the last, so one that is sent again or arrives late changes nothing. An operation ID adds nothing to that.
  savePosition: none,
  mark: ({ service, params, body }) => ({
    kind: "atomic",
    label: named(body),
    // A note or a file's selection can be large, and every mark is read back from the workspace the same way.
    keep: () => undefined,
    // Reached only once the mark was accepted, so the body is a mark.
    rebuild: () => inReview(params, (id) => heldMark(service, id, body as WorkspaceMark)),
  }),
  // Opens a dialog on this machine and writes nothing.
  pickFolder: none,
  // Phone access keeps its own state, and each change is safe to ask for twice. A pairing code is made anew each time,
  // an answer names the code it is for, and turning it on, turning it off and revoking find nothing to do the second time.
  deviceCommand: none,
  saveProject: whole(),
  suggestSetup: whole(),
  // A second cancel finds nothing to stop.
  cancelSetup: none,
  // The settings can be large, and they are the current ones either way.
  setPrefs: derived(({ service }) => service.prefs()),
  // The updater keeps its own state, and refuses a step that isn't due.
  checkUpdate: none,
  downloadUpdate: none,
  installUpdate: none,
};

/**
 * The writes of a phone that stand for no UI route. Registering where to send its notifications is stored with the row,
 * so an older registration that is sent again over a bad connection does not replace a newer one.
 */
const DEVICE_WRITES = {
  pushToken: () => ({ kind: "atomic", label: null, keep: () => undefined, rebuild: () => ok(null) }),
} satisfies Record<string, Classify<null>>;
export type DeviceWriteName = WriteName | keyof typeof DEVICE_WRITES;

/** How a write of this name is run once, or undefined when no table has it. */
function classifierOf(name: string): Classify<unknown> | undefined {
  const table: object = Object.hasOwn(DEVICE_WRITES, name) ? DEVICE_WRITES : WRITES;
  return Object.hasOwn(table, name) ? (table as Record<string, Classify<unknown>>)[name] : undefined;
}

/** The names of the routes the table covers. */
export const WRITE_ROUTES: readonly string[] = Object.keys(WRITES);

/**
 * Whether a request to a write route is run as an operation: recorded under the ID its header carries, applied once,
 * and answered from the record when it comes again. The listener for phones rests on this for a signed request, whose
 * copy sent again must change nothing. Classifying reads the body alone, so no service is needed to ask.
 */
export function isOperation(name: string, body: unknown): boolean {
  const classify = classifierOf(name);
  return classify !== undefined && classify({ service: undefined as never, client: DESKTOP, params: {}, body }) !== null;
}

const isResult = (answer: unknown): answer is Result<unknown> => typeof answer === "object" && answer !== null && "ok" in answer;

/** What a handler is given that this code reads or sets. */
type WriteInput = { readonly params: Readonly<Record<string, string>>; readonly body: unknown; readonly origin?: Origin };

export type WriteRequest<I extends WriteInput, A> = {
  readonly service: Reviews;
  /** The route's name in `ui`. A device route gives the name of the UI route it stands for, or its own when it stands for none. */
  readonly name: string;
  /** Who is calling, worked out from how the caller proved itself. */
  readonly client: ClientId;
  /** The `x-review-operation` header as it came, or undefined when there was none. */
  readonly header: unknown;
  /** Whether the listener takes no write without an ID. */
  readonly required: boolean;
  readonly method: string;
  readonly path: string;
  readonly input: I;
  readonly handle: (input: I) => Promise<A>;
};

/**
 * Runs a write for a listener. With an ID in the header, a request the table calls an operation is run once, and a
 * request with the same ID again gets the first answer. With no ID it runs as it always did and no row is written.
 * The handler is told where the write came from either way.
 */
export async function runWrite<I extends WriteInput, A>(request: WriteRequest<I, A>): Promise<A | Result<unknown>> {
  const { service, name, client, input, handle } = request;
  const classify = classifierOf(name);
  if (classify === undefined) throw new Error(`The route ${name} is not in a table of writes.`);
  const id = readOperation(request.header, request.required);
  if (!id.ok) return id;
  const operation = id.data;
  const origin: Origin = { client, operation };
  if (operation === null) return handle({ ...input, origin });
  const plan = classify({ service, client, params: input.params, body: input.body });
  if (plan === null) return handle({ ...input, origin });
  let body = input.body;
  if (plan.passesId && typeof body === "object" && body !== null && !Array.isArray(body)) {
    const given = (body as { operation?: unknown }).operation;
    if (given === undefined) body = { ...body, operation };
    else if (given !== operation) return fail("usage", `The ${OPERATION_HEADER} header and the body's operation must be the same ID.`);
  }
  return service.operations.run({
    client,
    operation,
    method: request.method,
    path: request.path,
    body,
    kind: plan.kind,
    review: plan.kind === "receipt" ? reviewIn(input.params) : null,
    label: plan.label,
    keep: plan.keep,
    rebuild: (kept) => plan.rebuild(kept, body),
    run: async () => {
      const answer = await handle({ ...input, body, origin });
      if (!isResult(answer)) throw new Error(`The route ${name} answered something that is no result.`);
      return answer;
    },
  });
}
