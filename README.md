<img src="assets/icon.png" width="64" height="64" alt="">

# revdoc

revdoc opens its own Codex or Claude session to review a branch. [Install the runtime](docs/v2/preview.md#build-and-check-from-source), then run `npm start`. You can close T3 Code. From a linked checkout, `review handoff --title "Review the change" --base main --tip feature` starts an independent writer. Replace the branch names with your local refs.

See the [v2 walkthrough](docs/v2/preview.md#try-the-example), [design](docs/v2/README.md) and [delivery checklist](docs/v2/delivery.md).

## Running a project in a review

Open **Home → Projects** to add a Git repository or select a project from an existing review. **Edit** saves an optional setup command, a start command and a preview address locally for that repository. Setup runs before each start. Leave the fields blank to detect scripts from the reviewed checkout.

**Suggest setup** asks a model to fill in the three fields. It reads the repository and runs nothing. Check the commands before you save them, since text in a repository can steer a model. Nothing runs until you choose **Run application** in a review. The [preview guide](docs/v2/preview.md#let-a-model-suggest-the-setup) has the details.

You or an agent can also share a named launch command in the repository’s root `t3.json`. For example, a Vite project with an npm dev script can use this entry in its scripts list.

```json
{
  "scripts": [
    {
      "name": "Web",
      "command": "npm run dev -- --host 127.0.0.1 --port 5173",
      "previewUrl": "http://localhost:5173/dashboard"
    }
  ]
}
```

Open **Verify → Application** in the review to inspect the command and choose **Run application**. revdoc prefers your local setup, then eligible preview scripts in `t3.json`, then start scripts in `package.json`. It skips lifecycle hooks. Commands run in the reviewed checkout with your user permissions. Check them before running and keep secrets out of project settings.

If the start command reads `PORT`, a preview path such as `/dashboard` lets revdoc choose the port. A full localhost URL names the port the project usually uses. If another program has that port, for example a second copy of the project, the review's copy is followed to the port it gets. The command has to be able to move: it can read `PORT`, which then holds a free port, or try the next port as Vite does. A command that insists on the busy port, such as one with `--strictPort`, fails and the reason says so. The [preview guide](docs/v2/preview.md#when-the-usual-port-is-busy) has the details. Once the server is ready, items with a `route` open that page on the running app. **Pages in this review** lists all those links.

In the desktop app, a review on the private runtime opens these links in the **Browser** pane, a fourth pane beside Review, Diff and Chat. That covers the service link in **Verify → Application**, the **Pages in this review** list and the page link on an item. The query string and fragment are kept. Toggle the pane from **Browser** in the footer's pane controls. Each review remembers its width, whether it was open and its tabs. **F6** and **Shift+F6** move between the panes of the window you are in, this one included.

You can rearrange the four panes. Drag one by its header or its grip to another place in the row, onto another window, or outside every window to give it a window of its own. The grip also opens a menu with the same moves. Every window shows the same place in the review. Close a pane window and its panes go back to the main window, which always keeps one. Each review remembers its arrangement. A Browser page loads again when its pane changes window, or is hidden and shown after having a window to itself: its history and form text come back, but not what it held only in memory. The [preview guide](docs/v2/preview.md#arrange-the-panes) has the details and the limits.

To use your own browser instead, click a link with Cmd or Shift held (Ctrl or Shift on Windows and Linux), middle-click it, or choose the small **Open in your browser** button beside it. The pane has the same button for the page it shows. A plain browser and a review on the external bridge have no pane, and the links open a new tab in your browser as before.

The pane has back, forward, reload and stop, an address bar, up to eight tabs, viewport sizes for two phones, a tablet and a laptop, a screenshot that attaches to the chat and **Inspect the page** for DevTools. **More** holds **Reload without the cache** and **Clear cookies and site data**, and takes in the viewport sizes, the screenshot, **Inspect the page** and **Open in your browser** when the pane is narrow. A bare local address such as `localhost:3000/path` or `127.0.0.1:3000` gets `http://` and any other bare host gets `https://`. The bar does not search.

A link brings forward the tab already showing that page, or opens a new one. With eight tabs open it loads in the front tab and replaces its page. A window a page asks for opens as a tab, or is refused with a notice when eight are open.

With focus inside the page, Cmd/Ctrl+B, F6 and Shift+F6 still go to the app. Cmd/Ctrl+L focuses the address bar, Cmd/Ctrl+R reloads the page (with Shift, without the cache), Cmd/Ctrl+T opens a tab and Cmd/Ctrl+W closes the one in front. Every other key stays with the page.

Every page in the pane is treated as hostile. It has no Node, no preload and no access to the app's IPC, and it can't reach revdoc's own server. Each project's pages share one set of cookies and storage, apart from the app's and from every other project's, which lasts between launches. Only `http` and `https` addresses load. A page may write to the clipboard and is denied every other permission. Downloads and printing are off, and certificate errors are never bypassed. A page that floods its console is stopped with a notice and loaded again once. The [preview guide](docs/v2/preview.md#test-pages-in-the-browser-pane) has the full list, with the one gap in printing.

## Start a review

Use **New review** in the app, or run `review handoff --title "My changes" --base main --tip my-branch` from the checkout. revdoc starts an independent writer, and the command opens the app when no window is open. An outside agent can use the [start-review skill](skills/start-review/SKILL.md) to hand over context. The writer uses the [bundled instructions](skills/use-review/SKILL.md) and CLI for this installation.

Ask questions about a selection in **Learn**, leave feedback in the review and check sessions in **Work**. Open **Activity** to see recent notifications. You can close the calling tool after a successful handoff.

## Themes

Open **Settings → Appearance**. Pick the light and dark previews independently, or click a theme name to use both. **System** follows the device. **Reset colours** restores revdoc’s defaults and keeps your saved themes.

Use **Create theme** or duplicate a palette from its **…** menu. Choose colours with the swatches or enter hex values. **Custom CSS** accepts rules for the whole app, including detached panes. Target `.dark` or `:root:not(.dark)` for one appearance. External resources are blocked.

**Import theme** accepts T3 Code JSON and standalone VS Code JSON or JSONC files up to 256 KB. VS Code themes need an editor background. revdoc maps token rules to its five code highlighting groups. You can skip custom CSS when importing. **Export JSON** saves a theme in T3 Code’s format.

Press **⌘⌥A** on macOS or **Ctrl+Alt+A** on Windows and Linux to open Appearance with custom CSS paused. Add **Shift** to cycle System, Light and Dark.

## Upgrading from v1

Close v1 and start the regular v2 app. Use **Settle** or **Regenerate** on Home. [Upgrade details](docs/v2/preview.md#upgrading-from-v1) cover archived entries, moved branches and missing checkouts.

## Develop

The [v2 architecture guide](docs/v2/architecture.md) describes module ownership, allowed imports and the tests for each boundary.

Use Node 24.10 or later, Git and pnpm 10.33. Follow the [source setup](docs/v2/preview.md#build-and-check-from-source) before starting or packaging the app.

```
npm install          # installs, then builds dist/
npm run build        # esbuild and Vite build dist/
npm test             # vitest
npm run typecheck
npm start            # builds, then opens the app
npm run test:v2      # fast checks without a provider, runtime build or browser
npm run verify:v2    # offline regression checks including Chromium
npm run seed         # demo on a temporary v2 profile with a simulated writer
npm run verify:browser  # the Browser pane in the Electron app (scripts/verify/browser.mjs) against the application in scripts/verify/browser-fixture.mjs: page links, the controls, tabs, shortcuts and the right-click menu, what a page is refused, loads that fail or give no page, a new port, a crash, clearing site data and the pane after a reload
npm run verify:panes  # the review's panes reordered in the main window of the Electron app, by dragging and from the grip's menu: where a pane lands, what it keeps, widths and dividers, F6, a narrow window and the order after a reload
npm run verify:pane-windows  # panes in windows of their own, moved from the menu: what they keep, the windows staying in step, shortcuts, menus and dialogs in each, what a page is refused there, and closing, hiding, reloading and quitting
npm run verify:pane-drags  # panes dragged between windows and out to new ones: where they land, the label outside the windows, a Browser page's history and form text, refusals, and every way a drag can end
npm run verify:host  # the background host (scripts/verify/host.mjs): one host for two launches, a writer that keeps working through a closed window, a newer desktop replacing an older host, a refused and a forced stop, and the idle exit
npm run lint:skill   # the skill against the CLI, the validator, the issue codes and the voice rules
npm run lint:design  # renderer classes stay on the closed scales and colour tokens
npm run dist         # builds, then packages this platform's installer into release/
```

Run `npm run typecheck`, `npm test`, `npm run lint:skill`, `npm run lint:design` and `npm run verify:v2` before committing. The offline v2 checks use the app’s own writer protocol with simulated providers.

The desktop, the CLI and the [host](#the-review-command) share `review-assistant-v2` under `%APPDATA%` on Windows, `~/Library/Application Support` on macOS or `$XDG_CONFIG_HOME` (default `~/.config`) on Linux. Set `REVIEW_HOME` for a separate profile, which gets a host of its own. Existing v1 data and revision-specific preview profiles stay separate.

## Release

In the Actions tab, open **Release**, choose **Run workflow** on `master`, and pick a bump: patch, minor or major. The run takes the highest release tag (`0.0.1` and `v0.0.1` both count) and bumps it, so patch after `0.0.1` gives `0.0.2`.

The workflow tests on Windows, then builds a Windows installer and a macOS disk image and zip. Each runner packages the private runtime for its own CPU. The workflow publishes the installers and update feeds under the selected version tag. It leaves the checkout version unchanged in Git.

Automatic updates are off in v2. Install a new build manually to update. When you open the new build, it stops the [host](#the-review-command) that the old build left running and starts its own. If a writer, generation or test run is still active, it asks whether to restart now or quit, and it opens by itself when that work ends.

## The `review` command

`npm link` puts `review` on PATH. Use `review --help` to list commands. The writer uses the bundled CLI to read context, pull a working copy, commit items and reply to comments.

The review server runs in a background process, the host. A command starts the host when none is running, and opens no window. `review handoff` and `review new` also open the app when no window is open. Closing or quitting the app leaves reviews, writers and tests running in the host. `review host status` shows the host and `review host stop` stops it, and neither starts one. The host refuses to stop while a writer, generation or test run is active, unless you add `--force`. It exits by itself after ten minutes with nothing to do, unless a phone is paired. `review device` turns phone access on and pairs a phone. It is off until you turn it on, and [no phone app uses it yet](docs/v2/devices.md). The [architecture guide](docs/v2/architecture.md#host) has the details.

A thread the app starts also carries the command's own path in its first message, so an agent without `review` on PATH can still run it.

## The skill

The writer reads the bundled `skills/use-review/SKILL.md` for the installed version. Launching the desktop leaves your global Claude skills alone. An outside agent can use `skills/start-review/SKILL.md` to hand off work.

## Import a published guide

```
review import <guide.html> --project <repo folder> [--base <ref>] [--tip <ref>] [--title <t>] [--verdicts <file.json>] [--allow-missing-images]
```

- Save the guide's page with its `shots/` folder beside it. The importer reads each screenshot from that folder, and stops if one is missing unless you pass `--allow-missing-images`.
- `--base` and `--tip` name the branches the review follows from now on. Without them it compares the two commits the guide named, which never move.
- `--verdicts` takes the guide's saved verdicts as one JSON object keyed by item id, each value `{ "state": "approved" | "changes" | "none", "note": "…" }`. An approved item comes over approved. Every note that holds words comes over as a comment about its whole item: a Needs change note as a request, waiting in the open round for Send changes, and any other note as a plain comment, open on its item. A note longer than 4,000 characters stops the import and names the item.
- An import always makes a new review.

The guide's baked diffs, its file map and each item's `rev` fingerprint are left behind, because the app reads all three from git. The importer prints a warning for anything else it could not carry over, and the length and voice warnings an imported item draws.
