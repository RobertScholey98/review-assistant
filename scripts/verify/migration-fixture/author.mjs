import { git } from "../../lib/harness.mjs";
import { FORM, GAP, LAYOUT, MISSED, OFFLINE, TEST, UNCERTAIN } from "./repo.mjs";

// One zero-context hunk per edit. The fixture uses only simple paths, additions and modifications.
// Read both sides from Git, including the file whose working copy contains a different edit.
function evidence({ repo, base, tip }) {
  const diff = git(repo, "diff", "--no-renames", "--unified=0", base, tip);
  const edits = new Map();
  for (const patch of diff.split(/^diff --git /m).slice(1)) {
    const [header, ...hunks] = patch.split(/^@@ .*?@@.*\n/m);
    const file = /^\+\+\+ b\/(.+)$/m.exec(header)[1];
    // Keep enough surrounding source for the reader to see both the legacy
    // caller and its one-line edit, even though the import did not change.
    if (file === OFFLINE || file === MISSED) {
      const read = revision => git(repo, "show", revision + ":" + file);
      edits.set(file, [{ file, before: read(base), after: read(tip) }]);
      continue;
    }
    edits.set(file, hunks.map((hunk) => {
      const lines = hunk.split("\n");
      const side = (sign) => lines.filter((line) => line.startsWith(sign)).map((line) => line.slice(1)).join("\n") || null;
      return { file, before: side("-"), after: side("+") };
    }));
  }
  return edits;
}

const special = {
  [TEST]: {
    title: "Check the label returned by the form",
    summary: "The example throws if passing Fuel to the form returns a different label.",
    tests: [{ file: TEST, name: "Fuel label", kind: "unit", proves: "The shared form preserves Fuel as the label.", mutation: null }],
  },
  [FORM]: {
    title: "Give every screen a common way to read its label",
    summary: "The new `useSettingsForm` returns the supplied name as a label, just as the old store did.",
  },
  [LAYOUT]: {
    title: "Enable tabs on every settings screen",
    summary: "The shared layout adds `tabs: true` after copying the caller's settings.",
  },
  [MISSED]: {
    title: "Reports 07 still reads from the old store",
    summary: "Reports trims the label but still calls `formStore`.",
  },
  [OFFLINE]: {
    title: "Workshop keeps its offline drafts on the old store",
    summary: "Workshop 03 trims its label without switching to the new form.",
    whySource: "commit",
    why: "The migration commit says the team will move offline drafts first.",
  },
  [UNCERTAIN]: {
    title: "Telematics stops requesting mounted tabs",
    summary: "Tracking switches to the shared form and removes `keepMounted` from its layout.",
    whySource: "inference",
    why: "The commit gives no reason. I infer that leaving a tab could discard an edit.",
    open: ["Should tracking keep unsaved edits when switching tabs?"],
    route: "/settings/telematics",
  },
  [GAP]: {
    title: "Billing raises the tax rate",
    summary: "The rate changes from 20% to 21%.",
    open: ["Does the tax rate belong in this migration?"],
  },
};

export const answer = "Reports was missed. It should move too.";
export const revised = "Shared form and tabs";
export const purpose = "Move fleet settings to one form while keeping the labels each screen already shows.";
export const slug = (file) => file.split("/").at(-1).replace(/\.tsx?$/, "").replace(".", "-").toLowerCase();

// The renderer supplied the outline. Check its delivery separately at the bridge before using it here.
export function author(review, fixture, chapters, message, leaveGap) {
  const edits = evidence(fixture);
  const files = {};
  const items = [];
  const path = [];
  const outline = [];
  const put = (name, value) => { files[name] = { text: JSON.stringify(value) }; };
  for (const chapter of chapters) {
    const selected = chapter.files.filter((file) => !leaveGap || file !== GAP);
    if (!selected.length) continue;
    const n = outline.length + 1;
    const blurb = n === 1 ? "Read the shared form before looking at its callers."
      : selected.includes(GAP) ? "Check the unrelated billing change."
      : `Compare the ${chapter.title.toLowerCase()} screens with the shared pattern.`;
    outline.push({ n, title: chapter.title, blurb });
    const why = n === 1 ? "Start with the shared form" : selected.includes(GAP) ? "Check scope" : "Compare callers in one area";
    path.push({ why, items: selected.map(slug) });
    for (const file of selected) {
      const name = file.split("/").at(-1).split(".")[0].replace("Screen", " ");
      const words = special[file] ?? {
        title: `${name} reads its label from the shared form`,
        summary: "This screen passes its name to `useSettingsForm` and keeps the existing tab setting.",
      };
      const intent = file === OFFLINE ? { whyCommit: fixture.migration } : file !== MISSED ? {} : message.includes(answer)
        ? { whySource: "reviewer", why: "The reviewer says this screen should have moved too." }
        : { open: ["Should Reports also use the shared form?"] };
      const excerpts = edits.get(file).map((edit, i) => ({
        ...edit, caption: edits.get(file).length === 1 ? words.title : i ? "Read the fields used in this layout." : "Import the shared form.",
      }));
      items.push(slug(file));
      put(`items/${slug(file)}/item.json`, { chapter: n, ...words, ...intent, files: [file], excerpts });
    }
  }
  const consumers = [...edits.keys()].filter((file) => file.startsWith("src/screens/") && file !== MISSED && file !== OFFLINE);
  const guide = {
    purpose,
    attentionItems: [OFFLINE, MISSED, UNCERTAIN].map(slug),
    attention: "Workshop stays behind for offline drafts. Reports also stays behind. Check what happens to unsaved edits in Telematics.",
    explainers: [{
      id: "shared-form", title: "How screens read settings", summary: "The shared form replaces the old store in 298 screens.",
      body: "Each caller gives `useSettingsForm` its own name. The form returns that name as the label. Check tab behaviour separately because the layout controls it.",
      files: [FORM], items: consumers.map(slug),
    }],
  };
  const pr = { title: "Move settings screens to one form", body: "Adopt the shared form on 298 screens. Reports and Workshop still use the old store." };
  put("review.json", { format: 1, review, chapters: outline, items, path, guide, pr });
  return files;
}
