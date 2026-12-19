import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { speechFile } from "../src/electron/speechModels";
import { disposeTemps, tempDir } from "./helpers";

const bytes = Buffer.from("model data");
const model = {
  id: "sample/speech", revision: "pinned", filename: "test.gguf", size: bytes.length,
  sha256: createHash("sha256").update(bytes).digest("hex"),
};
function setup() {
  const local = tempDir("ra-speech-");
  const t3 = tempDir("ra-shared-");
  const request = vi.fn(async () => new Response(bytes));
  vi.stubGlobal("fetch", request);
  const status = vi.fn();
  const controller = new AbortController();
  const load = () => speechFile(model, "English dictation", local, t3, controller.signal, status);
  return { local, t3, request, load, controller, status };
}
afterEach(() => {
  vi.unstubAllGlobals();
  disposeTemps();
});

describe("on-demand local dictation", () => {
  it("uses a verified T3 model without downloading or changing it", async () => {
    const { t3, local, request, load } = setup();
    const shared = join(t3, model.filename);
    writeFileSync(shared, bytes);
    expect(await load()).toBe(shared);
    expect(request).not.toHaveBeenCalled();
    expect(readdirSync(local)).toEqual([]);
  });
  it("installs only once from the pinned revision and repairs a corrupt cache without modifying T3", async () => {
    const { t3, local, request, load, status } = setup();
    const invalid = Buffer.alloc(bytes.length);
    writeFileSync(join(t3, model.filename), invalid);
    const target = await load();
    expect(target).toBe(join(local, model.filename));
    expect(request).toHaveBeenCalledWith("https://huggingface.co/sample/speech/resolve/pinned/test.gguf", expect.anything());
    expect(status).toHaveBeenCalledWith("Verifying download…");
    expect(await load()).toBe(target);
    expect(request).toHaveBeenCalledTimes(1);
    writeFileSync(target, invalid);
    await load();
    expect(request).toHaveBeenCalledTimes(2);
    expect(readFileSync(target)).toEqual(bytes);
    expect(readFileSync(join(t3, model.filename))).toEqual(invalid);
  });
  it("discards a bad download and lets the user retry", async () => {
    const { local, request, load } = setup();
    request.mockResolvedValueOnce(new Response(Buffer.alloc(bytes.length)));
    await expect(load()).rejects.toThrow(/checksum/);
    expect(readdirSync(local)).toEqual([]);
    expect(await load()).toBe(join(local, model.filename));
  });
  it("aborts installation without leaving any partial file", async () => {
    const { local, request, load, controller } = setup();
    request.mockImplementationOnce(async () => {
      controller.abort();
      return new Response(bytes);
    });
    await expect(load()).rejects.toThrow();
    expect(readdirSync(local)).toEqual([]);
  });
});
