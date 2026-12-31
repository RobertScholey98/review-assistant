import { fetch } from "expo/fetch";
import { authHeaders, getSettings } from "../settings";
import type { DiffFixture } from "./rows.ts";

export type Encoding = "identity" | "gzip" | "br";
export const ENCODINGS: readonly Encoding[] = ["identity", "gzip", "br"];

export const asEncoding = (value: string | undefined): Encoding | undefined =>
  ENCODINGS.find((encoding) => encoding === value);

/** One download of the diff. Every time is in milliseconds from the moment the request was sent. */
export type FetchTiming = {
  /** What was asked for. "auto" leaves the choice to the server, which reads the platform's own Accept-Encoding. */
  readonly asked: Encoding | "auto";
  /** What the server says it sent. */
  readonly sent: string | null;
  readonly headersMs: number;
  readonly bodyMs: number;
  readonly parsedMs: number;
  readonly wireBytes: number | null;
  readonly rawBytes: number | null;
  /** Characters in the decoded body, to check against the raw bytes. */
  readonly characters: number;
};

const round = (value: number): number => Math.round(value * 10) / 10;

const count = (value: string | null): number | null => {
  const parsed = value === null ? Number.NaN : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

/**
 * Download and parse the diff, timing each step. `sentAt` is on the `performance.now()` clock, so the caller can go on
 * timing from the same start.
 */
export async function fetchDiff(encoding?: Encoding): Promise<{ fixture: DiffFixture; timing: FetchTiming; sentAt: number }> {
  // Read when called and not when the screen rendered: a link's `server` and `token` are applied by the layout just
  // after this screen mounts.
  const settings = getSettings();
  const url = `${settings.baseUrl}/diff${encoding ? `?encoding=${encoding}` : ""}`;

  const sentAt = performance.now();
  const response = await fetch(url, { headers: authHeaders(settings) });
  const headersMs = performance.now() - sentAt;
  if (!response.ok) throw new Error(`GET /diff answered ${response.status}.`);

  const text = await response.text();
  const bodyMs = performance.now() - sentAt;

  const fixture = JSON.parse(text) as DiffFixture;
  const parsedMs = performance.now() - sentAt;
  if (!Array.isArray(fixture.changes)) throw new Error("The diff has no list of changes.");

  return {
    fixture,
    sentAt,
    timing: {
      asked: encoding ?? "auto",
      sent: response.headers.get("x-spike-encoding"),
      headersMs: round(headersMs),
      bodyMs: round(bodyMs),
      parsedMs: round(parsedMs),
      wireBytes: count(response.headers.get("x-spike-wire-bytes")),
      rawBytes: count(response.headers.get("x-spike-raw-bytes")),
      characters: text.length,
    },
  };
}
