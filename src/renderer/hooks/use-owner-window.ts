import { createContext, useContext, useRef } from "react"
import { mainWindow, useAppWindows, working, type AppWindow } from "../panes/windows"

/**
 * The window the component is drawn in. Every pane is rendered by the main window's page, so nothing can ask the global
 * `window` or `document` where it is. A part of a pane drawn into another, such as a comment box over the Diff, is given
 * the window of the pane it stands in.
 */
const OwnerWindow = createContext<AppWindow>(mainWindow)

const useOwnerWindow = (): AppWindow => useContext(OwnerWindow)

/** Where a menu, tooltip or dialog opens: over the window of whatever asked for it. The main window's is the kit's default. */
function usePopupContainer(): HTMLElement | undefined {
  const owner = useOwnerWindow()
  return owner === mainWindow ? undefined : owner.document.body
}

/**
 * The window something opens over when more than one could ask for it: the one being worked in as it was. If that window
 * closes the rest of it is done in the main one.
 */
function useAskedIn(asked: boolean): AppWindow {
  const windows = useAppWindows()
  const at = useRef(mainWindow)
  const was = useRef(false)
  if (asked && !was.current) at.current = working()
  was.current = asked
  return windows.includes(at.current) ? at.current : mainWindow
}

export { OwnerWindow, useAskedIn, useOwnerWindow, usePopupContainer }
