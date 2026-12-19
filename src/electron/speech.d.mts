/** The part of the separately bundled speech.mjs worker used by dictation. */
interface NativeModel {
  begin(options: { timestamps: "none" }, filterSilence: boolean, vad: string): Promise<void>;
  feed(pcm: Float32Array): Promise<{ text: { committed: string; tentative: string } | null }>;
  finish(): Promise<string>;
}

export function loadNativeSpeechModel(
  path: string, signal: AbortSignal, moduleUrl: undefined, acceleration: "auto", vadPath: string,
): Promise<NativeModel>;
