/**
 * Which committed files a read-only session is given, under what name, and which come first when not all fit. These
 * rules read names and bytes alone. `source.ts` applies them.
 */

/** Why a file is not in the copy. `gap` is one whose absence could make an answer wrong without anyone noticing. */
export type LeaveOut = { readonly why: string; readonly gap: boolean };
export const REASON = {
  link: { why: "a symbolic link", gap: true },
  submodule: { why: "a submodule", gap: true },
  binary: { why: "not text", gap: false },
  large: { why: "over 1 MB", gap: true },
  limit: { why: "past the size this copy may have", gap: true },
  secret: { why: "withheld, as it may hold a secret", gap: true },
  name: { why: "a name that can't be written safely", gap: true },
  clash: { why: "its name can't be told from another file's on this disk", gap: true },
  absent: { why: "its content isn't in this clone", gap: true },
} as const satisfies Readonly<Record<string, LeaveOut>>;
export type Reason = keyof typeof REASON;

const WINDOWS = process.platform === "win32";
const DEVICE = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i;

/** A crafted tree can name a file anything. Only a plain path below the root is written, and never one inside a `.git`. */
export function safeName(path: string): boolean {
  if (path === "" || path.length > 900 || /[\u0000-\u001f\u007f\u0085\u2028\u2029\\]/.test(path) || path.includes("\ufffd")) return false;
  return path.split("/").every((part) => {
    // HFS+ ignores these characters, and Windows trailing dots and spaces, so `.git` could be spelled with them.
    const plain = part.replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, "").replace(/[. ]+$/, "").toLowerCase();
    if (part === "" || part === "." || part === ".." || plain === ".git" || plain === "git~1") return false;
    return !WINDOWS || !(/[<>:"|?*]|[. ]$/.test(part) || DEVICE.test(part));
  });
}

const DATA = String.raw`(?:\.(?:json|ya?ml|ini|toml|xml|properties|txt|cfg|conf|csv|plist))?`;
const SECRET_FILE = [
  /^\.env(?:\..+)?$/,
  /^\.envrc$/,
  /\.env$/,
  /\.(?:pem|key|p8|p12|pfx|jks|keystore|kdbx|ppk|gpg|ovpn|mobileprovision|tfvars|tfstate)$/,
  /\.tfvars\.json$|\.tfstate\.backup$/,
  /^id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?$/,
  /^\.(?:npmrc|yarnrc|netrc|pypirc|pgpass|htpasswd|git-credentials|dockercfg|s3cfg|boto)$/,
  /^_netrc$/,
  new RegExp(`^\\.?(?:.*[-_.])?(?:credentials?|secrets?|service[-_]?account(?:[-_]?key)?)${DATA}$`),
];
/** Names that only show which settings there are. */
const TEMPLATE = /\.(?:example|sample|template|dist|defaults?)(?:\.[a-z]+)?$|^\.env\.(?:example|sample|template|dist|defaults?)/;
const SECRET_FOLDER = /(?:^|\/)(?:\.aws|\.ssh|\.gnupg|\.kube|\.azure)\//;
const PRIVATE_KEY = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----(?:\\r|\\n|\s)*(?:(?:Proc-Type|DEK-Info|Version|Comment):[^\n]*\s+)*[A-Za-z0-9+/=]{32,}/;

/** Whether a file's name says it holds credentials. It is withheld, and said to be. */
export function secretName(path: string): boolean {
  const lower = path.toLowerCase();
  const name = lower.slice(lower.lastIndexOf("/") + 1);
  return SECRET_FOLDER.test(lower) || (!TEMPLATE.test(name) && SECRET_FILE.some((one) => one.test(name)));
}
/** Whether a file holds a private key, whatever it is called. Other secrets written into ordinary code are not looked for. */
export const holdsKey = (bytes: Buffer): boolean => bytes.includes("PRIVATE KEY") && PRIVATE_KEY.test(bytes.toString("latin1"));

const ACTIVE_FOLDER = /(?:^|\/)\.(?:claude|codex|agents)\//;
const ACTIVE_FILE = /(?:^|\/)(?:agents(?:\.override)?\.md|claude(?:\.local)?\.md|\.mcp\.json|\.(?:rg)?ignore)$/;
/**
 * Files a provider would obey rather than read, or that would hide others from its search. They are evidence like the
 * rest, so they are kept, under a name that nothing acts on.
 */
export const actsOnReader = (path: string): boolean => ACTIVE_FOLDER.test(path.toLowerCase()) || ACTIVE_FILE.test(path.toLowerCase());

const UNREADABLE = /\.(?:png|jpe?g|gif|ico|icns|webp|avif|bmp|tiff?|psd|pdf|zip|gz|tgz|bz2|xz|7z|rar|jar|war|class|so|dylib|dll|exe|o|a|wasm|woff2?|ttf|otf|eot|mp[34]|mov|webm|ogg|wav|flac|sqlite|db|bin|dat|pyc)$/i;
const MADE = /(?:^|\/)(?:node_modules|vendor|third_party|dist|build|out|coverage|__snapshots__|\.yarn)\/|(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|cargo\.lock|composer\.lock|gemfile\.lock|poetry\.lock|uv\.lock|go\.sum)$|\.min\.(?:js|css)$|\.(?:js|css)\.map$|\.snap$/i;
/** Files that are seldom read by hand, which go last. */
export const lowValue = (path: string): boolean => UNREADABLE.test(path) || MADE.test(path);

const folderOf = (path: string): string => path.slice(0, path.lastIndexOf("/") + 1);

export type Interest = { readonly wanted: ReadonlySet<string>; readonly changed: ReadonlySet<string>; readonly callers: ReadonlySet<string> };
/** How soon a file goes in, 0 first: what was asked about, the change, what names it, what sits beside it, the rest. */
export function ranker({ wanted, changed, callers }: Interest): (path: string) => number {
  const beside = new Set([...wanted, ...changed].map(folderOf));
  return (path) => (wanted.has(path) ? 0 : changed.has(path) ? (lowValue(path) ? 2 : 1) : lowValue(path) ? 6 : callers.has(path) ? 3 : beside.has(folderOf(path)) ? 4 : 5);
}

const COMMON = new Set(["index", "main", "mod", "lib", "init", "__init__", "types", "utils", "util", "test", "tests", "app"]);
/** The words an import of these files would hold, to find what uses them in a repository too large to copy whole. */
export function stems(paths: Iterable<string>): string[] {
  const found = new Set<string>();
  for (const path of paths) {
    const parts = path.split("/");
    const stem = (parts.at(-1) ?? "").replace(/^\.+/, "").split(".")[0] ?? "";
    const word = COMMON.has(stem.toLowerCase()) ? (parts.at(-2) ?? "") : stem;
    if (word.length >= 4 && !COMMON.has(word.toLowerCase())) found.add(word);
    if (found.size === 40) break;
  }
  return [...found];
}

const NAMED_MAX = 40;
/** What reads like a file's path or name in somebody's words. A copy that leaves files out looks for these first. */
export function pathsIn(text: string): string[] {
  const found = new Set<string>();
  for (const [token] of text.matchAll(/[\p{L}\p{N}_@+~$[\]()./-]{3,300}/gu)) {
    const bare = token.replace(/^[(["'./]+(?=[^/])/, (lead) => (lead.endsWith(".") ? "." : "")).replace(/[).\],]+$/, "");
    if (/[^/]\.[\p{L}\p{N}]+$|[^/]\/[^/]/u.test(bare)) found.add(bare);
    if (found.size === NAMED_MAX) break;
  }
  return [...found];
}

/** The files some words name: the path itself, or else the few files whose path ends in it. */
export function named(words: readonly string[], paths: Iterable<string>): Set<string> {
  const all = paths instanceof Set ? (paths as ReadonlySet<string>) : new Set(paths);
  const found = new Set<string>();
  const loose = new Map<string, string[]>();
  for (const word of words) {
    if (all.has(word)) found.add(word);
    else loose.set(word, []);
  }
  if (loose.size > 0) {
    for (const path of all) {
      for (const [word, ends] of loose) if (path.endsWith(word) && path[path.length - word.length - 1] === "/") ends.push(path);
    }
  }
  for (const ends of loose.values()) if (ends.length <= 5) for (const path of ends) found.add(path);
  return found;
}

/** Only explicit, repository-relative locations. Never resolve a suffix, remote URL or fuzzy filename. */
export function answerLocations(text: string) {
  const addresses: { file: string; from: number; to: number }[] = [];
  const seen = new Set<string>();
  const location = /(?:^|[\s(`"'\[])(?:\.\/)?([\p{L}\p{M}\p{N}@_+.$/-]{1,400})(?::|#L)([1-9]\d{0,6})(?:-L?([1-9]\d{0,6}))?(?=$|[\s,;!?`"'\])]|[.:](?!\d))/gu;
  for (const match of text.matchAll(location)) {
    const file = match[1]!;
    const from = Number(match[2]);
    const to = Number(match[3] ?? match[2]);
    const key = file + ":" + from + "-" + to;
    if (seen.has(key) || to < from || to - from >= 8) continue;
    if (!/[./]/.test(file) || !safeName(file) || secretName(file) || actsOnReader(file)) continue;
    seen.add(key);
    addresses.push({ file, from, to });
    if (addresses.length === 8) break;
  }
  return addresses;
}
