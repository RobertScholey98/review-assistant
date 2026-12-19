import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadNativeSpeechModel } from "../../dist/electron/speech.mjs";

const main = readFileSync(new URL("../../dist/electron/main.cjs", import.meta.url), "utf8");
assert.match(main, /import\(["']\.\/speech\.mjs["']\)/, "The desktop must load the adjacent worker on demand");

const decoder = new URL("./speech-fixture.mjs", import.meta.url).href;
const controller = new AbortController();
const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
const model = await loadNativeSpeechModel("english.gguf", signal, decoder, "auto", "vad.gguf");
try {
  await model.begin({ timestamps: "none" }, true, "vad.gguf");
  const preview = await model.feed(new Float32Array(512 * 30).fill(0.1));
  assert.equal(preview.text, null);
  assert.equal(await model.finish(), "Test speech");
} finally {
  controller.abort();
  await model.dispose();
}
console.log("Built speech worker passed with synthetic audio");
