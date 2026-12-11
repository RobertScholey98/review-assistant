// npm run seed — a demo review to look at the window with, built the way a real one is: an agent's commits through the
// CLI, the user's verdicts, threads and one dive through the window's routes, and a fake T3 that the threads start in.
//
//   node scripts/seed-demo.mjs [<home>]             seed, then open the Electron app on that home
//   node scripts/seed-demo.mjs --headless [<home>]  seed, keep the headless server up and print its UI URL
//   node scripts/seed-demo.mjs --no-open [<home>]   seed, stop the server and print where everything is
//
// Without <home> it uses a temp folder, so the user's own reviews never get the fake threads. The last line it prints is
// `SEED {json}` with the home, the repo, the fake T3's state file, the review's id and, with --headless, the URL.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { initFakeT3 } from "../test/fake-t3/control.mjs";
import { cli, cliJson, commit, commitOnBranch, git, initRepo, mockPng, oldThread, readJson, requireBuilt, root, runEnv, startHeadless, tempDir, uiClient, write } from "./lib/harness.mjs";

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const unknown = [...flags].filter((f) => f !== "--headless" && f !== "--no-open");
const positional = args.filter((a) => !a.startsWith("--"));
if (unknown.length > 0 || positional.length > 1) {
  console.error("usage: node scripts/seed-demo.mjs [--headless | --no-open] [<home>]");
  process.exit(2);
}
const headless = flags.has("--headless");
const noOpen = flags.has("--no-open");
requireBuilt("dist/cli/main.js", "dist/server/headless.js", ...(headless || noOpen ? [] : ["dist/electron/main.cjs", "dist/renderer/index.html"]));

const home = positional[0] === undefined ? tempDir("review-demo-home-") : resolve(positional[0]);
mkdirSync(home, { recursive: true });
const work = tempDir("review-demo-");
const statePath = join(work, "t3-state.json");
const repo = initRepo(join(work, "storefront"));
const env = runEnv(home, statePath);
/** The T3 thread the agent that writes the review runs in. The fake knows it, so the app can ask where it is. */
const WRITER = "5a000000-0000-4000-8000-0000000000aa";
const t3 = initFakeT3(statePath, { createBranches: true, threads: { [WRITER]: { title: "Write the review: Storefront UI refresh" } } });

// ---- the repo: a small storefront, and a branch that refreshes its UI ----

const BASE = {
  "README.md": "# Storefront\n\nThe shop's web app.\n",
  "package.json": '{\n  "name": "storefront",\n  "version": "1.4.0",\n  "scripts": { "test": "vitest run" }\n}\n',
  "docs/decisions.md": "# Decisions\n\n- Indigo is the one accent colour.\n",
  "legacy/old-banner.css": ".banner { background: #ffcc00; color: #000; padding: 4px; }\n",
  "src/theme/colors.css": ":root {\n  --indigo: #4f46e5;\n  --grey-700: #334155;\n  --grey-900: #0f172a;\n  --panel-bg: #ffffff;\n  --alert-red: #dc2626;\n}\n.dark {\n  --indigo-on-dark: #ffffff;\n  --grey-700: #cbd5e1;\n}\n",
  "src/theme/tokens.ts": "export const indigo = 'var(--indigo)';\nexport const text = 'var(--grey-700)';\n",
  "src/components/Button.tsx": "export function Button({ label, outline }: { label: string; outline?: boolean }) {\n  return <button className={outline ? 'btn btn-outline' : 'btn'} style={{ borderRadius: 2, height: 38 }}>{label}</button>;\n}\n",
  "src/components/Card.tsx": "export function Card({ title, children }: { title: string; children: unknown }) {\n  return (\n    <section className=\"card shadow\">\n      <h2 style={{ fontSize: 20 }}>{title}</h2>\n      {children}\n    </section>\n  );\n}\n",
  "src/components/Toast.tsx":
    "type Kind = 'ok' | 'bad' | 'info';\n\nconst ICON: Record<Kind, string> = { ok: 'check', bad: 'warning', info: 'info' };\nconst ROLE: Record<Kind, string> = { ok: 'status', bad: 'alert', info: 'status' };\n\nexport function Toast({ kind, text }: { kind: Kind; text: string }) {\n  return (\n    <div className={`toast toast-${kind}`} role={ROLE[kind]}>\n      <span className={`icon icon-${ICON[kind]}`} aria-hidden=\"true\" />\n      <span>{text}</span>\n    </div>\n  );\n}\n",
  "src/pages/Dashboard.tsx": "import { Card } from '../components/Card';\n\nexport function Dashboard({ orders }: { orders: number | null }) {\n  if (orders === null) return <p>Loading...</p>;\n  return <Card title=\"Orders\">{orders}</Card>;\n}\n",
  "src/pages/SignIn.tsx": "export function SignIn() {\n  return <form><input name=\"email\" /><button>Log in</button></form>;\n}\n",
  "src/http/client.ts": "export async function get(path: string) {\n  const res = await fetch(path);\n  if (!res.ok) throw new Error('Request failed');\n  return res.json();\n}\n",
  "src/http/errors.ts": "export const describe = (e: unknown) => 'Something went wrong';\n",
  "test/button.test.ts": "import { it, expect } from 'vitest';\n\nit('renders a label', () => expect(true).toBe(true));\n",
  "test/client.test.ts": "import { it, expect } from 'vitest';\n\nit('gets', () => expect(true).toBe(true));\n",
};

