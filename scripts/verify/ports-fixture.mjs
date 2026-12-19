// The project under test in verify:ports: node ports-fixture.mjs <how> <usual port>, with <how> one of
//   count   tries the usual port and counts up while it is busy, as Vite does. It ignores PORT
//   api     the same, but first opens an API on the nearest free port above, which has no pages
//   env     listens on PORT
//   strict  listens on the usual port or fails
//   other   another instance of the project: the usual port, and every page says that it is the wrong copy
// The server ends with the process that started it, so an application killed outright leaves none behind.
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";

const [how, port] = [process.argv[2], Number(process.argv[3])];
const listen = (server, at) => new Promise((done, failed) => {
  server.once("error", failed);
  server.listen(at, "127.0.0.1", () => { server.off("error", failed); done(at); });
});
/** The first port from `at` on that nothing holds. */
const countUp = async (server, at) => {
  for (;;) {
    try { return await listen(server, at); } catch (e) {
      if (e.code !== "EADDRINUSE") throw e;
      console.log(`Port ${at} is in use, trying another one...`);
      at++;
    }
  }
};
const copy = how === "other" ? "The wrong copy" : "The review's copy";
const page = createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>${copy}</title>
<style>:root { color-scheme: light dark; font: 16px/1.5 system-ui; } body { margin: 32px; }</style>
<h1>${copy}</h1><p>Port ${req.socket.localPort}</p><p id="where"></p><script>document.querySelector("#where").textContent = location.pathname + location.search + location.hash;</script>`);
});
if (how === "api") {
  const api = createServer((_req, res) => { res.writeHead(404, { "content-type": "application/json" }); res.end('{"error":"No such endpoint"}'); });
  console.log("API on http://127.0.0.1:" + await countUp(api, port + 1));
  await delay(800);
}
const at = how === "env" ? await listen(page, Number(process.env.PORT)) : how === "count" || how === "api" ? await countUp(page, port) : await listen(page, port);
console.log("Ready on http://localhost:" + at + "/");
const parent = process.ppid;
setInterval(() => { if (process.ppid !== parent) process.exit(); }, 500).unref();
