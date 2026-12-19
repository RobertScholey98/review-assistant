import { ipcMain, type IpcMainInvokeEvent, type WebContents } from "electron";
import { startSpeech, type SpeechSession } from "./speechRuntime";

type Recording = { id: string; controller: AbortController; model?: SpeechSession };

export function registerDictation(contents: WebContents, origin: string, cache: string) {
  let active: Recording | undefined;
  function check(event: IpcMainInvokeEvent, id: string) {
    if (event.sender !== contents || event.senderFrame !== contents.mainFrame ||
        new URL(contents.getURL()).origin !== origin || typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id)) {
      throw new Error("Invalid dictation request.");
    }
  }
  function stop() {
    active?.controller.abort(); // Stops any download and kills the isolated native worker, even mid-decode.
    active = undefined;
  }
  ipcMain.handle("dictation:start", async (event, id: string) => {
    check(event, id);
    stop();
    const session: Recording = { id, controller: new AbortController() };
    active = session;
    const { signal } = session.controller;
    const status = (label: string) => {
      signal.throwIfAborted();
      contents.send("dictation:progress", id, label);
    };
    try {
      const model = await startSpeech(cache, signal, status);
      signal.throwIfAborted();
      session.model = model;
    } catch (error) {
      if (active === session) stop();
      throw error;
    }
  });
  ipcMain.handle("dictation:feed", async (event, id: string, pcm: Float32Array) => {
    check(event, id);
    if (active?.id !== id || !active.model || !(pcm instanceof Float32Array) || pcm.length > 16000) throw new Error("Invalid audio frame.");
    return active.model.feed(pcm);
  });
  ipcMain.handle("dictation:finish", async (event, id: string) => {
    check(event, id);
    if (active?.id !== id || !active.model) throw new Error("Dictation has ended.");
    try { return await active.model.finish(); }
    finally { if (active?.id === id) stop(); }
  });
  ipcMain.handle("dictation:cancel", (event, id: string) => {
    check(event, id);
    if (active?.id === id) stop();
  });
  contents.on("did-start-navigation", details => {
    if (details.isMainFrame && !details.isSameDocument) stop();
  });
  contents.on("render-process-gone", stop);
  contents.once("destroyed", () => {
    stop();
    for (const name of ["start", "feed", "finish", "cancel"]) ipcMain.removeHandler("dictation:" + name);
  });
  return () => !!active?.model;
}