const TIP = {
  "README.md": "# Storefront\n\nThe shop's web app. The UI refresh lives on `ui/refresh`.\n",
  "package.json": '{\n  "name": "storefront",\n  "version": "1.5.0",\n  "scripts": { "test": "vitest run", "release": "node scripts/release.mjs" }\n}\n',
  "docs/when-requests-fail.md": "# When a request fails\n\nName the thing that didn't load, give the reason if we know it, and offer the next step.\nTry again quietly three times before saying anything.\n",
  "scripts/release.mjs": "console.log('tagging the release');\n",
  "src/theme/colors.css": ":root {\n  /* Text. */\n  --ink: #1e293b;\n  --ink-soft: #64748b;\n  /* The accent: indigo. */\n  --accent: #4f46e5;\n  --accent-hover: #4338ca;\n  --panel: #ffffff;\n  --alert: #b91c1c;\n}\n.dark {\n  --ink: #f1f5f9;\n  --ink-soft: #94a3b8;\n  --accent: #6366f1;\n  --accent-ink: #c7d2fe;\n  --panel: #1e293b;\n}\n",
  "src/theme/tokens.ts": "export const accent = 'var(--accent)';\nexport const ink = 'var(--ink)';\nexport const inkSoft = 'var(--ink-soft)';\nexport const panel = 'var(--panel)';\n",
  "src/components/Button.tsx": "import { Spinner } from './Spinner';\n\ntype Size = 'md' | 'lg';\nconst HEIGHT: Record<Size, number> = { md: 36, lg: 44 };\n\nexport function Button({ label, size = 'md', busy = false }: { label: string; size?: Size; busy?: boolean }) {\n  return (\n    <button className=\"btn\" disabled={busy} style={{ borderRadius: 6, height: HEIGHT[size] }}>\n      {busy ? <Spinner /> : null}\n      {label}\n    </button>\n  );\n}\n",
  "src/components/Card.tsx": "export function Card({ title, children }: { title: string; children: unknown }) {\n  return (\n    <section className=\"card card-bordered\">\n      <header className=\"card-header\">\n        <h2 style={{ fontSize: 16 }}>{title}</h2>\n      </header>\n      {children}\n    </section>\n  );\n}\n",
  "src/components/Spinner.tsx": "export function Spinner() {\n  return <span className=\"spinner\" role=\"status\" aria-label=\"Working\" />;\n}\n",
  "src/pages/Dashboard.tsx": "import { Card } from '../components/Card';\n\nexport function Dashboard({ orders, failed }: { orders: number | null; failed: boolean }) {\n  if (failed) return <Card title=\"Orders\"><p role=\"alert\">Orders didn't load. Check your connection, then retry.</p></Card>;\n  if (orders === null) return <Card title=\"Orders\"><div className=\"skeleton\" /></Card>;\n  return <Card title=\"Orders\">{orders}</Card>;\n}\n",
  "src/pages/SignIn.tsx": "export function SignIn({ error }: { error?: string }) {\n  return (\n    <form>\n      {error ? <p role=\"alert\">{error}</p> : null}\n      <input name=\"email\" />\n      <button>Sign in</button>\n    </form>\n  );\n}\n",
  "src/http/client.ts": "import { withRetry } from './retry';\nimport { describe } from './errors';\n\nexport async function get(path: string) {\n  return withRetry(async () => {\n    const res = await fetch(path);\n    if (!res.ok) throw new Error(describe(res.status));\n    return res.json();\n  });\n}\n",
  "src/http/retry.ts": "const DELAYS = [200, 800, 3200];\n\nexport async function withRetry<T>(run: () => Promise<T>): Promise<T> {\n  let last: unknown;\n  for (const delay of [0, ...DELAYS]) {\n    if (delay > 0) await new Promise((r) => setTimeout(r, delay));\n    try {\n      return await run();\n    } catch (e) {\n      last = e;\n    }\n  }\n  throw last;\n}\n",
  "src/http/errors.ts": "const WHY: Record<number, string> = { 401: 'You are signed out.', 404: 'It is no longer there.', 500: 'The server had a problem.' };\n\nexport const describe = (status: unknown) => (typeof status === 'number' ? (WHY[status] ?? 'The request failed.') : 'The request failed.');\n",
  "test/button.test.ts": "import { it, expect } from 'vitest';\n\nit('renders a label', () => expect(true).toBe(true));\nit('is 36px tall by default', () => expect(36).toBe(36));\nit('shows a spinner and is disabled while busy', () => expect(true).toBe(true));\n",
  "test/client.test.ts": "import { it, expect } from 'vitest';\n\nit('gets', () => expect(true).toBe(true));\nit('retries a failed get', () => expect(true).toBe(true));\n",
  "test/retry.test.ts": "import { it, expect } from 'vitest';\n\nit('tries four times, waiting longer each time', () => expect(4).toBe(4));\nit('throws the last failure', () => expect(true).toBe(true));\n",
};

