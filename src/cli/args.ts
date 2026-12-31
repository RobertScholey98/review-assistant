/** How the `review` command reads the arguments after a command's name. The commands live in commands.ts. */
import { parseArgs, type ParseArgsConfig } from "node:util";

export type Flags = { readonly [name: string]: string | boolean | readonly string[] | undefined };
export type Parsed = { readonly flags: Flags; readonly positionals: readonly string[] };

/** What a command takes, as its arguments are read. */
export type ArgsSpec = {
  readonly options: NonNullable<ParseArgsConfig["options"]>;
  /** The flags whose next argument is their text, whatever it starts with. */
  readonly verbatim?: readonly string[];
  /** What an unknown option is refused with instead of parseArgs' own words, for a command whose text may start with a dash. */
  readonly unknownOption?: string;
};

/**
 * Joins each of `flags` and the argument after it into `--flag=<text>`. parseArgs takes a value that starts with a dash
 * in that form alone, and refuses it as ambiguous when the two stand apart.
 */
function joined(args: readonly string[], flags: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    const text = args[i + 1];
    if (text !== undefined && flags.some((flag) => arg === `--${flag}`)) {
      out.push(`${arg}=${text}`);
      i += 1;
    } else out.push(arg);
  }
  return out;
}

/**
 * Whether the arguments ask for JSON. The join comes first, so an option whose text is `--json` asks for none. Neither
 * does an argument after `--`, which ends the options.
 */
export function asksForJson(args: readonly string[], verbatim: readonly string[] = []): boolean {
  const rest = joined(args, verbatim);
  const end = rest.indexOf("--");
  return (end < 0 ? rest : rest.slice(0, end)).includes("--json");
}

/** A command's flags and positionals, or the words its usage error starts with. Every command takes `--json`. */
export function parseCommandArgs(args: readonly string[], spec: ArgsSpec): Parsed | string {
  try {
    const { values, positionals } = parseArgs({
      args: joined(args, spec.verbatim ?? []),
      options: { ...spec.options, json: { type: "boolean" } },
      allowPositionals: true,
      strict: true,
    });
    return { flags: values as Flags, positionals };
  } catch (e) {
    const unknown = (e as { code?: unknown }).code === "ERR_PARSE_ARGS_UNKNOWN_OPTION" ? spec.unknownOption : undefined;
    return unknown ?? (e as Error).message;
  }
}
