import { createRoot } from "react-dom/client";
import { createApi, type Api } from "./api";
import { App } from "./App";
import "./styles.css";

// The app's own window on macOS has the traffic lights over its top left (src/electron/main.ts), which styles.css
// leaves room for. Read from the user agent, since the renderer has no preload, and before the first paint, so the
// header never jumps. A browser on a Mac has no Electron in its user agent and keeps the full row.
if (/Macintosh/.test(navigator.userAgent) && /Electron\//.test(navigator.userAgent)) document.documentElement.dataset.trafficLights = "";

// While the width changes, body carries data-window-resizing into the frame after the one that lays the new width out,
// so the panes that follow it move with it rather than slide. Two frames: a frame asked for during the resize runs
// before that same frame's style pass.
let settle = 0;
addEventListener("resize", () => {
  document.body.dataset.windowResizing = "";
  cancelAnimationFrame(settle);
  settle = requestAnimationFrame(() => (settle = requestAnimationFrame(() => delete document.body.dataset.windowResizing)));
});

/**
 * What the hash asks for. The window's own URL carries the UI token, which is then wiped from the URL and history and
 * held in memory only. `#fixture` asks for the in-memory server instead, for looking at the window without one.
 */
function takeHash(): { kind: "token"; token: string } | { kind: "fixture"; variant: string } | null {
  const hash = new URLSearchParams(location.hash.slice(1));
  const token = hash.get("ui");
  const fixture = hash.get("fixture");
  if (fixture !== null) return { kind: "fixture", variant: fixture };
  history.replaceState(null, "", location.pathname);
  return token === null ? null : { kind: "token", token };
}

const root = createRoot(document.getElementById("root") as HTMLElement);
const render = (api: Api) => root.render(<App api={api} />);

async function start(asked: NonNullable<ReturnType<typeof takeHash>>): Promise<void> {
  if (asked.kind === "token") return render(createApi(asked.token));
  // Loaded only when asked for, so the fixture and its content stay out of the window's own bundle. The fixture is kept
  // out of git, so a copy built without it says so.
  try {
    const load = import.meta.glob<{ createFixtureApi: (variant: string) => Api }>("./fixture.ts")["./fixture.ts"];
    if (load === undefined) throw new Error("This copy of Review Assistant was built without the window fixture.");
    const { createFixtureApi } = await load();
    render(createFixtureApi(asked.variant));
  } catch (e) {
    root.render(<div className="grid h-full place-items-center px-8 text-center text-sm text-fg-muted">{e instanceof Error ? e.message : String(e)}</div>);
  }
}

const asked = takeHash();
if (asked !== null) void start(asked);
else {
  root.render(
    <div className="grid h-full place-items-center px-8 text-center text-sm text-fg-muted">
      This page needs Review Assistant's window. Open the app, or run a review command to start it.
    </div>,
  );
  // A page that loaded again without the token (a reload) gets it back from the window as a change of hash alone.
  addEventListener("hashchange", function arrived() {
    const late = takeHash();
    if (late === null) return;
    removeEventListener("hashchange", arrived);
    void start(late);
  });
}