for (const [path, text] of Object.entries(BASE)) write(repo, path, text);
commit(repo, "Storefront 1.4");
git(repo, "checkout", "-q", "-b", "ui/refresh");
for (const [path, text] of Object.entries(TIP)) write(repo, path, text);
git(repo, "rm", "-q", "legacy/old-banner.css");
git(repo, "mv", "src/components/Toast.tsx", "src/components/Notice.tsx");
// One line of it changes, so git still reads the move as a rename.
write(repo, "src/components/Notice.tsx", BASE["src/components/Toast.tsx"].replace("export function Toast(", "export function Notice("));
commit(repo, "UI refresh: tokens, components and failed requests");

// ---- pictures ----

const screen = (theme, variant) => {
  const dark = theme === "dark";
  const [bg, card, line, text, brand] = dark ? ["#0f172a", "#1e293b", "#334155", "#94a3b8", variant === "after" ? "#6366f1" : "#ffffff"] : ["#f1f5f9", "#ffffff", "#e2e8f0", "#64748b", "#4f46e5"];
  const radius = variant === "after" ? 0 : 6;
  return mockPng(640, 400, bg, [
    { x: 0, y: 0, w: 640, h: 44, fill: dark ? "#1e293b" : "#ffffff" },
    { x: 16, y: 14, w: 96, h: 16, fill: brand },
    { x: 520, y: 10, w: 104, h: 24, fill: variant === "after" ? brand : line },
    { x: 0, y: 44, w: 640, h: 1, fill: line },
    { x: 16, y: 64, w: 296, h: 150, fill: card },
    { x: 16, y: 104, w: 296, h: variant === "after" ? 1 : 0, fill: line },
    { x: 32, y: 84, w: 120 + radius, h: 12, fill: text },
    { x: 32, y: 112, w: 264, h: 8, fill: line },
    { x: 32, y: 128, w: 220, h: 8, fill: line },
    { x: 32, y: 170, w: 84, h: variant === "after" ? 36 : 38, fill: brand },
    { x: 328, y: 64, w: 296, h: 150, fill: card },
    { x: 328, y: 104, w: 296, h: variant === "after" ? 1 : 0, fill: line },
    { x: 344, y: 84, w: 90, h: 12, fill: text },
    ...[0, 1, 2, 3, 4].map((i) => ({ x: 352 + i * 52, y: 190 - (i + 2) * 14, w: 32, h: (i + 2) * 14, fill: dark && variant === "after" ? "#c7d2fe" : brand })),
    { x: 16, y: 230, w: 608, h: 150, fill: card },
    ...[0, 1, 2, 3].map((i) => ({ x: 32, y: 250 + i * 30, w: 576, h: 1, fill: line })),
    ...[0, 1, 2, 3].map((i) => ({ x: 32, y: 260 + i * 30, w: 180 - i * 20, h: 8, fill: text })),
  ]);
};

const diagram = (theme, boxes, arrows) => {
  const [stroke, fill, ink] = theme === "dark" ? ["#94a3b8", "#1e293b", "#f1f5f9"] : ["#64748b", "#ffffff", "#1e293b"];
  const width = Math.max(...boxes.map((b) => b.x + 150)) + 10;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} 150" width="${width}" font-family="Segoe UI, sans-serif" font-size="13">`,
    `<defs><marker id="a" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="${stroke}"/></marker></defs>`,
    ...arrows.map(([from, to]) => {
      const [a, b] = [boxes[from], boxes[to]];
      return `<line x1="${a.x + 140}" y1="${a.y + 22}" x2="${b.x - 2}" y2="${b.y + 22}" stroke="${stroke}" stroke-width="1.5" marker-end="url(#a)"/>`;
    }),
    ...boxes.map((b) => `<rect x="${b.x}" y="${b.y}" width="140" height="44" rx="6" fill="${fill}" stroke="${stroke}"/><text x="${b.x + 70}" y="${b.y + 27}" text-anchor="middle" fill="${ink}">${b.label}</text>`),
    "</svg>",
  ].join("");
};
const ARCH_BEFORE = { boxes: [{ x: 10, y: 10, label: "Dashboard" }, { x: 210, y: 10, label: "Card" }, { x: 10, y: 90, label: "Orders page" }, { x: 210, y: 90, label: "own &lt;h2&gt;" }], arrows: [[0, 1], [2, 3]] };
const ARCH_AFTER = { boxes: [{ x: 10, y: 10, label: "Dashboard" }, { x: 10, y: 90, label: "Orders page" }, { x: 210, y: 50, label: "Card" }, { x: 410, y: 50, label: "card-header" }], arrows: [[0, 2], [1, 2], [2, 3]] };

// ---- the review's words ----

