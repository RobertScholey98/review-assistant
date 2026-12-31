import type { ReactNode } from "react";

/** Placeholder until the key screen is built: it lets everything through. */
export function KeyGate({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
