// Preloaded into the desktop app's main process by a verification script, before the app's own main script runs, so
// the app can run with nobody at the screen. The app asks its questions through `dialog.showMessageBox`, which
// Playwright can neither see nor click, and one that is asked moments after launch would be on the screen before a
// script could reach the app to replace it.
//
//   run.app({ args: ["-r", unattendedApp, root] })    // Electron's own command line preloads a module given with -r
//   NODE_OPTIONS=--require=<this file>                 // for an app that another program starts
//
// What it does:
//   - `dialog.showMessageBox` and `dialog.showErrorBox` show nothing. Each call is recorded, and a question stays open
//     until the script answers it by index or the app's own signal closes it.
//   - Every window lets the mouse through to the screen behind, and the native theme it was made under is recorded.
//   - With REVIEW_VERIFY_STARTS naming a file, the process adds its pid to the file as a line, so a script can count
//     every app that started, one that quit at once because another had the home included.
//
// A script reads `globalThis.unattended` and answers through it with Playwright's `app.evaluate`:
//   { early, questions: [{ message, detail, buttons, cancelId, open, answer, closedBySignal }],
//     errors: [{ title, content }], windows: [{ themeSource, dark }], answer(index, response) }
const Module = require("node:module");

/** Adds one line about this process to the file REVIEW_VERIFY_STARTS names, when it names one. */
function note(what) {
  const file = process.env.REVIEW_VERIFY_STARTS;
  if (!file) return;
  try {
    require("node:fs").appendFileSync(file, `${JSON.stringify({ pid: process.pid, ...what })}\n`);
  } catch {
    // The script counts a missing line as an app that did not start, and fails by that.
  }
}

function install(electron) {
  const { app, dialog } = electron;
  const settle = new WeakMap();
  const state = {
    // Whether this ran before the app's main script was loaded, so that no question can have been asked without it.
    early: !Object.keys(require.cache).some((file) => /[\\/]dist[\\/]electron[\\/]/.test(file)),
    questions: [],
    errors: [],
    windows: [],
    /** Answers the open question at `index` with the button `response`. False when it is no longer open. */
    answer(index, response) {
      const question = state.questions[index];
      if (!question?.open) return false;
      settle.get(question)(response, false);
      return true;
    },
  };
  globalThis.unattended = state;

  // The options come last, after the window the question stands on.
  dialog.showMessageBox = (...args) => {
    const options = args.at(-1) ?? {};
    const question = {
      message: options.message ?? "",
      detail: options.detail ?? "",
      buttons: [...(options.buttons ?? [])],
      cancelId: options.cancelId ?? null,
      open: true,
      answer: null,
      closedBySignal: false,
    };
    state.questions.push(question);
    note({ asked: question.message });
    return new Promise((done) => {
      const close = (response, bySignal) => {
        if (!question.open) return;
        question.open = false;
        question.answer = bySignal ? null : response;
        question.closedBySignal = bySignal;
        done({ response, checkboxChecked: false });
      };
      settle.set(question, close);
      // Electron answers a question its signal closed as if the user had cancelled it.
      const cancel = () => close(options.cancelId ?? 0, true);
      if (options.signal?.aborted) cancel();
      else options.signal?.addEventListener("abort", cancel, { once: true });
    });
  };
  // The real one blocks the main process until somebody clicks.
  dialog.showErrorBox = (title, content) => {
    state.errors.push({ title: String(title), content: String(content) });
    note({ error: `${title}: ${content}` });
  };

  app.on("browser-window-created", (_event, window) => {
    window.setIgnoreMouseEvents(true);
    const { themeSource, shouldUseDarkColors } = electron.nativeTheme;
    state.windows.push({ themeSource, dark: shouldUseDarkColors });
  });
}

// NODE_OPTIONS reaches every Node the app's launcher starts. Only an Electron main process has questions to ask, and a
// plain Node that asked for the electron package would get the path of its binary, or start a download of it.
if (process.versions.electron !== undefined && process.type === "browser" && globalThis.unattended === undefined) {
  note({ started: true });
  const isElectron = (loaded) => typeof loaded === "object" && loaded !== null && typeof loaded.dialog === "object";
  // Electron's own -r preloads once its modules can be asked for. A module that NODE_OPTIONS preloads runs before
  // that, so there it waits for the first time anything loads electron, which the app's main script does before any
  // line of its own.
  let electron = null;
  try {
    electron = require("electron");
  } catch {
    // Too soon to ask.
  }
  if (isElectron(electron)) install(electron);
  else {
    const load = Module._load;
    Module._load = function (request, ...rest) {
      const loaded = load.call(this, request, ...rest);
      if (globalThis.unattended === undefined && /^electron(\/main)?$/.test(request) && isElectron(loaded)) install(loaded);
      return loaded;
    };
  }
}
