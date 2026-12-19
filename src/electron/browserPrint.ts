import type { WebContents } from "electron";

const BINDING = "reviewPrintAsked";
const NOTICE_GAP_MS = 1000;
const REATTACH_MS = 100;

/**
 * Runs before any script of every document of the page, in the page's own world. It takes the binding away from the page
 * and keeps it, with the builtins it needs, so nothing the page changes later brings the native dialog back.
 * `document.execCommand("print")` is the same dialog by its older name.
 */
const OVERRIDE = `(() => {
  const tell = globalThis.${BINDING};
  if (typeof tell !== "function") return;
  delete globalThis.${BINDING};
  const apply = Reflect.apply, lower = String.prototype.toLowerCase, run = Document.prototype.execCommand;
  const own = (on, name, value) => Object.defineProperty(on, name, { value, writable: true, enumerable: true, configurable: true });
  own(window, "print", { print() { tell(""); } }.print);
  own(Document.prototype, "execCommand", { execCommand(command, ui, text) {
    const name = \`\${command}\`;
    if (apply(lower, name, []) === "print") { tell(""); return true; }
    return apply(run, this, [name, ui, text]);
  } }.execCommand);
})()`;

/**
 * Printing is off in the pane: the native dialog holds the page, and the window with it, until someone answers. Electron
 * has no switch for it and the guest gets no preload, so the page's print functions are replaced over the DevTools
 * protocol. A frame from another site, or a sandboxed one allowed dialogs, runs in its own process, which this does not
 * reach, so such a frame can still print.
 *
 * Runtime is what carries the call back and Page is what runs the script. Debugger stays off, so a page's `debugger`
 * statement never pauses it.
 */
export function refusePrinting(guest: WebContents, notice: () => void): void {
  // Held for as long as the guest lives: an attached debugger that is collected takes the process down
  // (electron/electron#53376).
  const protocol = guest.debugger;
  let told = 0;
  let releasing = false;
  const send = (method: string, params?: object) => protocol.sendCommand(method, params).catch(() => undefined);
  const attach = () => {
    if (guest.isDestroyed() || guest.isCrashed() || protocol.isAttached()) return;
    try {
      protocol.attach("1.3");
    } catch (e) {
      console.error("the browser pane can't turn printing off in a page: " + (e instanceof Error ? e.message : String(e)));
      return;
    }
    void send("Page.enable");
    void send("Runtime.enable");
    void send("Runtime.addBinding", { name: BINDING });
    void send("Page.addScriptToEvaluateOnNewDocument", { source: OVERRIDE, runImmediately: true });
  };
  protocol.on("message", (_event, method) => {
    if (method === "Runtime.bindingCalled") {
      // The page may call print in a loop, and what it passes means nothing here.
      const now = Date.now();
      if (now - told < NOTICE_GAP_MS) return;
      told = now;
      notice();
    } else if ((method === "Runtime.consoleAPICalled" || method === "Runtime.exceptionThrown") && !releasing) {
      // Runtime keeps every object a page logs alive for a console that isn't there, so they are let go.
      releasing = true;
      void send("Runtime.releaseObjectGroup", { objectGroup: "console" }).then(() => { releasing = false; });
    }
  });
  // Chromium says the same when the page closes, where the guest is gone by the time this runs.
  protocol.on("detach", () => { setTimeout(attach, REATTACH_MS); });
  guest.once("destroyed", () => { protocol.removeAllListeners(); });
  attach();
}