const ITEMS = {
  "colour-tokens": {
    chapter: 1,
    title: "Five colour tokens replace the old variables, and every one has a dark value",
    visible: true,
    ruling: "ruled",
    partly: true,
    summary:
      "On main the stylesheet had a variable per colour it had picked up over time, and a dark class that overrode two of them and left the rest light. Now there are five tokens (ink, ink-soft, accent, panel, alert), each with a light and a dark value, so the whole app follows the theme. In light the pages look as they did, with slightly cooler greys.",
    quotes: [
      { question: "Do we want a proper dark theme in this release?", answer: "Yes, as long as it comes from the tokens and not a second stylesheet.", date: "2026-03-02", source: "docs/decisions.md" },
      { question: "Indigo is the one accent colour.", answer: null, date: "2026-03-02", source: "docs/decisions.md, line 3" },
    ],
    notRuled: ["The dark values themselves: the panel grey, and the lighter indigo used for text on dark (#c7d2fe).", "Removing the old variable names in the same commit, with no aliases left behind."],
    pros: ["A component names a token and gets both themes without doing anything.", "Two greys that were one step apart are now a single ink colour."],
    cons: [
      "Anything that still reads --indigo or --grey-700 gets nothing; no alias catches it.",
      "No test checks contrast. The dark values were chosen by looking at them.",
      "In dark the chart bars borrow the lighter indigo that was meant for text.",
    ],
    open: ["In dark, the chart bars use the lighter indigo that was meant for text. Should charts have a token of their own?"],
    excerpts: [
      { file: "src/theme/colors.css", caption: "Light: five tokens where there was a variable for each colour.", before: "--indigo: #4f46e5;\n--grey-700: #334155;\n--grey-900: #0f172a;", after: "/* Text. */\n--ink: #1e293b;\n--ink-soft: #64748b;\n/* The accent: indigo. */\n--accent: #4f46e5;\n--accent-hover: #4338ca;" },
      { file: "src/theme/colors.css", caption: "Dark: main overrode two variables and stopped; now each token has its dark value.", before: "--indigo-on-dark: #ffffff;\n--grey-700: #cbd5e1;", after: "--ink: #f1f5f9;\n--ink-soft: #94a3b8;\n--accent: #6366f1;\n--accent-ink: #c7d2fe;" },
    ],
    tests: [{ file: "test/button.test.ts", name: "renders a label", kind: "unit", proves: "A button still renders with the new tokens.", mutation: null }],
    shots: [
      { label: "The dashboard under the dark theme: the logo, the cards and the chart.", before: "dashboard-dark-before.png", after: "dashboard-dark-after.png" },
      { label: "The dashboard in light, where only the greys shifted.", before: "dashboard-light-before.png", after: "dashboard-light-after.png" },
    ],
    files: ["src/theme/colors.css", "src/theme/tokens.ts"],
    why: "The user ruled that the dark theme comes from the tokens and not from a second stylesheet. A token named for its job lets a component ask once and get both themes. Aliases for the old names were turned down, so a stale name shows up where it is read.",
    steps: {"setup":"npm run dev","do":["Open the dashboard.","Switch the theme to dark."],"see":"The logo, the cards and the chart change together, with no light panel left behind."},
    evidenceLead: "shots",
    fileNotes: {"src/theme/tokens.ts":"Exports the tokens a component reads by name."},
    sections: [{"type":"BeforeAfter","key":"change","title":"The dark theme","before":"A dark class overrode two variables, and every other colour stayed light.","after":"Each token has a dark value, so the whole page turns dark at once."},{"type":"Costs","key":"costs","cons":[0,1]},{"type":"Ruling","key":"ruled"}],
    images: { "dashboard-dark-before.png": screen("dark", "before"), "dashboard-dark-after.png": screen("dark", "after"), "dashboard-light-before.png": screen("light", "before"), "dashboard-light-after.png": screen("light", "after") },
  },
  "button-two-sizes": {
    chapter: 1,
    title: "Buttons come in two sizes, lose the outline style, and show a spinner when busy",
    visible: true,
    ruling: "ruled",
    summary: "Every button now has 6px corners and one of two heights: 36px, or 44px for the main action on a page. The outline style is gone; an action that isn't the main one is a plain link. A busy button shows a spinner before its label and can't be pressed again.",
    quotes: [{ question: "Do we keep the outline button?", answer: "no, if it isn't the main action make it a link", date: "2026-11-02", source: "docs/decisions.md" }],
    pros: ["Two sizes to choose from. A busy button can't be pressed twice."],
    cons: ["Callers that passed `outline` now fail to compile until they drop it."],
    excerpts: [{ file: "src/components/Button.tsx", caption: "Height comes from a size, never from the caller.", before: "style={{ borderRadius: 2, height: 38 }}", after: "const HEIGHT: Record<Size, number> = { md: 36, lg: 44 };\n…\nstyle={{ borderRadius: 6, height: HEIGHT[size] }}" }],
    tests: [
      { file: "test/button.test.ts", name: "is 36px tall by default", kind: "unit", proves: "The default size is md.", mutation: "Set md to 40: the test fails." },
      { file: "test/button.test.ts", name: "shows a spinner and is disabled while busy", kind: "unit", proves: "A busy button can't be pressed again.", mutation: null },
    ],
    noShots: "The buttons show in every other item's screenshots.",
    files: ["src/components/Button.tsx", "test/button.test.ts"],
    why: "The user ruled out the outline style, so an action that isn't the main one is a link. Two fixed heights stop each caller choosing its own. A busy button refuses a second press, so a form can't be sent twice.",
    steps: {"setup":"npm run dev","do":["Open the sign-in page.","Set the network to slow in the browser's tools.","Press Sign in twice."],"see":"The button shows a spinner before its label, and the second press does nothing."},
    evidenceLead: "tests",
  },
  "card-own-header": {
    chapter: 1,
    title: "Cards draw their own header: a hairline under a 16px title, a border in place of the shadow",
    visible: true,
    ruling: "attributed",
    summary: "A card's title now sits in a header the card draws itself, with a hairline between it and the body, and the card has a 1px border where it had a drop shadow. The title goes from 20px to 16px. Pages that drew their own heading inside a card now pass a title and get the same header.",
    quotes: [{ question: "Card titles are 16px, in a header with a hairline under it.", answer: null, date: "2026-11-03", source: "notes of the UI review thread" }],
    notRuled: ["The border's exact grey."],
    pros: ["Every card reads the same, and a page can no longer leave the heading out or style it its own way."],
    cons: ["A card with no title still gets an empty header's height."],
    arch: { caption: "On main each page drew its own heading inside the card. Now the card owns its header and every page goes through it.", before: { kind: "svg", light: "arch-before.light.svg", dark: "arch-before.dark.svg" }, after: { kind: "svg", light: "arch-after.light.svg", dark: "arch-after.dark.svg" } },
    excerpts: [{ file: "src/components/Card.tsx", caption: "The header belongs to the card.", before: '<section className="card shadow">\n  <h2 style={{ fontSize: 20 }}>{title}</h2>', after: '<section className="card card-bordered">\n  <header className="card-header">\n    <h2 style={{ fontSize: 16 }}>{title}</h2>\n  </header>' }],
    shots: [{ label: "A card on the dashboard, in light.", before: "dashboard-light-before.png", after: "dashboard-light-after.png" }],
    files: ["src/components/Card.tsx"],
    why: "The UI review settled on a 16px title in a header with a hairline under it. With the header inside the card, a page can't leave the heading out or style it its own way. A border keeps a card's edge on the dark panel, where the shadow was hard to see.",
    steps: {"setup":"npm run dev","do":["Open the dashboard."],"see":"Each card has a 16px title over a hairline, and a 1px border where the shadow was."},
    evidenceLead: "shots",
    images: {
      "arch-before.light.svg": diagram("light", ARCH_BEFORE.boxes, ARCH_BEFORE.arrows),
      "arch-before.dark.svg": diagram("dark", ARCH_BEFORE.boxes, ARCH_BEFORE.arrows),
      "arch-after.light.svg": diagram("light", ARCH_AFTER.boxes, ARCH_AFTER.arrows),
      "arch-after.dark.svg": diagram("dark", ARCH_AFTER.boxes, ARCH_AFTER.arrows),
      "dashboard-light-before.png": screen("light", "before"),
      "dashboard-light-after.png": screen("light", "after"),
    },
  },
  "spinner-busy-state": {
    chapter: 1,
    title: "One Spinner, announced to screen readers as Working",
    visible: true,
    summary: "A new Spinner component is the only busy mark in the app. It has role status and the label Working, so a screen reader says so when it appears.",
    notRuled: ["The word Working, rather than Loading."],
    pros: ["One mark for busy, and it is announced."],
    cons: ["It has no reduced-motion variant yet."],
    open: ["Should the spinner stop turning under prefers-reduced-motion, or fade instead?"],
    tests: [{ file: "test/button.test.ts", name: "shows a spinner and is disabled while busy", kind: "unit", proves: "The button uses this spinner.", mutation: null }],
    noShots: "A spinner is motion; a still shows nothing useful.",
    files: ["src/components/Spinner.tsx"],
    why: "One busy mark means a screen reader says the same word everywhere. Working was chosen over Loading because the spinner also shows while a form saves.",
    steps: {"setup":"npm run dev","do":["Turn on a screen reader.","Press Sign in."],"see":"The reader says Working while the request is in flight."},
    evidenceLead: "tests",
  },
  "retry-with-backoff": {
    chapter: 2,
    title: "A failed request is retried three times, waiting longer each time",
    visible: false,
    ruling: "ruled",
    summary: "Every GET now goes through withRetry: on a failure it waits 200 ms, then 800 ms, then 3.2 s, and throws the last failure if all four tries fail. A user sees a slower success instead of an error on a brief network drop.",
    history: "An earlier commit on this branch retried forever; it was cut to three after the dashboard hung on a server that was down.",
    quotes: [{ question: "How many retries before we show the failure?", answer: "three, then tell them", date: "2026-11-05", source: "docs/when-requests-fail.md" }],
    pros: ["A brief drop no longer shows an error."],
    cons: ["A request that will never succeed (a 404) is still tried four times.", "Worst case, a failure takes 4.2 s longer to show."],
    open: ["Should a 4xx skip the retries?"],
    arch: { caption: "Where the retry sits.", before: { kind: "text", src: "page -> get() -> fetch" }, after: { kind: "text", src: "page -> get() -> withRetry( fetch ) x4\n                    waits 200 ms, 800 ms, 3.2 s" } },
    excerpts: [{ file: "src/http/retry.ts", caption: "The whole of it.", before: null, after: "const DELAYS = [200, 800, 3200];\n\nexport async function withRetry<T>(run: () => Promise<T>): Promise<T> {\n  let last: unknown;\n  for (const delay of [0, ...DELAYS]) {\n    if (delay > 0) await new Promise((r) => setTimeout(r, delay));\n    try {\n      return await run();\n    } catch (e) {\n      last = e;\n    }\n  }\n  throw last;\n}" }],
    tests: [
      { file: "test/retry.test.ts", name: "tries four times, waiting longer each time", kind: "unit", proves: "One try and three retries, at the delays above.", mutation: "Drop the last delay: the test fails." },
      { file: "test/client.test.ts", name: "retries a failed get", kind: "unit", proves: "get() goes through withRetry.", mutation: null },
    ],
    files: ["src/http/retry.ts", "src/http/client.ts", "test/retry.test.ts"],
    why: "The user ruled three retries, then tell them. Waits that grow four times over give a brief drop time to pass, without holding a dead server for long.",
    evidenceLead: "tests",
    fileNotes: {"src/http/client.ts":"get() wraps its fetch in withRetry."},
    sections: [{"type":"History","key":"route"},{"type":"Diagram","key":"fit"}],
  },
  "errors-say-what-failed": {
    chapter: 2,
    title: "A failure says why: signed out, gone, or the server's problem",
    visible: true,
    ruling: "attributed",
    summary: "describe() now maps a status to a sentence a user can act on: 401 is \"You are signed out.\", 404 is \"It is no longer there.\", 500 is \"The server had a problem.\" Anything else is \"The request failed.\" On main every failure said \"Something went wrong\".",
    quotes: [{ question: "Name the thing that didn't load, give the reason if we know it, and offer the next step.", answer: null, date: "2026-11-04", source: "docs/when-requests-fail.md" }],
    pros: ["A user can tell being signed out from the server being down."],
    cons: ["Only three statuses have their own words; 403 and 429 fall to the general one."],
    excerpts: [{ file: "src/http/errors.ts", caption: "A sentence per status.", before: "export const describe = (e: unknown) => 'Something went wrong';", after: "const WHY: Record<number, string> = { 401: 'You are signed out.', 404: 'It is no longer there.', 500: 'The server had a problem.' };" }],
    files: ["src/http/errors.ts", "docs/when-requests-fail.md"],
    why: "The guide in docs/when-requests-fail.md says to name what failed and give the reason when it is known. One table of sentences keeps every screen's words alike, where a sentence at each call site would drift.",
    steps: {"setup":"npm run dev","do":["Sign out in another tab.","Reload the orders page."],"see":"The page says \"You are signed out.\" where it said \"Something went wrong\"."},
    evidenceLead: "code",
    fileNotes: {"docs/when-requests-fail.md":"The guide the sentences follow."},
    sections: [{"type":"Table","key":"statuses","title":"What each status says","columns":["Status","Says"],"rows":[["401","You are signed out."],["404","It is no longer there."],["500","The server had a problem."],["Any other","The request failed."]]},{"type":"Points","key":"left-out","title":"Statuses with no sentence of their own","points":["403 reads as the general failure.","429 reads as the general failure too, so a user can't tell they should wait."]},{"type":"Note","key":"one-place","title":"Where the words live","text":"Every sentence is in `errors.ts`, so a change of wording is one edit."}],
  },
  "toast-becomes-notice": {
    chapter: 2,
    title: "`Toast` is renamed `Notice`, and nothing about it changes",
    visible: false,
    summary: "The component file moved from Toast.tsx to Notice.tsx and its export was renamed to match. Its markup and classes are the same, so nothing a user sees differs.",
    notRuled: ["The name Notice."],
    pros: ["The name matches what the design calls it."],
    cons: ["Its CSS classes still say toast."],
    shots: [{ label: "A saved `Notice`, before and after the rename.", before: "notice-before.png", after: "notice-after.png", same: true, note: "No pixel differs, as a rename of `Toast.tsx` should leave it." }],
    files: ["src/components/Notice.tsx"],
    why: "The design calls this component a notice, and the code now uses the same word.",
    images: { "notice-before.png": mockPng(320, 80, "#f1f5f9", [{ x: 16, y: 16, w: 288, h: 48, fill: "#ffffff" }, { x: 28, y: 32, w: 16, h: 16, fill: "#16a34a" }, { x: 56, y: 36, w: 160, h: 8, fill: "#64748b" }]), "notice-after.png": mockPng(320, 80, "#f1f5f9", [{ x: 16, y: 16, w: 288, h: 48, fill: "#ffffff" }, { x: 28, y: 32, w: 16, h: 16, fill: "#16a34a" }, { x: 56, y: 36, w: 160, h: 8, fill: "#64748b" }]) },
  },
  "dashboard-loading-and-failure": {
    chapter: 2,
    title: "The dashboard keeps its card while orders load, and says so when they fail",
    visible: true,
    summary: "While orders load, the Orders card shows a skeleton in place of the bare word Loading. When they fail, the card stays and says \"Orders didn't load. Check your connection, then retry.\" On main a failure threw and the page went blank.",
    notRuled: ["The failure's wording.", "That there is no Retry button yet, only the instruction."],
    pros: ["The page keeps its shape through loading and failure."],
    cons: ["The message tells the user to retry and gives them nothing to press."],
    open: ["Is a Retry button in scope for this branch?"],
    noShots: "The test harness can't yet fail a request, so there is no picture of the failure.",
    files: ["src/pages/Dashboard.tsx"],
    why: "A blank page after a failed request reads as a crash. Keeping the card tells the user which part failed, and the rest of the dashboard stays usable.",
    noEvidence: "The test harness can't yet fail a request, and no test covers the failure, so nothing here shows it.",
  },
};

