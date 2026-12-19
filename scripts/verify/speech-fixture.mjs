// One block of speech, with the voice detector and decoder running in the worker child.
let frames = 0;
export const TranscribeModel = {
  async load(path) {
    if (path === "vad.gguf") return {
      vadInfo: { sampleRate: 16000, frameSamples: 512 },
      createVadSession: () => ({
        streamReset() { frames = 0; },
        streamFeed(pcm) {
          frames = pcm.length / 512;
          return { firstFrame: 0, probs: new Array(frames).fill(1) };
        },
        streamFlush: () => ({ firstFrame: frames, probs: [] }),
        dispose() {},
      }),
      dispose() {},
    };
    return {
      backend: "cpu",
      capabilities: { languages: ["en"], supportsStreaming: false, supportsTranslate: false },
      supports: () => false,
      createSession: () => ({
        async run(pcm, options) {
          if (!frames || !pcm.length || options.timestamps !== "none") throw new Error("Unexpected speech input");
          return { text: "Test speech" };
        },
        dispose() {},
      }),
      dispose() {},
    };
  },
};
