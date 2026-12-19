/** Which commands a project offers, read from its own manifest, and exactly how each would run. */
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { projectEnvironment, type ProjectEnvironment } from "./projects";
import type { Checkout } from "./checkout";
import type { PlanSource, PlanStep, Purpose } from "./types";

const MANIFEST = "package.json";
const MANIFEST_MAX_BYTES = 1024 * 1024;
export const BUILT_IN = "node --test";

/** A script's first word says what it is for. One that is for neither, such as `deploy`, is never offered. */
const PURPOSES: Readonly<Record<string, Purpose>> = {
  test: "test", tests: "test", spec: "test", e2e: "test", unit: "test", integration: "test", check: "test", verify: "test", typecheck: "test",
  dev: "service", start: "service", serve: "service", preview: "service",
};
/** Variants that never finish, or that rewrite what they check. */
const NOT_A_TEST = new Set(["watch", "ui", "open", "debug", "update", "fix"]);
const PREFERRED: Readonly<Record<Purpose, readonly string[]>> = { test: ["test"], service: ["dev", "start"] };

/** The files `node --test` finds by itself. */
const TEST_FILE = /(?:^|\/)(?:test\/.+|test|test-[^/]+|[^/]+[._-]test)\.[cm]?js$/;

const CONTROL = /[\u0000-\u001f\u007f]/;

export type Plan = {
  readonly id: string;
  readonly purpose: Purpose;
  readonly primary: boolean;
  readonly steps: readonly PlanStep[];
  readonly source: PlanSource;
  /** What npm would tell the script of its package. */
  readonly package: Readonly<Record<string, string>>;
};

export const digest = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("hex");
/** Tells one version of a command from another, hooks and all. */
export const commandDigest = (plan: Pick<Plan, "id" | "steps"> & Partial<Pick<Plan, "source">>): string =>
  digest([plan.id, plan.steps.map((s) => [s.role, s.name, s.command]), ...(plan.source && "previewUrl" in plan.source ? [plan.source.previewUrl] : [])]);

function purposeOf(name: string): Purpose | null {
  const [first = "", ...rest] = name.toLowerCase().split(/[:._-]/);
  const purpose = Object.hasOwn(PURPOSES, first) ? (PURPOSES[first] ?? null) : null;
  return purpose === "test" && rest.some((word) => NOT_A_TEST.has(word)) ? null : purpose;
}

function manifestPlans(text: string, source: PlanSource): Plan[] {
  const parsed: unknown = JSON.parse(text.replace(/^﻿/, ""));
  const manifest = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  const declared = typeof manifest.scripts === "object" && manifest.scripts !== null ? Object.entries(manifest.scripts) : [];
  const scripts = new Map(declared.filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].trim() !== "" && !CONTROL.test(entry[0]) && !entry[1].includes("\0")));
  const about: Record<string, string> = {};
  for (const field of ["name", "version"]) {
    const value = manifest[field];
    if (typeof value === "string" && !CONTROL.test(value)) about[`npm_package_${field}`] = value;
  }

  const offered = [...scripts.keys()].flatMap((id) => {
    const purpose = purposeOf(id);
    return purpose === null ? [] : [{ id, purpose }];
  });
  const primary = new Set(
    (["test", "service"] as const).map((purpose) => {
      const ids = offered.filter((o) => o.purpose === purpose).map((o) => o.id);
      return PREFERRED[purpose].find((id) => ids.includes(id)) ?? ids[0];
    }),
  );
  return offered.map(({ id, purpose }) => ({
    id,
    purpose,
    primary: primary.has(id),
    steps: (["pre", "main", "post"] as const).flatMap((role): PlanStep[] => {
      const name = role === "main" ? id : `${role}${id}`;
      const command = scripts.get(name);
      return command === undefined ? [] : [{ role, name, command }];
    }),
    source,
    package: about,
  }));
}

