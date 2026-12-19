import { createContext, useContext, useState, type ReactNode } from "react";

type Render = (close: () => void) => ReactNode;
const Margin = createContext<((render: Render) => void) | null>(null);

/** A side panel or window resize can replace the entire rail with markers.
 * Own its open dialog on the article so losing a card never closes it. */
export function MarginDialogs({ children }: { children: ReactNode }) {
  const [active, setActive] = useState<Render | null>(null);
  return (
    <Margin.Provider value={render => setActive(() => render)}>
      {children}
      {active?.(() => setActive(null))}
    </Margin.Provider>
  );
}

/** Keep the ordinary local dialog in Messages and in nested cards. */
export function useCardDialog(render: Render) {
  const show = useContext(Margin);
  const [open, setOpen] = useState(false);
  return {
    show: () => show ? show(render) : setOpen(true),
    dialog: open ? render(() => setOpen(false)) : null,
  };
}
