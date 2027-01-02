import type { RunTailscale } from "../src/server/tailscale";

/** The name the stand-in machine has in its tailnet. */
export const TAILNET_NAME = "host.example.ts.net";
const NAME = TAILNET_NAME;

export type Serve = { TCP?: Record<string, unknown>; Web?: Record<string, unknown>; AllowFunnel?: Record<string, boolean> };

/** A Tailscale that holds a Serve configuration, records what it was asked, and does what the real one does with our two commands. */
export function fakeTailscale(serve: Serve = {}, first: unknown = { BackendState: "Running", Self: { DNSName: `${NAME}.` }, CertDomains: [NAME] }) {
  const asked: string[] = [];
  let held: Serve = structuredClone(serve);
  let status = first;
  const run: RunTailscale = async (args) => {
    asked.push(args.join(" "));
    if (args[0] === "status") return JSON.stringify(status);
    if (args.join(" ") === "serve status --json") return JSON.stringify(held);
    const on = /^serve --bg --https=(\d+) (http:\/\/127\.0\.0\.1:\d+)$/.exec(args.join(" "));
    if (on) {
      held = {
        ...held,
        TCP: { ...held.TCP, [on[1]!]: { HTTPS: true } },
        Web: { ...held.Web, [`${NAME}:${on[1]}`]: { Handlers: { "/": { Proxy: on[2] } } } },
      };
      return "";
    }
    const off = /^serve --https=(\d+) off$/.exec(args.join(" "));
    if (off) {
      const { [off[1]!]: _tcp, ...tcp } = held.TCP ?? {};
      const { [`${NAME}:${off[1]}`]: _web, ...web } = held.Web ?? {};
      held = { ...held, TCP: tcp, Web: web };
      return "";
    }
    throw new Error(`unexpected: tailscale ${args.join(" ")}`);
  };
  return {
    run, asked, serve: () => held,
    /** Puts another Serve configuration in place, as a user does with the command. */
    setServe: (next: Serve): void => void (held = structuredClone(next)),
    /** Changes what `tailscale status` answers from now on. */
    setStatus: (next: unknown): void => void (status = next),
  };
}

