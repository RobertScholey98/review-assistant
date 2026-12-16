/** The output of a project's own commands: kept to its end, and cleaned before anything stores or shows it. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { stripVTControlCharacters } from "node:util";

const MAX_LINES = 500;
const MAX_CHARS = 64 * 1024;
const MAX_LINE = 2000;
/** How much of one unbroken line is read. The rest of it is dropped, so output with no newline can't grow the buffer. */
const MAX_RAW_LINE = 4096;
const HIDDEN = "[redacted]";

const SECRET_NAME = /secret|token|passw(?:or)?d|pwd|api_?key|private_?key|access_?key|credential|auth(?!or)|database_url|_dsn$/i;
const PATTERNS: readonly (readonly [RegExp, string])[] = [
  [/\b(authorization["']?\s*[:=]\s*["']?)(?:(?:bearer|basic|token)\s+)?[^\s"',]+/gi, `$1${HIDDEN}`],
  [/\b(bearer\s+)[\w.~+/=-]{8,}/gi, `$1${HIDDEN}`],
  [/([a-z][a-z0-9+.-]{0,20}:\/\/)[^\s/@]{1,512}@/gi, `$1${HIDDEN}@`],
  [/([\w.-]{0,64}(?:secret|token|passw(?:or)?d|api[_-]?key|private[_-]?key|access[_-]?key|credential)[\w.-]{0,64}["']?\s*[:=]\s*)(?:"[^"]{6,}"|'[^']{6,}'|[^\s,;&"']{6,})/gi, `$1${HIDDEN}`],
  [/\b(?:gh[pousr]_\w{20,}|github_pat_\w{20,}|glpat-[\w-]{16,}|npm_\w{30,}|sk-[\w-]{16,}|xox[abeprs]-[\w-]{10,}|AKIA[0-9A-Z]{16}|AIza[\w-]{30,}|eyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]+)/g, HIDDEN],
];

/** How a failing program usually names what went wrong, such as `TypeError: …`, `error: …` or `sh: vite: command not found`. */
const ERROR_LINE = /(?:^|[\s(])[\w.$]*(?:error|exception)(?:\s?\[[\w-]+\])?:|^\W*error\b|\b(?:panic|fatal):|\bcannot find (?:module|package)\b|\bcommand not found\b|: not found$/i;
const MAX_CAUSE = 300;

/** Values worth hiding wherever they turn up: the app's own secrets, and those in the project's `.env` files. */
export function secretsOf(env: NodeJS.ProcessEnv, folder: string): string[] {
  const values = new Set<string>();
  const add = (name: string, value: string): void => {
    if (value.length >= 8 && SECRET_NAME.test(name)) values.add(value);
  };
  for (const [name, value] of Object.entries(env)) add(name, value ?? "");
  try {
    for (const file of readdirSync(folder).filter((f) => /^\.env(\.|$)/.test(f))) {
      for (const line of readFileSync(join(folder, file), "utf8").split(/\r?\n/)) {
        const pair = /^\s*(?:export\s+)?([\w.]+)\s*=\s*(.*?)\s*$/.exec(line);
        if (pair) add(pair[1] ?? "", (pair[2] ?? "").replace(/^(["'])(.*)\1$/, "$2"));
      }
    }
  } catch {
    // An unreadable .env file hides nothing by value. The patterns still apply.
  }
  // A secret that holds another is hidden whole.
  return [...values].sort((a, b) => b.length - a.length);
}

/** One stream's unfinished line. Stdout and stderr each have their own, so neither cuts the other's words. */
type Pending = { readonly decoder: StringDecoder; text: string; overflowed: boolean; inKey: boolean };
const pending = (): Pending => ({ decoder: new StringDecoder("utf8"), text: "", overflowed: false, inKey: false });

export class Log {
  readonly #secrets: readonly string[];
  readonly #onLine: (line: string) => void;
  readonly #streams = { out: pending(), err: pending() };
  readonly #lines: string[] = [];
  #chars = 0;
  #dropped = false;
  /** The first line that names an error, and the first on stderr for a program that names none. */
  #error: string | null = null;
  #complaint: string | null = null;

  constructor(secrets: readonly string[], onLine: (line: string) => void = () => {}) {
    this.#secrets = secrets;
    this.#onLine = onLine;
  }

  /** What first went wrong, kept for when the line itself has been dropped. */
  get cause(): string | null {
    return this.#error ?? this.#complaint;
  }

  /** Forgets the cause so far, once the program has shown that it works in spite of it. */
  forgetCause(): void {
    this.#error = null;
    this.#complaint = null;
  }

  write(stream: "out" | "err", chunk: Buffer): void {
    const from = this.#streams[stream];
    const parts = from.decoder.write(chunk).split("\n");
    parts.forEach((part, i) => {
      if (from.text.length + part.length > MAX_RAW_LINE) from.overflowed = true;
      from.text = (from.text + part).slice(0, MAX_RAW_LINE);
      if (i < parts.length - 1) this.#finish(stream);
    });
  }

  /** Takes in a last line that had no newline. */
  end(): void {
    for (const stream of ["out", "err"] as const) if (this.#streams[stream].text !== "") this.#finish(stream);
  }

  /** A line of the app's own. */
  say(line: string): void {
    this.#keep(line);
  }

  text(maxChars = MAX_CHARS): string {
    const all = (this.#dropped ? ["… earlier output dropped"] : []).concat(this.#lines).join("\n");
    return all.length <= maxChars ? all : `… earlier output dropped\n${all.slice(all.length - maxChars).replace(/^[^\n]*\n/, "")}`;
  }

  #finish(stream: "out" | "err"): void {
    const from = this.#streams[stream];
    const raw = from.text;
    const cut = from.overflowed;
    from.text = "";
    from.overflowed = false;
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(raw)) from.inKey = true;
    if (from.inKey) {
      if (/-----END [A-Z ]*PRIVATE KEY-----/.test(raw)) {
        from.inKey = false;
        this.#keep("[redacted private key]");
      }
      return;
    }
    // A progress bar redraws its line after a carriage return, and only the last drawing is worth keeping.
    let line = stripVTControlCharacters(raw.replace(/\r+$/, "").replace(/^.*\r/s, ""));
    line = line.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f‪-‮⁦-⁩]/g, "");
    for (const secret of this.#secrets) line = line.replaceAll(secret, HIDDEN);
    for (const [pattern, to] of PATTERNS) line = line.replace(pattern, to);
    const said = line.trim().slice(0, MAX_CAUSE);
    if (ERROR_LINE.test(said)) this.#error ??= said;
    else if (stream === "err" && said !== "" && !/warn|deprecat/i.test(said)) this.#complaint ??= said;
    this.#keep(cut || line.length > MAX_LINE ? `${line.slice(0, MAX_LINE)}…` : line);
  }

  #keep(line: string): void {
    this.#lines.push(line);
    this.#chars += line.length + 1;
    while (this.#lines.length > MAX_LINES || this.#chars > MAX_CHARS) {
      this.#chars -= (this.#lines.shift() ?? "").length + 1;
      this.#dropped = true;
    }
    this.#onLine(line);
  }
}
