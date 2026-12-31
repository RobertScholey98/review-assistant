/** The `review` command's entry, built to dist/cli/main.js. The commands live in commands.ts, which a test can import without running one. */
import { runCli } from "./commands";

process.exitCode = await runCli(process.argv.slice(2));
