// Standalone offline developer harness. Kept outside all packaged entry points.
import { build } from "esbuild";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { privateFixture } from "./lib/privateFixture.mjs";
import { commit, git, initRepo, write } from "./lib/harness.mjs";

const [command, id, arg] = process.argv.slice(2);
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const save = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 });
const out = (value) => console.log(JSON.stringify(value, null, 2));
const help =
  "Offline only. Run create guide or create blind. Then plan ID, run ID CONSENT, status ID, stop ID, label ID FILE, reveal ID, match ID FILE, report ID, summary ID [ID ...].";
const root = resolve(import.meta.dirname, "..");

async function create(home, caseId, mode) {
  if (!["guide", "blind"].includes(mode)) throw Error(help);
  if (existsSync(home)) throw Error("Case exists");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const repo = initRepo(join(home, "controls"));
  const style = (border, radius, background) =>
    "input {\n  border: 1px solid " +
    border +
    ";\n  display: block;\n  border-radius: " +
    radius +
    ";\n  background: " +
    background +
    ";\n}\n";
  write(repo, "input.css", style("#111", "2px", "white"));
  commit(repo, "Original controls");
  git(repo, "switch", "-qc", "feature");
  const final = mode === "blind";
  write(repo, "input.css", final ? style("#aaa", "8px", "#333") : style("#555", "2px", "white"));
  commit(repo, "Input border contrast");
  const fixture = await privateFixture(home);
  try {
    const created = await fixture.server.service.newReview({
      path: repo,
      title: "Input border contrast",
      base: "main",
      tip: "feature",
      thread: null,
    });
    if (!created.ok) throw Error(created.error.message);
    const review = created.data.review.id;
    const item = (title, summary) => ({
      chapter: 1,
      title,
      summary,
      why: "Check the contrast of text fields.",
      files: ["input.css"],
      noEvidence: "Inspect the CSS in this disposable review.",
    });
    await fixture.publish({ id: review, thread: null }, [{ n: 1, title: "Inputs", blurb: "Appearance of the text field." }], {
      border: item("Input border contrast", "The input border becomes lighter."),
      ...(final ? { background: item("Background", "The input background is darker.") } : {}),
    });
    if (fixture.bridge.started.length) throw Error("Unexpected dispatch");
    save(join(home, "case.json"), { caseId, review, mode });
    save(join(home, "options.json"), {
      caseId,
      cohort: "development",
      provider: "codex",
      model: "scripted-css",
      effort: "offline",
      paths: ["input.css"],
      corrections: 2,
      calls: 4,
      ceilingMicros: 4000,
      maxCallMicros: 1000,
    });
    return {
      caseId,
      review,
      mode,
      repo,
      options: join(home, "options.json"),
      message: "No calls. Review the files and run plan before opting in.",
    };
  } finally {
    await fixture.server.close();
  }
}
async function main() {
  if (!command || command === "help") return { help };
  process.chdir(root);
  mkdirSync(join(root, "dist"), { recursive: true });
  const dir = mkdtempSync(join(root, "dist", "lab-"));
  let ctx, study;
  try {
    const file = join(dir, "lab.mjs");
    await build({
      stdin: {
        contents: [
          'export {ReviewContext} from "./src/core/review/context";',
          'export {rcProfile, isolateCaseGit} from "./src/server/rcProfile";',
          'export {dbFile} from "./src/server/appData";',
          'export {Study,summarise} from "./src/core/assessment/study";',
          'export {readControls,compareControls} from "./test/assessmentControls";',
          'export {digest} from "./src/core/decisions/ranges";',
        ].join("\n"),
        resolveDir: root,
      },
      bundle: true,
      format: "esm",
      platform: "node",
      packages: "external",
      outfile: file,
    });
    const { ReviewContext, rcProfile, isolateCaseGit, dbFile, Study, summarise, readControls, compareControls, digest } = await import(
      pathToFileURL(file).href
    );
    if (command !== "stop") isolateCaseGit(process.env);
    if (command === "summary") {
      const cases = [];
      for (const key of process.argv.slice(3)) cases.push(await dispatch(key));
      return summarise(cases);
    }
    return await dispatch(command === "create" ? randomBytes(8).toString("hex") : id);
    async function dispatch(caseId) {
      try {
        if (!caseId) throw Error(help);
        const home = rcProfile({ ...process.env, REVDOC_RC_CASE: caseId });
        if (command === "create") return await create(home, caseId, id);
        const info = read(join(home, "case.json"));
        if (info.caseId !== caseId || realpathSync(dbFile(home)) !== join(realpathSync(home), "review.db")) throw Error("Wrong case");
        ctx = new ReviewContext({
          dbPath: dbFile(home),
          sharedCase: true,
          recovery: { pauseRequests: process.env.REVIEW_PAUSE_REQUESTS === "1" },
        });
        if (ctx.found(info.review)?.project.repoPath !== realpathSync(join(home, "controls")))
          throw Error("Review is outside this disposable repository");
        // A changed or missing replay must never disable the stop switch.
        if (command === "stop") {
          Study.stopCase(ctx, info.review);
          return { caseId, state: "stopped" };
        }
        const config = read(join(home, "options.json"));
        if (config.caseId !== caseId) throw Error("Wrong case configuration");
        const tape = config.model === "scripted-css" ? null : read(join(home, "replay.json"));
        if (
          tape &&
          (tape.provider !== config.provider ||
            tape.model !== config.model ||
            tape.effort !== config.effort ||
            !Array.isArray(tape.responses))
        )
          throw Error("Model differs from the replay");
        if (
          !tape &&
          (config.model !== "scripted-css" || config.effort !== "offline" || config.provider !== "codex" || config.cohort !== "development")
        )
          throw Error("Use recorded model data for this configuration");
        const replies = new Map();
        for (const response of tape?.responses ?? []) {
          if (
            !/^[a-f0-9]{64}$/.test(response?.promptDigest) ||
            typeof response.text !== "string" ||
            !Number.isSafeInteger(response.simulatedMicros) ||
            response.simulatedMicros < 0 ||
            response.simulatedMicros > 1000000000 ||
            replies.has(response.promptDigest)
          )
            throw Error("Invalid or repeated recorded response");
          replies.set(response.promptDigest, response);
        }
        study = new Study(ctx, info.review, config, {
          scripted: true,
          id: tape ? digest(tape) : "controls-v2",
          hasReply: (key) => !tape || replies.has(key),
          async reply({ message, maximumMicros }) {
            if (tape) {
              const answer = replies.get(digest(message));
              if (!answer) throw Error("No matching recorded input");
              return { text: answer.text, simulatedMicros: answer.simulatedMicros };
            }
            const data = JSON.parse(message.split("\nCorrect these validation errors.", 1)[0].split("\n").at(-1));
            return {
              text: JSON.stringify("inventory" in data ? compareControls(data) : readControls(data)),
              simulatedMicros: Math.min(maximumMicros, 500),
            };
          },
        });
        switch (command) {
          case "summary":
            return study.outcome();
          case "plan":
            return await study.plan();
          case "run":
            return await study.run(arg);
          case "status":
            return study.metrics();
          case "label":
            await study.record(read(arg));
            return study.metrics();
          case "reveal":
            return study.reveal();
          case "match":
            study.adjudicate(read(arg));
            return study.report();
          case "report":
            return study.report();
          default:
            throw Error(help);
        }
      } finally {
        await study?.close();
        ctx?.close();
        ctx?.store.close();
        ctx = study = undefined;
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
try {
  out(await main());
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
