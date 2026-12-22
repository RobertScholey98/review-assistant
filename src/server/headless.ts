import { configureLaunch } from "./appData";
import { startServer } from "./index";

const candidate = configureLaunch() === "rc";
const server = await startServer({
  sharedCase: candidate && !!process.env.REVDOC_RC_CASE,
  advisory: candidate ? (await import("../server/advisory.mjs")).createAdvisory : undefined,
});
process.stdout.write(`revdoc is running at ${server.url}\n`);

const stop = () => void server.close().finally(() => process.exit(0));
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
