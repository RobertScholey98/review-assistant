import { configureLaunch } from "./appData";
import { startServer } from "./index";

configureLaunch();
const server = await startServer();
process.stdout.write(`revdoc is running at ${server.url}\n`);

const stop = () => void server.close().finally(() => process.exit(0));
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
