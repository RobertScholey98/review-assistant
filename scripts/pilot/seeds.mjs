// One deletion and one narrow, plausible misstatement in a different
// item, verified against each historical patch before the first reading.
// These anchors apply only to this frozen set of drafts.
export const edits = {
  H01: [0, 1, "The text, size and weight are unchanged.", "The text and size are unchanged, and the label now uses a lighter weight."],
  H02: [0, 1, "and optional `params`", "and mandatory `params`"],
  H03: [1, 0, "A `-` message is read from stdin.", "A `-` message is recorded literally without consuming stdin."],
  H04: [2, 0, "Notices without an action pass through unchanged.", "Notices without an action also get the current review ID."],
  H05: [
    2,
    0,
    "The key is absent when there is no current revision, no parent, or no matching revision.",
    "The key is returned as null when there is no current revision, no parent, or no matching revision.",
  ],
  H06: [
    0,
    3,
    "repeated, or have Alt or Shift held are ignored.",
    "or have Alt or Shift held are ignored. Key repeats still toggle the sidebar.",
  ],
  H07: [1, 0, "including settled ones", "excluding settled ones"],
  H08: [5, 4, "external callers that omit it keep the old behaviour", "external callers that omit it are rejected too"],
  H09: [
    1,
    0,
    "and one without calls sectionHeading(id, null)",
    "and one without still calls sectionHeading(id, c.sections) with the full section list",
  ],
  H10: [
    3,
    2,
    "The result should be unchanged: requests with a null round are still skipped",
    "The result differs for requests with a null round, which now clear the remembered round",
  ],
  H11: [2, 1, "the pr.body Markdown source", "the rendered plain text of pr.body without Markdown formatting"],
  H12: [0, 2, "Thread diffs always pass false.", "Thread diffs use the cached diff value."],
};