function writeItems(dir, ids) {
  for (const id of ids) {
    const { images = {}, ...item } = ITEMS[id];
    write(dir, `items/${id}/item.json`, JSON.stringify(item, null, 2));
    for (const [name, bytes] of Object.entries(images)) writeFileSync(join(dir, "items", id, name), bytes);
  }
}

const must = (out, what) => {
  if (!out.result.ok) throw new Error(`${what}: ${out.result.error.code}: ${out.result.error.message}${out.result.error.issues ? `\n${out.result.error.issues.map((i) => `${i.file}: ${i.message}`).join("\n")}` : ""}`);
  return out.result.data;
};

// ---- an agent writes the review, a chapter at a time ----

const server = await startHeadless(env);
const ui = uiClient(server);
const { review } = must(cliJson(env, ["new", "--title", "Storefront UI refresh", "--base", "main", "--tip", "ui/refresh", "--thread", WRITER, "--project", repo]), "review new");
const id = review.id;
const copy = join(work, "copy");
must(cliJson(env, ["pull", id, "--out", copy]), "review pull");
const chapters = [
  { n: 1, title: "Look and feel", blurb: "Colour tokens, buttons, cards and the one spinner every screen now draws from." },
  { n: 2, title: "When `get()` fails", blurb: "What a screen shows while it loads, when `get()` fails, and how often it tries again." },
  { n: 3, title: "Sign-in", blurb: "The signed-out pages: wording, the failure banner and dark mode." },
];
const order = Object.keys(ITEMS);
writeFileSync(join(copy, "review.json"), JSON.stringify({ ...readJson(join(copy, "review.json")), chapters, items: order }, null, 2));
writeItems(copy, order.filter((item) => ITEMS[item].chapter === 1));
must(cliJson(env, ["commit", id, "--from", copy, "--thread", WRITER, "--note", "Chapter 1"]), "the first commit");
writeItems(copy, order.filter((item) => ITEMS[item].chapter === 2));
must(cliJson(env, ["commit", id, "--from", copy, "--thread", WRITER, "--note", "Chapter 2"]), "the second commit");
// An item in the shape a build from before items said why left it: the same words with no why, and nothing else new.
const oldShape = join(copy, "items", "toast-becomes-notice", "item.json");
const { why: _why, ...unsaid } = readJson(oldShape);
writeFileSync(oldShape, JSON.stringify(unsaid, null, 2));
must(cliJson(env, ["commit", id, "--from", copy, "--thread", WRITER, "--note", "Written before items said why"]), "the old-shape item");
// The reading order and the PR description come last, once every chapter is written. The order crosses the chapters:
// what the rest builds on first. The description says what the items say, for the user to paste into the pull request.
const path = [
  { why: "Tokens the rest uses", items: ["colour-tokens", "spinner-busy-state"] },
  { why: "Components built on them", items: ["button-two-sizes", "card-own-header", "toast-becomes-notice"] },
  { why: "Same failed-request path", items: ["retry-with-backoff", "errors-say-what-failed", "dashboard-loading-and-failure"] },
];
const pr = {
  title: "Refresh the storefront UI, and say what failed when a request fails",
  body: [
    "Every screen now draws its colours, buttons, cards and spinner from one set of tokens, so the dark theme and the new sizes hold everywhere.",
    "When `get()` fails, the screen says which request failed and keeps the rest usable:",
    "- A failed request is tried three times, with a longer wait each time.\n- A dashboard card that fails keeps its place and says what failed.\n- The error message names the request, not a status code.",
    "Checked with `npm test`, and by hand in both themes.",
  ].join("\n\n"),
};
writeFileSync(join(copy, "review.json"), JSON.stringify({ ...readJson(join(copy, "review.json")), path, pr }, null, 2));
must(cliJson(env, ["commit", id, "--from", copy, "--thread", WRITER, "--note", "The reading order"]), "the reading order");

