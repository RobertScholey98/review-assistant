import type { Brand } from "../types";

/**
 * Who is calling. The desktop app and the CLI on this machine are one client, and each paired device is one more, named
 * by its own ID. The server works the client out from how the caller proved itself, never from a field the caller sent.
 */
export type ClientId = Brand<string, "ClientId">;

export const DESKTOP = "desktop" as ClientId;

/** Where one write came from: the client, and the ID that client gave the write, if it gave one. */
export type Origin = { readonly client: ClientId; readonly operation: string | null };

/** The client a write came from. A caller that said nothing of where it came from is on this machine, so it is the desktop. */
export const clientOf = (origin: Origin | undefined): ClientId => origin?.client ?? DESKTOP;
