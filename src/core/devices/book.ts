import type { DatabaseSync, StatementSync } from "node:sqlite";
import type { ClientId } from "../sync/client";
import { CAPABILITIES, type Capability, type DevicePlatform } from "./protocol";

/** One paired phone, as its row holds it. */
export type DeviceRow = {
  /** Also the device's `ClientId`: who a write, a decision or a reading position came from. */
  readonly id: ClientId;
  readonly name: string;
  readonly platform: DevicePlatform;
  readonly publicKey: string;
  /** The Tailscale login the pairing request arrived with. */
  readonly login: string;
  readonly capabilities: readonly Capability[];
  readonly pushToken: string | null;
  readonly pairedAt: string;
  readonly lastSeenAt: string | null;
  readonly revokedAt: string | null;
};

/** Whether phone access is on, and the `Host` a request from the tailnet carries: the machine's tailnet name and port. */
export type DeviceAccess = { readonly enabled: boolean; readonly host: string | null };

const capabilitiesOf = (json: string): Capability[] => {
  try {
    const held: unknown = JSON.parse(json);
    // A row that can't be read grants nothing.
    return Array.isArray(held) ? CAPABILITIES.filter((capability) => held.includes(capability)) : [];
  } catch {
    return [];
  }
};

/** The SQL for `device` and `device_access`, on the store's connection. */
export class DeviceBook {
  readonly #db: DatabaseSync;
  readonly #statements = new Map<string, StatementSync>();

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  /** Prepared on first use. The store makes this book before `migrate` has made the tables. */
  #sql(text: string): StatementSync {
    let cached = this.#statements.get(text);
    if (!cached) this.#statements.set(text, (cached = this.#db.prepare(text)));
    return cached;
  }

  #row(row: Record<string, unknown>): DeviceRow {
    return {
      id: String(row.id) as ClientId,
      name: String(row.name),
      platform: String(row.platform) as DevicePlatform,
      publicKey: String(row.public_key),
      login: String(row.login),
      capabilities: capabilitiesOf(String(row.capabilities)),
      pushToken: row.push_token == null ? null : String(row.push_token),
      pairedAt: String(row.paired_at),
      lastSeenAt: row.last_seen_at == null ? null : String(row.last_seen_at),
      revokedAt: row.revoked_at == null ? null : String(row.revoked_at),
    };
  }

  /** Every device that was ever paired, the newest pairing first. */
  all(): DeviceRow[] {
    return this.#sql("SELECT * FROM device ORDER BY paired_at DESC, id").all().map((row) => this.#row(row));
  }

  find(id: string): DeviceRow | null {
    const row = this.#sql("SELECT * FROM device WHERE id=?").get(id);
    return row ? this.#row(row) : null;
  }

  /** Whether this key was ever paired, revoked or not. */
  knowsKey(publicKey: string): boolean {
    return this.#sql("SELECT 1 FROM device WHERE public_key=?").get(publicKey) !== undefined;
  }

  /** How many devices are paired and not revoked. */
  paired(): number {
    return Number(this.#sql("SELECT count(*) AS n FROM device WHERE revoked_at IS NULL").get()!.n);
  }

  add(device: Pick<DeviceRow, "id" | "name" | "platform" | "publicKey" | "login" | "capabilities" | "pairedAt">): void {
    this.#sql("INSERT INTO device(id,name,platform,public_key,login,capabilities,paired_at) VALUES (?,?,?,?,?,?,?)")
      .run(device.id, device.name, device.platform, device.publicKey, device.login, JSON.stringify(device.capabilities), device.pairedAt);
  }

  seen(id: string, at: string): void {
    this.#sql("UPDATE device SET last_seen_at=? WHERE id=? AND revoked_at IS NULL").run(at, id);
  }

  /** Stores where Apple or Google reach the device, or forgets it. A revoked device keeps none. */
  setPushToken(id: string, token: string | null): void {
    this.#sql("UPDATE device SET push_token=? WHERE id=? AND revoked_at IS NULL").run(token, id);
  }

  /** Revokes a device and forgets its push token. False when it is not paired, or was revoked already. */
  revoke(id: string, at: string): boolean {
    return Number(this.#sql("UPDATE device SET revoked_at=?,push_token=NULL WHERE id=? AND revoked_at IS NULL").run(at, id).changes) > 0;
  }

  /** What to call a client that is a device, or null when it is none. A revoked device keeps its name. */
  name(client: ClientId): string | null {
    const row = this.#sql("SELECT name FROM device WHERE id=?").get(client);
    return row ? String(row.name) : null;
  }

  access(): DeviceAccess {
    const row = this.#sql("SELECT enabled, host FROM device_access WHERE only_row=1").get();
    return row ? { enabled: Number(row.enabled) === 1, host: row.host == null ? null : String(row.host) } : { enabled: false, host: null };
  }

  setAccess(access: DeviceAccess): void {
    this.#sql("INSERT INTO device_access(only_row,enabled,host) VALUES (1,?,?) ON CONFLICT(only_row) DO UPDATE SET enabled=excluded.enabled,host=excluded.host")
      .run(access.enabled ? 1 : 0, access.host);
  }
}
