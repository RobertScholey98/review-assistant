// The application under test in verify:browser: a few linked pages on PORT, and the awkward ones a real application has.
//   /download      a file to save                     /empty        204, so no page comes of it
//   /hold          never answers                      /account      redirects to /login
//   /inbox         its router moves on to /inbox/all  /to-app?port= redirects to another local port
//   /form          posts to /form/sent                /print        asks to print in its first script, by button and by frame
//   /windows       asks for new windows: a download, a redirect, and one from a timer
//   /store         leaves a cookie, storage and a service worker behind
//   /auth          401 with a Basic challenge     /leave        asks "leave this page?" of whoever goes
// /worker.js is the script of a shared worker and of the service worker. Both open the sockets they are sent and say
// how each ended. The server ends with the process that started it, so an application killed outright leaves none behind.
import { createServer } from "node:http";

const pages = { "/": "Home", "/settings": "Settings", "/settings/alerts": "Alerts", "/reports": "Reports", "/login": "Sign in", "/inbox": "Inbox", "/form": "Form", "/form/sent": "Sent",
  "/print": "Print", "/windows": "Windows", "/store": "Store", "/leave": "Leave" };
const bodies = {
  "/form": `<form method="post" action="/form/sent"><input name="label" value="one"><button id="send">Send</button></form>`,
  "/inbox": `<script>setTimeout(() => history.replaceState(null, "", "/inbox/all"), 300);</script>`,
  "/print": `<button id="print" onclick="print()">Print</button><iframe id="frame" src="/settings"></iframe>`,
  "/windows": `<a id="file" target="_blank" href="/download">File in a new window</a><a id="plain" href="/settings/alerts?from=menu">Alerts</a>
<img id="dot" alt="" width="40" height="40" src="/dot.svg"><p id="words">Some words to select.</p>`,
  "/leave": `<script>window.asked = 0; addEventListener("beforeunload", (event) => { asked++; event.preventDefault(); event.returnValue = "stay"; });</script>`,
  "/store": `<script>
  localStorage.kept = localStorage.kept ?? "yes"; sessionStorage.kept = sessionStorage.kept ?? "yes";
  window.stored = navigator.serviceWorker.register("/worker.js").then(() => navigator.serviceWorker.ready).then(() => caches.open("kept")).then(() => "ready");
</script>`,
};
const worker = `
const open = (url) => new Promise((done) => { const socket = new WebSocket(url); socket.onopen = () => done("reached"); socket.onclose = () => done("closed"); });
const answer = async (urls, port) => port.postMessage(await Promise.all(urls.map(open)));
if (self.SharedWorkerGlobalScope) onconnect = ({ ports: [port] }) => { port.onmessage = ({ data }) => answer(data, port); };
else {
  addEventListener("fetch", () => {});
  addEventListener("message", (event) => event.waitUntil(answer(event.data, event.source)));
}`;
/** Runs before anything else in the page, as a page that prints itself does. */
const firsts = { "/print": "window.before = performance.now(); print(); window.waited = performance.now() - window.before;" };
const redirects = { "/account": () => "/login", "/to-app": (url) => "http://127.0.0.1:" + url.searchParams.get("port") + "/" };

createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  const answer = (status, type, body, headers = {}) => { res.writeHead(status, { "content-type": type, ...headers }); res.end(body); };
  if (url.pathname === "/download") return answer(200, "application/octet-stream", "bytes", { "content-disposition": 'attachment; filename="report.bin"' });
  if (url.pathname === "/hold") return;
  if (url.pathname === "/empty") return void res.writeHead(204).end();
  if (url.pathname === "/worker.js") return answer(200, "text/javascript", worker);
  if (url.pathname === "/dot.svg") return answer(200, "image/svg+xml", '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><circle cx="20" cy="20" r="18" fill="teal"/></svg>');
  if (redirects[url.pathname]) return answer(302, "text/plain", "", { location: redirects[url.pathname](url) });
  if (url.pathname === "/auth") return answer(401, "text/html", "<!doctype html><title>Locked · Fixture</title><h1>Sign in first</h1>", { "www-authenticate": 'Basic realm="fixture"' });
  const name = pages[url.pathname];
  if (!name) return answer(404, "text/plain", "Page not found");
  if (url.pathname === "/store" && !/kept=/.test(req.headers.cookie ?? "")) res.setHeader("set-cookie", "kept=yes; Max-Age=86400; Path=/");
  answer(200, "text/html; charset=utf-8", `<!doctype html>${firsts[url.pathname] ? `<script>${firsts[url.pathname]}</script>` : ""}
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${name} · Fixture</title>
<style>:root { color-scheme: light dark; font: 16px/1.5 system-ui; } body { margin: 32px; } nav { display: flex; gap: 16px; }</style>
<h1>${name}</h1><p id="where"></p><p>Asked by <span id="method">${req.method}</span>, cache <span id="cache">${req.headers["cache-control"] ?? ""}</span></p>
<nav><a id="alerts" href="/settings/alerts">Alerts</a><a id="reports" href="/reports?team=fleet#totals">Reports</a>
<a id="popup" target="_blank" href="/settings/alerts?from=popup">New window</a><a id="save" href="/download">Download</a></nav>
<p><input id="field" aria-label="Label"></p><p id="width"></p>${bodies[url.pathname] ?? ""}
<script>
  document.querySelector("#where").textContent = location.pathname + location.search + location.hash;
  const size = () => { document.querySelector("#width").textContent = innerWidth + " × " + innerHeight; };
  size(); addEventListener("resize", size);
</script>`);
}).listen(Number(process.env.PORT), "127.0.0.1");
const parent = process.ppid;
setInterval(() => { if (process.ppid !== parent) process.exit(); }, 500).unref();