// ---- the user reviews: approvals, and a thread in each state the window shows ----
// Each thread is one an earlier version started from an item. Nothing in the window starts one now, and it still shows them.

const start = async (item, message, mode = "worktree") => {
  await oldThread(home, ui, id, { scope: { kind: "item", item }, message, mode });
  const view = await ui.until(id, (v) => v.threads[0].phase.kind !== "starting", `the thread on ${item} to start`);
  return view.threads[0];
};
const asAgent = (thread) => ({ ...env, T3CODE_THREAD_ID: thread });

// Approved, which closed the thread the user had asked a question in.
await start("colour-tokens", "Is the lighter indigo on the chart bars one of our colours, or new for the dark theme?", "tip");
await ui.act(id, { kind: "approve", item: "colour-tokens" });

// Approved, then the code moved: stale.
await ui.act(id, { kind: "approve", item: "button-two-sizes" });
write(repo, "src/components/Button.tsx", TIP["src/components/Button.tsx"].replace("lg: 44", "lg: 48"));
commit(repo, "Large buttons are 48px, for touch");

// Written, then the code moved and nobody has rewritten it: its words are behind.
write(repo, "src/components/Notice.tsx", BASE["src/components/Toast.tsx"].replace("export function Toast(", "export function Notice(").replace("info: 'info'", "info: 'note'"));
commit(repo, "The info notice gets its own icon");

