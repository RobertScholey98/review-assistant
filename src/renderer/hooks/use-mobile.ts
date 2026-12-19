import * as React from "react"

const MOBILE_BREAKPOINT = 768

export function useIsMobile() {
  const [isMobile, setIsMobile] = React.useState<boolean | undefined>(undefined)

  React.useEffect(() => {
    const mql = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`)
    const onChange = () => {
      setIsMobile(window.innerWidth < MOBILE_BREAKPOINT)
    }
    mql.addEventListener("change", onChange)
    setIsMobile(window.innerWidth < MOBILE_BREAKPOINT)
    return () => mql.removeEventListener("change", onChange)
  }, [])

  return !!isMobile
}

/** Whether the main window, or the one given, is at least `px` wide, following resizes. */
export function useWiderThan(px: number, view: Window = window): boolean {
  const query = `(min-width: ${px}px)`;
  return React.useSyncExternalStore(
    (onChange) => {
      const mql = view.matchMedia(query);
      mql.addEventListener("change", onChange);
      return () => mql.removeEventListener("change", onChange);
    },
    () => view.matchMedia(query).matches,
  );
}

/** A window's width in CSS pixels, following resizes: the main window's, or the one given. */
export function useWindowWidth(view: Window = window): number {
  const follow = React.useCallback((onChange: () => void) => {
    view.addEventListener("resize", onChange);
    return () => view.removeEventListener("resize", onChange);
  }, [view]);
  return React.useSyncExternalStore(follow, () => view.innerWidth);
}
