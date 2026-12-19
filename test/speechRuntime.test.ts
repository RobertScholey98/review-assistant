import { join } from "node:path";
import { homedir } from "node:os";
import { beforeEach, expect, it, vi } from "vitest";
import { startSpeech } from "../src/electron/speechRuntime";
import { speechFile } from "../src/electron/speechModels";

const engine = vi.hoisted(() => ({
  loadNativeSpeechModel: vi.fn(),
  begin: vi.fn(),
  feed: vi.fn(),
  finish: vi.fn(),
}));
// Mock the Vite module ID. Only packaged builds have a real sibling worker.
vi.mock("/src/electron/speech.mjs", () => engine);
vi.mock("../src/electron/speechModels", () => ({ speechFile: vi.fn() }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(speechFile).mockResolvedValueOnce("english.gguf").mockResolvedValueOnce("vad.gguf");
  engine.loadNativeSpeechModel.mockResolvedValue(engine);
});

it("uses the pinned speech models and translates the native stream into dictation text", async () => {
  const { signal } = new AbortController();
  const status = vi.fn();
  const session = await startSpeech("cache", signal, status);
  const shared = join(homedir(), ".t3", "userdata", "speech", "models");
  expect(speechFile).toHaveBeenNthCalledWith(1, expect.objectContaining({ id: "handy-computer/parakeet-unified-en-0.6b-gguf" }),
    "English dictation", "cache", shared, signal, status);
  expect(speechFile).toHaveBeenNthCalledWith(2, expect.objectContaining({ id: "handy-computer/silero-vad-v6.2-gguf" }),
    "voice detection", "cache", shared, signal, status);
  expect(status.mock.calls.flat()).toEqual(["Checking speech files…", "Starting dictation…"]);
  expect(engine.loadNativeSpeechModel).toHaveBeenCalledExactlyOnceWith("english.gguf", signal, undefined, "auto", "vad.gguf");
  expect(engine.begin).toHaveBeenCalledExactlyOnceWith({ timestamps: "none" }, true, "vad.gguf");
  engine.feed.mockResolvedValueOnce({ text: null }).mockResolvedValueOnce({ text: { committed: "one ", tentative: "two" } });
  const pcm = new Float32Array([0.1, 0.2]);
  expect(await session.feed(pcm)).toBe("");
  expect(await session.feed(pcm)).toBe("one two");
  expect(engine.feed).toHaveBeenCalledWith(pcm);
  engine.finish.mockResolvedValueOnce("One two.");
  expect(await session.finish()).toBe("One two.");
});

it("does no work for an already cancelled recording", async () => {
  await expect(startSpeech("cache", AbortSignal.abort(), vi.fn())).rejects.toMatchObject({ name: "AbortError" });
  expect(speechFile).not.toHaveBeenCalled();
  expect(engine.loadNativeSpeechModel).not.toHaveBeenCalled();
});

it("does not begin streaming if the user cancels while the native model is loading", async () => {
  const controller = new AbortController();
  engine.loadNativeSpeechModel.mockImplementationOnce(async () => {
    controller.abort();
    return engine;
  });
  await expect(startSpeech("cache", controller.signal, vi.fn())).rejects.toMatchObject({ name: "AbortError" });
  expect(engine.begin).not.toHaveBeenCalled();
});