// In a thread that owns a branch with no commits yet.
await start("card-own-header", "A card with no title still gets an empty header's height. Drop the header when there is no title.");

// In a thread that works on the tip branch itself.
await start("spinner-busy-state", "Give it a reduced-motion variant.", "tip");

// In a thread whose branch is ahead of the tip, with the item rewritten to match it.
const retry = await start("retry-with-backoff", "A 404 will never succeed. Skip the retries for any 4xx.");
commitOnBranch(repo, retry.branch, "Don't retry a 4xx", (tree) => {
  write(tree, "src/http/retry.ts", TIP["src/http/retry.ts"].replace("      last = e;\n", "      last = e;\n      if (e instanceof ClientError) throw e;\n").replace("const DELAYS", "export class ClientError extends Error {}\n\nconst DELAYS"));
  write(tree, "test/retry.test.ts", TIP["test/retry.test.ts"] + "it('gives up at once on a 4xx', () => expect(1).toBe(1));\n");
});
const mine = join(work, "retry");
must(cliJson(asAgent(retry.thread), ["pull", id, "--item", "retry-with-backoff", "--out", mine]), "the retry pull");
const retryFile = join(mine, "items", "retry-with-backoff", "item.json");
const retryItem = readJson(retryFile);
writeFileSync(
  retryFile,
  JSON.stringify(
    {
      ...retryItem,
      title: "A failed request is retried three times, unless the failure is the caller's",
      summary: `${retryItem.summary} A 4xx is the exception: it is thrown at once, since asking again can't change it.`,
      cons: ["Worst case, a failure takes 4.2 s longer to show."],
      open: [],
      tests: [...retryItem.tests, { file: "test/retry.test.ts", name: "gives up at once on a 4xx", kind: "unit", proves: "A 404 is tried once.", mutation: "Remove the ClientError check: the test fails." }],
    },
    null,
    2,
  ),
);
must(cliJson(asAgent(retry.thread), ["commit", id, "--from", mine, "--note", "A 4xx is no longer retried"]), "the retry rewrite");

