import type { DeviceCommand, DevicesView } from "../../core/devices/types";
import type { Result } from "../../core/types";

/** The two things the window asks the host about phone access. docs/v2/devices.md. */
export type PhoneHost = {
  devices(): Promise<Result<DevicesView>>;
  deviceCommand(command: DeviceCommand): Promise<Result<DevicesView>>;
};

export type PhoneState = {
  /** Phone access as the host last said it stands. Null before its first answer, and while nobody looks. */
  readonly view: DevicesView | null;
  /** What the host is being asked to do now. One thing is asked at a time. */
  readonly busy: DeviceCommand["kind"] | null;
  /** What the host last refused, in its own words, which are written for the user. `read` is the view itself. */
  readonly refusal: { readonly asked: DeviceCommand["kind"] | "read"; readonly message: string } | null;
};

/** Before the host has said anything. */
export const NOTHING: PhoneState = { view: null, busy: null, refusal: null };

/**
 * What the window knows of phone access, for Settings to show. It reads the host when someone starts to look, and
 * again each time it `heard` that phone access may have changed, which is the host's `devices` event. It never reads
 * on a timer.
 *
 * A view can hold a pairing link, which holds a single-use secret. So the view is dropped once nobody looks, and
 * nothing here logs a view or puts one in an error.
 */
export function phoneAccess(host: PhoneHost) {
  let state = NOTHING;
  let watchers = 0;
  let reading = false;
  /** Something was heard while a read was on its way, so what that read answers may be from before it. */
  let again = false;
  /** How many commands the host has done. A read asked before one was done is not shown after it. */
  let done = 0;
  const listeners = new Set<() => void>();
  const set = (patch: Partial<PhoneState>): void => {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener();
  };

  async function load(): Promise<void> {
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    try {
      do {
        again = false;
        const before = done;
        const result = await host.devices();
        if (watchers === 0) return;
        if (before !== done) again = true;
        else if (result.ok) set({ view: result.data, refusal: state.refusal?.asked === "read" ? null : state.refusal });
        // A later read that fails leaves what is shown. The stream's reader has everything read again after it.
        else if (state.view === null) set({ refusal: { asked: "read", message: result.error.message } });
      } while (again);
    } finally {
      reading = false;
    }
  }

  return {
    read: (): PhoneState => state,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** Someone looks at phone access from now until they call what this returns. */
    watch(): () => void {
      watchers += 1;
      void load();
      let left = false;
      return () => {
        if (left) return;
        left = true;
        watchers -= 1;
        if (watchers === 0) set({ view: null, refusal: null });
      };
    },
    /** Phone access may have changed. */
    heard(): void {
      if (watchers > 0) void load();
    },
    /** Asks the host for one thing, and answers whether it did it. A refusal is kept for whoever looks. */
    async send(command: DeviceCommand): Promise<boolean> {
      if (state.busy !== null) return false;
      set({ busy: command.kind, refusal: null });
      const result = await host.deviceCommand(command);
      if (result.ok) done += 1;
      if (watchers === 0) set({ busy: null });
      else if (result.ok) set({ view: result.data, busy: null });
      else set({ busy: null, refusal: { asked: command.kind, message: result.error.message } });
      return result.ok;
    },
  };
}

export type PhoneAccess = ReturnType<typeof phoneAccess>;
