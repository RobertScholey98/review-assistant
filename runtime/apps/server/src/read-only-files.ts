/**
 * The only way a read-only Codex thread reaches the project: a stdio MCP server that lists, reads and searches files in
 * one folder. Codex runs a command its user's rules allow outside the sandbox, so such a thread gets no shell at all.
 *
 * Every path is resolved through symlinks and must stay in that folder. `.git` is left out, since its config can hold
 * credentials. Nothing here writes, runs a program or opens a connection.
 */
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";

const LINES = 2000;
const LINE_CHARS = 2000;
const OUTPUT_CHARS = 100_000;
const FILE_BYTES = 5_000_000;
const SEARCH_FILE_BYTES = 1_000_000;
const ENTRIES = 1000;
const MATCHES = 200;
const VISITED = 50_000;
const SKIPPED = new Set([".git", "node_modules"]);

const root = await NodeFSP.realpath(process.argv[2] ?? "");

class Refusal extends Error {}

/** The real path of a file or folder in the project, by a path the model gave. */
async function locate(value: unknown): Promise<string> {
  if (value !== undefined && typeof value !== "string") throw new Refusal("path must be text.");
  const real = await NodeFSP.realpath(NodePath.resolve(root, value ?? ".")).catch(() => {
    throw new Refusal("There is no such file or folder.");
  });
  const relative = NodePath.relative(root, real);
  const parts = relative.split(NodePath.sep);
  if (parts[0] === ".." || NodePath.isAbsolute(relative))
    throw new Refusal("That path is outside the project.");
  if (parts.some((part) => part.toLowerCase() === ".git"))
    throw new Refusal("The .git folder is not readable here.");
  return real;
}

const shown = (path: string) => NodePath.relative(root, path).split(NodePath.sep).join("/") || ".";

async function readText(path: string, limit: number): Promise<string | null> {
  const stat = await NodeFSP.stat(path);
  // A pipe or device would block the read.
  if (!stat.isFile() || stat.size > limit) return null;
  const bytes = await NodeFSP.readFile(path);
  return bytes.includes(0) ? null : bytes.toString("utf8");
}

/** Files under `folder`, without following links. */
async function* walk(folder: string, seen = { count: 0 }): AsyncGenerator<string> {
  const entries = await NodeFSP.readdir(folder, { withFileTypes: true }).catch(() => []);
  for (const entry of entries.toSorted((a, b) => (a.name < b.name ? -1 : 1))) {
    if (SKIPPED.has(entry.name) || ++seen.count > VISITED) continue;
    const path = NodePath.join(folder, entry.name);
    if (entry.isDirectory()) yield* walk(path, seen);
    else if (entry.isFile()) yield path;
  }
}

const positive = (value: unknown, fallback: number, max: number) =>
  typeof value === "number" && Number.isInteger(value) && value > 0
    ? Math.min(value, max)
    : fallback;

type Input = Readonly<Record<string, unknown>>;

const TOOLS = {
  read_file: {
    description: `Read a text file in the project, with line numbers. At most ${LINES} lines a call; use offset for more.`,
    properties: {
      path: { type: "string" },
      offset: { type: "integer", description: "First line, from 1." },
      limit: { type: "integer" },
    },
    required: ["path"],
    async run(input: Input) {
      const text = await readText(await locate(input.path), FILE_BYTES);
      if (text === null) throw new Refusal("That is not a text file this tool can read.");
      const lines = text.split("\n");
      const first = positive(input.offset, 1, lines.length);
      const last = Math.min(lines.length, first + positive(input.limit, LINES, LINES) - 1);
      const body = lines
        .slice(first - 1, last)
        .map((line, index) => `${first + index}\t${line.slice(0, LINE_CHARS)}`);
      return `${body.join("\n")}${last < lines.length ? `\n(${lines.length - last} more lines)` : ""}`;
    },
  },
  list_files: {
    description: `List the files under a project folder. At most ${ENTRIES}.`,
    properties: { path: { type: "string", description: "Defaults to the whole project." } },
    required: [],
    async run(input: Input) {
      const files: string[] = [];
      for await (const file of walk(await locate(input.path))) {
        if (files.length === ENTRIES) return `${files.join("\n")}\n(more files)`;
        files.push(shown(file));
      }
      return files.join("\n") || "No files.";
    },
  },
  search_files: {
    description: `Find lines holding exact text in the project's files. At most ${MATCHES} matches.`,
    properties: {
      text: { type: "string" },
      path: { type: "string", description: "Folder or file to search. Defaults to the project." },
      ignore_case: { type: "boolean" },
    },
    required: ["text"],
    async run(input: Input) {
      if (typeof input.text !== "string" || input.text === "") throw new Refusal("text is empty.");
      const fold = (value: string) => (input.ignore_case === true ? value.toLowerCase() : value);
      const wanted = fold(input.text);
      const target = await locate(input.path);
      const files = (await NodeFSP.stat(target)).isFile() ? [target] : walk(target);
      const found: string[] = [];
      for await (const file of files) {
        const text = await readText(file, SEARCH_FILE_BYTES).catch(() => null);
        if (text === null || !fold(text).includes(wanted)) continue;
        for (const [index, line] of text.split("\n").entries()) {
          if (!fold(line).includes(wanted)) continue;
          if (found.length === MATCHES) return `${found.join("\n")}\n(more matches)`;
          found.push(`${shown(file)}:${index + 1}:${line.slice(0, 500)}`);
        }
      }
      return found.join("\n") || "No matches.";
    },
  },
} as const;

async function callTool(params: Input) {
  const tool = Object.hasOwn(TOOLS, String(params.name))
    ? TOOLS[params.name as keyof typeof TOOLS]
    : undefined;
  try {
    if (tool === undefined) throw new Refusal("There is no such tool.");
    const text = await tool.run((params.arguments ?? {}) as Input);
    return {
      content: [
        {
          type: "text",
          text: text.length > OUTPUT_CHARS ? `${text.slice(0, OUTPUT_CHARS)}\n(cut short)` : text,
        },
      ],
    };
  } catch (error) {
    const text = error instanceof Refusal ? error.message : "The file could not be read.";
    return { isError: true, content: [{ type: "text", text }] };
  }
}

async function answer(method: string, params: Input) {
  switch (method) {
    case "initialize":
      return {
        protocolVersion: params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "project-files", version: "1" },
      };
    case "ping":
      return {};
    case "tools/list":
      return {
        tools: Object.entries(TOOLS).map(([name, { description, properties, required }]) => ({
          name,
          description,
          inputSchema: { type: "object", properties, required, additionalProperties: false },
          annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
        })),
      };
    case "tools/call":
      return callTool(params);
    default:
      return undefined;
  }
}

for await (const line of NodeReadline.createInterface({ input: process.stdin })) {
  let message: { id?: unknown; method?: unknown; params?: unknown };
  try {
    message = JSON.parse(line);
  } catch {
    continue;
  }
  // Notifications have no id and need no answer.
  if (message?.id === undefined || typeof message.method !== "string") continue;
  const result = await answer(message.method, (message.params ?? {}) as Input);
  process.stdout.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      id: message.id,
      ...(result === undefined ? { error: { code: -32601, message: "Not supported." } } : { result }),
    })}\n`,
  );
}
