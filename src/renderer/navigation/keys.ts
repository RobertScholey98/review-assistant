// Display names only. KeyboardEvent and aria-keyshortcuts use the standard modifier names.
const mac = typeof navigator !== "undefined" && /Macintosh/.test(navigator.userAgent);
export const modelShortcut = (index: number) => (mac ? "⌘" : "Ctrl+") + (index + 1);
export const sidebarShortcut = mac ? "⌘B" : "Ctrl+B";
export const settingsShortcut = mac ? "⌘," : "Ctrl+,";
export const noteShortcut = mac ? "⌥N" : "Alt+N";
export const noteSpeech = mac ? "Option N" : "Alt N";
export const importShortcut = mac ? "⇧⌘O" : "Ctrl+Shift+O";
export const backShortcut = mac ? "⌥←" : "Alt+←";
export const previousPaneShortcut = mac ? "⇧F6" : "Shift+F6";
export const confirmShortcut = mac ? "⌘Enter" : "Ctrl+Enter";
export const askShortcut = mac ? "⌥Enter" : "Alt+Enter";
export const dictationShortcut = mac ? "⌘⇧D" : "Ctrl+Shift+D";
export const themeShortcut = mac ? "⌥⌘A" : "Ctrl+Alt+A";
export const cycleAppearanceShortcut = mac ? "⇧⌥⌘A" : "Ctrl+Alt+Shift+A";