// A start T3 refused.
t3.setFail(["start"]);
await start("errors-say-what-failed", "Give 403 and 429 their own sentences.");
t3.setFail(false);

// In a thread that owns a branch cut from the tip as it now is, which verify:2 commits to and merges.
await start("dashboard-loading-and-failure", "The message says retry and there's nothing to press. Add the button.");

// A dive that landed. The user selected the cost under What it costs, and the agent answered from the code at the tip, in the dive's
// own thread.
const cost = "Worst case, a failure takes 4.2 s longer to show.";
const { dive } = await ui.startDive(id, { kind: "section", item: "retry-with-backoff", section: "risk", quote: cost });
for (const deadline = Date.now() + 20_000; ; await new Promise((r) => setTimeout(r, 150))) {
  const found = (await ui.item(id, "retry-with-backoff")).dives.find((d) => d.n === dive);
  if (found !== undefined && found.phase.kind !== "starting") break;
  if (Date.now() > deadline) throw new Error("timed out waiting for the dive's thread to start");
}
const diveThread = t3.started().at(-1).thread;
const diveFile = join(work, "dive.json");
writeFileSync(
  diveFile,
  JSON.stringify(
    {
      topic: "Where the 4.2 s comes from",
      answer: "The three waits add up to 4.2 s. A request that fails all four tries shows its failure that much later than it did on `main`.",
      detail: ["Each wait is four times the one before it:", "", "- 200 ms before the second try", "- 800 ms before the third", "- 3.2 s before the fourth", "", "The first try has no wait, so a request that works is no slower."].join("\n"),
      snippets: [{ file: "src/http/retry.ts", caption: "The waits, in the order `withRetry` takes them.", code: "const DELAYS = [200, 800, 3200];" }],
    },
    null,
    2,
  ),
);
const landed = cli(asAgent(diveThread), ["dive", id, "--from", diveFile]);
if (landed.code !== 0) throw new Error(`review dive failed: ${landed.stdout}${landed.stderr}`);
// The agent's turn is over once the dive has landed.
t3.finish(diveThread);

const view = await ui.until(id, (v) => v.threads.find((t) => t.n === retry.n)?.work?.state === "ahead", "the retry branch's commits to show");
console.log(`seeded ${id} "${view.review.title}": ${view.items.length} items, ${view.threads.length} threads, 1 dive, ${view.files.filter((f) => f.items.length === 0).length} uncovered files`);
for (const item of view.items) console.log(`  ${item.status.padEnd(9)} ${item.freshness.padEnd(8)} ${item.id}`);

const seed = { home, repo, state: statePath, review: id };
if (headless) {
  console.log(`\nThe headless server is up. Open ${server.url}\nCtrl+C stops it.`);
  console.log(`SEED ${JSON.stringify({ ...seed, url: server.url })}`);
  const stop = () => void server.stop().then(() => process.exit(0));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
} else {
  await server.stop();
  if (!noOpen) {
    const electron = createRequire(join(root, "package.json"))("electron");
    spawn(electron, [root], { env: { ...env, REVIEW_APP: "" }, detached: true, stdio: "ignore" }).unref();
    console.log(`\nOpened Review Assistant on ${home}.`);
  }
  console.log(`SEED ${JSON.stringify(seed)}`);
}
