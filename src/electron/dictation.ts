import { ipcMain, type IpcMainInvokeEvent, type WebContents } from "electron";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { english, SILERO_VAD, speechFile } from "./speechModels";

interface SpeechModel {
  begin(options: { timestamps: "none" }, filterSilence: boolean, vad: string): Promise<void>;
  feed(pcm: Float32Array): Promise<{ text: { committed: string; tentative: string } | null }>;
  finish(): Promise<string>;
}
type Recording = { id: string; controller: AbortController; model?: SpeechModel };

export function registerDictation(contents: WebContents, origin: string, cache: string) {
  const t3 = join(homedir(), ".t3", "userdata", "speech", "models");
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
      status("Checking speech files…");
      const path = await speechFile(english, cache, t3, signal, status);
      const vad = await speechFile(SILERO_VAD, cache, t3, signal, status);
      status("Starting dictation…");
      const engine = await import(pathToFileURL(join(__dirname, "speech.mjs")).href);
      const model: SpeechModel = await engine.loadNativeSpeechModel(path, signal, undefined, "auto", vad);
      await model.begin({ timestamps: "none" }, true, vad);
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
    const { text } = await active.model.feed(pcm);
    return text ? text.committed + text.tentative : "";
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
