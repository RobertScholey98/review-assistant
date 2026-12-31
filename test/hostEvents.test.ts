import { copyFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { local } from "../src/core/http/local";
import type { ReadingPlace, ReadingPosition } from "../src/core/sync/place";
import type { NewReviewResult, Result, ReviewId } from "../src/core/types";
import { dbFile } from "../src/server/appData";
import { localSignature } from "../src/server/authoring";
import { closeStreams, openStream } from "./eventStreamHarness";
import { disposeTemps, makeReviewedRepo, tempDir, until } from "./helpers";
import { buildHost, ended, endHosts, found, named, signed, startHost } from "./hostHarness";

beforeAll(() => void buildHost(), 120_000);
afterEach(async () => {
  await closeStreams();
  await endHosts();
});
afterAll(disposeTemps);

const epochOf = (id: string | null) => id!.slice(0, id!.lastIndexOf("."));
const seqOf = (id: string | null) => Number(id!.slice(id!.lastIndexOf(".") + 1));
const line = (n: number): ReadingPlace => ({ kind: "file", path: "src/app.ts", line: n, item: null });

/** A host started on `home`, and what a client on this machine does with it. */
async function running(home: string) {
  const host = startHost(home);
  const api = await found(host);
  const attached = await signed(home, api.port, local.attach(named(api)));
  if (!attached.ok) throw new Error(`attach: ${attached.error.message}`);
  const url = `http://127.0.0.1:${api.port}`;
  const { uiToken } = attached.data;
  const asked = async <T>(res: Response): Promise<T> => {
    const result = (await res.json()) as Result<T>;
    if (!result.ok) throw new Error(result.error.message);
    return result.data;
  };
  return {
    host,
    listen: (lastId?: string) => openStream(url, uiToken, lastId),
    /** A review made as the `review` command makes one, with no agent session. */
    async newReview(): Promise<ReviewId> {
      const path = "/v1/agent/reviews";
      const body = { title: "Feature work", base: "main", tip: "feature", thread: null, path: makeReviewedRepo().root };
      const headers = { authorization: `Bearer ${api.agentToken}`, "content-type": "application/json", "x-review-grant": localSignature(home, path, body) };
      return (await asked<NewReviewResult>(await fetch(url + path, { method: "POST", headers, body: JSON.stringify(body) }))).review.id;
    },
    async savePosition(id: ReviewId, place: ReadingPlace): Promise<ReadingPosition[]> {
      const headers = { authorization: `Bearer ${uiToken}`, "content-type": "application/json" };
      return asked(await fetch(`${url}/v1/ui/reviews/${id}/positions`, { method: "POST", headers, body: JSON.stringify(place) }));
    },
    async positions(id: ReviewId): Promise<ReadingPosition[]> {
      return asked(await fetch(`${url}/v1/ui/reviews/${id}/positions`, { headers: { authorization: `Bearer ${uiToken}` } }));
    },
    async stop(): Promise<void> {
      expect(await signed(home, api.port, local.shutdown(named(api)))).toEqual({ ok: true, data: { stopping: true } });
      expect(await ended(host)).toBe(0);
    },
  };
}

it("tells a client that comes back after the host was killed to read everything again", async () => {
  const home = tempDir("review-host-");
  const first = await running(home);
  const stream = await first.listen();
  const id = await first.newReview();
  await first.savePosition(id, line(1));
  // The position is the last thing the host did, so its event is the last one the client hears.
  await until(() => stream.events().at(-1)?.event === "position", "the position's event");
  const held = stream.lastId()!;
  first.host.child.kill("SIGKILL");
  expect(await ended(first.host)).toBe("SIGKILL");

  const second = await running(home);
  const back = await second.listen(held);
  const [reset] = await back.next(1);
  expect(reset).toMatchObject({ event: "reset", data: {} });
  expect(back.heard()).toBe(`: connected\n\nid: ${reset!.id}\nevent: reset\ndata: {}\n\n`);
  expect(epochOf(reset!.id)).not.toBe(epochOf(held));
  // What the killed host had committed is there to be read again, and no number is given a second time.
  expect((await second.positions(id)).map((p) => p.place)).toEqual([line(1)]);
  expect(seqOf(reset!.id)).toBeGreaterThanOrEqual(seqOf(held));
  await back.close();

  // The ID that came with the reset is good from here on.
  const again = await second.listen(reset!.id!);
  expect(again.heard()).toBe(": connected\n\n");
  await second.savePosition(id, line(2));
  expect(await again.next(1)).toEqual([{ id: `${epochOf(reset!.id)}.${seqOf(reset!.id) + 1}`, event: "position", data: { review: id } }]);
}, 60_000);

it("tells a client that comes back to an older copy of the database to read everything again", async () => {
  const home = tempDir("review-host-");
  const first = await running(home);
  const id = await first.newReview();
  await first.stop();
  // The database as it was then, whole, whatever the host left in its write-ahead log.
  const older = join(tempDir("review-copy-"), "review.db");
  const reader = new DatabaseSync(dbFile(home), { readOnly: true });
  reader.prepare("VACUUM INTO ?").run(older);
  reader.close();

  const second = await running(home);
  const stream = await second.listen();
  await second.savePosition(id, line(1));
  await second.savePosition(id, line(2));
  await stream.next(2);
  const held = stream.lastId()!;
  await stream.close();
  await second.stop();

  for (const suffix of ["", "-wal", "-shm"]) rmSync(dbFile(home) + suffix, { force: true });
  copyFileSync(older, dbFile(home));
  const third = await running(home);
  const back = await third.listen(held);
  const [reset] = await back.next(1);
  expect(reset).toMatchObject({ event: "reset", data: {} });
  expect(epochOf(reset!.id)).not.toBe(epochOf(held));
  // The client believed in two positions that this database never held.
  expect(await third.positions(id)).toEqual([]);
}, 90_000);
