import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import catalog from "../../runtime/apps/server/src/speech/catalog.json";
import { SILERO_VAD } from "../../runtime/apps/server/src/speech/silero";

type Model = Pick<typeof SILERO_VAD, "id" | "filename" | "revision" | "sha256" | "size">;
export const english = catalog.models.find(m => m.id === "handy-computer/parakeet-unified-en-0.6b-gguf")!;
export { SILERO_VAD };

// Only the desktop process chooses the model, source and destination. Never modify a T3 installation.
const verified = new Map<string, string>();
async function valid(path: string, model: Model, signal: AbortSignal) {
  const info = await stat(path).catch(() => undefined);
  if (!info?.isFile() || info.size !== model.size) return false;
  const key = [model.sha256, info.ino, info.ctimeMs, info.mtimeMs].join("/");
  if (verified.get(path) === key) return true;
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path, { signal, highWaterMark: 1024 * 1024 })) hash.update(chunk);
  if (hash.digest("hex") !== model.sha256) return false;
  verified.set(path, key);
  return true;
}

export async function speechFile(model: Model, directory: string, t3: string, signal: AbortSignal, status: (s: string) => void) {
  const target = join(directory, model.filename);
  const shared = join(t3, model.filename);
  signal.throwIfAborted();
  if (await valid(target, model, signal)) return target;
  if (await valid(shared, model, signal).catch(() => false)) return shared;
  signal.throwIfAborted();
  const label = "Downloading " + (model.id === SILERO_VAD.id ? "voice detection" : "English dictation");
  const total = Math.ceil(model.size / 1e6);
  status(`${label} · 0 of ${total} MB`);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temp = target + "." + randomUUID() + ".part";
  try {
    const response = await fetch(`https://huggingface.co/${model.id}/resolve/${model.revision}/${model.filename}`, { signal });
    if (!response.ok || !response.body) throw new Error("Download failed");
    const file = await open(temp, "wx", 0o600);
    try {
      let size = 0, percent = 0;
      for await (const chunk of response.body) {
        signal.throwIfAborted();
        size += chunk.length;
        if (size > model.size) throw new Error("Invalid model length");
        await file.writeFile(chunk);
        if (Math.floor(size * 100 / model.size) > percent) {
          percent = Math.floor(size * 100 / model.size);
          status(`${label} · ${Math.floor(size / 1e6)} of ${total} MB`);
        }
      }
    } finally { await file.close(); }
    status("Verifying download…");
    if (!await valid(temp, model, signal)) throw new Error("Invalid model checksum");
    signal.throwIfAborted();
    await rename(temp, target);
    return target;
  } finally {
    verified.delete(temp);
    await rm(temp, { force: true });
  }
}