/** Every command the checkout offers, the preferred ones first, or why its manifest can't be used. */
function manifestOf(checkout: Checkout): { readonly plans: readonly Plan[]; readonly problem: string | null } {
  const path = join(checkout.revision.folder, MANIFEST);
  let text: string;
  try {
    const info = lstatSync(path);
    if (!info.isFile()) return { plans: [], problem: "package.json isn't a regular file, so its scripts aren't offered." };
    if (info.size > MANIFEST_MAX_BYTES) return { plans: [], problem: "package.json is too large to read." };
    text = readFileSync(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") return { plans: [], problem: "package.json can't be read." };
    const testFiles = [...new Set([...checkout.tracked, ...checkout.changed])].filter((f) => TEST_FILE.test(f) && !/(?:^|\/)node_modules\//.test(f)).length;
    if (testFiles === 0) return { plans: [], problem: "The project has no package.json and no test files Node's test runner would find." };
    return {
      plans: [{ id: BUILT_IN, purpose: "test", primary: true, steps: [{ role: "main", name: BUILT_IN, command: BUILT_IN }], source: { kind: "built-in", testFiles }, package: {} }],
      problem: null,
    };
  }
  const state = !checkout.tracked.has(MANIFEST) ? "untracked" : checkout.changed.has(MANIFEST) ? "modified" : "committed";
  try {
    const plans = manifestPlans(text, { kind: "manifest", file: MANIFEST, digest: createHash("sha256").update(text).digest("hex"), state });
    return { plans: plans.sort((a, b) => Number(b.primary) - Number(a.primary)), problem: plans.length === 0 ? "package.json has no test, dev or start script." : null };
  } catch {
    return { plans: [], problem: "package.json isn't valid JSON." };
  }
}

/** t3.json is shared with the agents working on the checkout. Only scripts with
 * a local preview are launchers. Never run T3 lifecycle hooks on discovery. */
function sharedScripts(checkout: Checkout, add: (name: string, env: ProjectEnvironment, source: PlanSource) => void) {
  const file = join(checkout.revision.folder, "t3.json");
  const state = !checkout.tracked.has("t3.json") ? "untracked" : checkout.changed.has("t3.json") ? "modified" : "committed";
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.size > MANIFEST_MAX_BYTES) return "Expected a regular t3.json file up to 1 MB.";
    const config = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    if (config?.scripts === undefined) return;
    if (!Array.isArray(config.scripts) || config.scripts.length > 100) return "Expected up to 100 scripts in t3.json.";
    let skipped = false;
    for (const script of config.scripts) {
      if (!script?.previewUrl || script.runOnSettle || script.runOnWorktreeCreate) continue;
      const parsed = projectEnvironment.safeParse({ command: script.command, previewUrl: script.previewUrl });
      const name = typeof script.name === "string" ? script.name.trim() : "";
      if (!name || name.length > 100 || CONTROL.test(name) || !parsed.success) { skipped = true; continue; }
      add("T3 · " + name, parsed.data, { kind: "t3", state, previewUrl: parsed.data.previewUrl });
    }
    if (skipped) return "Some t3.json previews were skipped. Check the script names, commands and localhost URLs.";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return "Could not read t3.json. Check its JSON and permissions.";
  }
}

export function plansOf(checkout: Checkout, environment?: ProjectEnvironment): {
  plans: readonly Plan[]; problem: string | null; projectProblem?: string;
} {
  const manifest = manifestOf(checkout);
  const ids = new Set(manifest.plans.map(p => p.id));
  const custom: Plan[] = [];
  const add = (name: string, env: ProjectEnvironment, source: PlanSource) => {
    let id = name;
    for (let i = 2; ids.has(id); i++) id = name + " (" + i + ")";
    ids.add(id);
    const steps: PlanStep[] = [];
    if (env.setup) steps.push({ name: "Setup", role: "pre", command: env.setup });
    steps.push({ name: "Start", role: "main", command: env.command });
    custom.push({ id, purpose: "service", primary: !custom.length, steps, source, package: {} });
  };
  if (environment) add("Project default", environment, { kind: "project", previewUrl: environment.previewUrl });
  const issue = sharedScripts(checkout, add);
  const plans = custom.length ? [...custom, ...manifest.plans.map(p => p.purpose === "service" ? { ...p, primary: false } : p)] : manifest.plans;
  return { plans, problem: manifest.problem, ...(issue && { projectProblem: issue }) };
}

// ---- environment ----

/**
 * What a project's command is given of the app's environment. It is a list of what passes, since the app may hold
 * credentials or the address of a real service, and a name nobody thought of must not reach a script.
 */
const INHERITED = new Set(
  [
    "PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "LC_CTYPE", "TZ", "TMPDIR", "TEMP", "TMP",
    "VOLTA_HOME", "NVM_DIR", "FNM_DIR", "ASDF_DIR", "ASDF_DATA_DIR", "PNPM_HOME", "JAVA_HOME",
    // Windows supplies these to child processes even with an explicit environment.
    ...(process.platform === "win32" ? ["LOGONSERVER", "USERDOMAIN", "USERNAME"] : []),
    "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "COMSPEC", "PATHEXT", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "PROGRAMFILES", "PROGRAMFILES(X86)",
  ],
);
export const inherited = (env: NodeJS.ProcessEnv): string[] => Object.keys(env).filter((name) => env[name] !== undefined && INHERITED.has(name.toUpperCase())).sort();

/** What the app sets itself. `port` is null for tests. `CI` keeps a test runner from watching for changes. */
export function settings(purpose: Purpose, port: string): Record<string, string> {
  return purpose === "test" ? { CI: "1", NO_COLOR: "1" } : { PORT: port, HOST: "127.0.0.1", HOSTNAME: "127.0.0.1", BROWSER: "none", NO_COLOR: "1" };
}

/** An app started from the Dock has only the system's PATH, so the usual places for Node are tried after it. */
export function environment(source: NodeJS.ProcessEnv, plan: Plan, folder: string, port: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  let path = "";
  for (const name of inherited(source)) {
    if (name.toUpperCase() === "PATH") path = source[name] ?? "";
    else env[name] = source[name];
  }
  const fallbacks = [...(process.platform === "win32" ? [] : ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"]), ...(process.versions.electron === undefined ? [dirname(process.execPath)] : [])];
  const dirs = path.split(delimiter).filter((d) => d !== "");
  env.PATH = [join(folder, "node_modules", ".bin"), ...dirs, ...fallbacks.filter((d) => !dirs.includes(d))].join(delimiter);
  return { ...env, ...plan.package, ...settings(plan.purpose, port) };
}
