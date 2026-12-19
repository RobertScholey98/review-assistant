import { homedir } from "node:os";
import { join } from "node:path";
import catalog from "../../runtime/apps/server/src/speech/catalog.json";
import { SILERO_VAD } from "../../runtime/apps/server/src/speech/silero";
import { speechFile } from "./speechModels";

const english = catalog.models.find(model => model.id === "handy-computer/parakeet-unified-en-0.6b-gguf");

export interface SpeechSession {
  feed(pcm: Float32Array): Promise<string>;
  finish(): Promise<string>;
}

/** Load the separate worker on demand. The caller owns its lifetime through
 * the signal and must abort on failure, cancellation or completion. */
export async function startSpeech(cache: string, signal: AbortSignal, status: (label: string) => void): Promise<SpeechSession> {
  signal.throwIfAborted();
  if (!english) throw new Error("The bundled speech catalog is missing the English dictation model.");
  const shared = join(homedir(), ".t3", "userdata", "speech", "models");
  status("Checking speech files…");
  const path = await speechFile(english, "English dictation", cache, shared, signal, status);
  const vad = await speechFile(SILERO_VAD, "voice detection", cache, shared, signal, status);
  status("Starting dictation…");
  const engine = await import("./speech.mjs");
  signal.throwIfAborted();
  const model = await engine.loadNativeSpeechModel(path, signal, undefined, "auto", vad);
  signal.throwIfAborted();
  await model.begin({ timestamps: "none" }, true, vad);
  signal.throwIfAborted();
  return {
    async feed(pcm) {
      const { text } = await model.feed(pcm);
      return text ? text.committed + text.tentative : "";
    },
    finish: () => model.finish(),
  };
}
