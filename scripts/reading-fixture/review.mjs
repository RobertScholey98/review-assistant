// The words of the example review: two chapters and five items over the `alert-rules` branch of project.mjs. Each
// item.json follows the working-copy format in src/core/workingCopy.ts and its `story` follows src/core/reading.ts.
// `commits` are the full ids of the branch's two commits, so the cooldown item can cite the message its reason is in.

export function reviewFiles({ commits }) {
  const chapters = [
    { n: 1, title: "Checking rules before they run", blurb: "Rules from the config file are checked once, at load, and one check changes a value it should keep." },
    { n: 2, title: "Running rules and posting alerts", blurb: "Which samples raise an alert, how often a rule may repeat itself, and the line the channel sees." },
  ];

  const items = {
    "zero-threshold": {
      chapter: 1,
      title: "The first five payment failures go unnoticed",
      visible: true,
      ruling: "not-ruled",
      summary:
        "Imagine a single payment fails. The example rule says to alert on the first failure. Once the app loads that rule, it takes six failures in the same sample to trigger an alert.",
      why: null,
      open: ["Should a threshold that is not a number be refused at load, like a fractional cooldown is?"],
      excerpts: [
        { file: "src/validate.js", caption: "`||` falls back on any falsy value: a missing threshold, `NaN` and 0 alike.", before: null, after: "  const threshold = Number(raw.threshold) || DEFAULT_THRESHOLD;\n  if (threshold < 0) throw new Error(`Rule \"${name}\": threshold must be 0 or more.`);" },
        { file: "config/alerts.example.json", caption: "The example config relies on 0 meaning any failure.", before: null, after: "      \"name\": \"Payment failures\",\n      \"metric\": \"payment_failures\",\n      \"threshold\": 0,\n      \"cooldownMinutes\": 5" },
        { file: "src/validate.js", caption: "Two lines below, the cooldown uses `??`, which keeps 0.", before: null, after: "  const cooldownMinutes = raw.cooldownMinutes ?? DEFAULT_COOLDOWN_MINUTES;" },
      ],
      tests: [
        { file: "test/validate.test.js", name: "uses the default threshold when none is given", kind: "unit", proves: "A rule with no threshold gets 5. It does not cover a threshold of 0.", mutation: null },
        { file: "test/validate.test.js", name: "rejects a negative threshold", kind: "unit", proves: "The `< 0` check runs after the fallback, so -1 is refused.", mutation: null },
        { file: "test/config.test.js", name: "reads the example config", kind: "unit", proves: "The example config loads. It checks rule names only, so the changed threshold passes unnoticed.", mutation: null },
      ],
      steps: {
        setup: null,
        do: ["In the checkout, run `node --input-type=module -e \"import {loadConfig} from './src/config.js'; import {readFileSync} from 'node:fs'; console.log(loadConfig(readFileSync('config/alerts.example.json','utf8')).rules[1])\"`."],
        see: "The `Payment failures` rule prints with `threshold: 5`, although the file says 0.",
      },
      evidenceLead: "code",
      files: ["src/validate.js", "config/alerts.example.json"],
      fileNotes: { "config/alerts.example.json": "New: three example rules, one with a threshold of 0." },
      sections: [],
      story: {
        blocks: [
          { kind: "paragraph", text: "An operator writes alert rules in a JSON file. When the service starts, `loadConfig` passes each rule through `validateRule`, which checks it and fills in defaults. The threshold is the value a sample must go above before the rule fires." },
          { kind: "excerpt", index: 0 },
          {
            kind: "example",
            title: "What a rule's threshold becomes after loading",
            cases: [
              { label: "A threshold is given", input: "{ \"threshold\": 20 }", after: "threshold 20. An alert at 21 errors a minute.", explanation: "The normal case, and the one the tests cover." },
              { label: "No threshold", input: "{ }", after: "threshold 5, the agreed default.", explanation: "This is what the fallback is for." },
              { label: "Threshold of 0", input: "{ \"threshold\": 0 }", before: "On main there was no loader. A hand-built rule with threshold 0 alerted on the first failure.", after: "threshold 5. The first five failures in a sample raise nothing.", explanation: "0 is falsy, so `||` discards it. This is the bug." },
              { label: "A typo", input: "{ \"threshold\": \"2O\" }", after: "threshold 5, with no message.", explanation: "`Number(\"2O\")` is `NaN`, which is also falsy. Every other bad value in this function throws." },
            ],
          },
          { kind: "excerpt", index: 1 },
          { kind: "paragraph", text: "Here’s the rule as it ships. Its threshold is explicitly set to 0. The loader quietly changes that to 5." },
          { kind: "excerpt", index: 2 },
          { kind: "inference", text: "The test for cooldown deliberately preserves 0. I suspect the different treatment of threshold is accidental." },
          {
            kind: "detail",
            title: "Why `||` and `??` behave differently here",
            text: "`a || b` gives `b` whenever `a` is falsy: `undefined`, `null`, `NaN`, `\"\"`, `false` or 0. `a ?? b` gives `b` only when `a` is `null` or `undefined`. For a count or a limit, 0 is a real value, so `??` is the operator that matches \"use the default when it is missing\".\n\n`Number(raw.threshold)` adds a second trap. `Number(undefined)` is `NaN`, so the code cannot simply swap `||` for `??`: a missing threshold would then become `NaN`, every comparison with `NaN` is false, and the rule would never fire. The check has to look at the raw value first.",
          },
          {
            kind: "concern",
            text: "A threshold of 0 is silently raised to 5, so the example `Payment failures` rule ignores up to five failed payments. Tests do not cover 0, and the example config test only checks names.",
            fix: "In `validateRule`, use the default only when `raw.threshold` is missing. Preserve 0 and use `Number.isFinite` to reject invalid numbers. Add tests for zero, a typo and the example payment rule.",
          },
        ],
        docs: [
          { term: "??", url: "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Operators/Nullish_coalescing" },
          { term: "||", url: "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Operators/Logical_OR" },
          { term: "Number.isFinite", url: "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Number/isFinite" },
        ],
        cases: [
          "Does `validateRule` keep a threshold of 0?",
          "Does `validateRule` refuse a threshold of `\"2O\"` with a message naming the rule?",
          "Does loading the example config give `Payment failures` a threshold of 0?",
          "Does a rule with threshold 0 fire on a sample of 1?",
        ],
        learn: [
          "Which values does `||` treat as missing that `??` does not?",
          "Why can't the fix be a straight swap of `||` for `??` on this line?",
        ],
        knowledge: ["In config parsing, a default is applied with `??` or an explicit `== null` check, never `||`, because 0 is a meaningful limit."],
      },
    },

    "rule-checks": {
      chapter: 1,
      title: "A bad rule stops the config loading, with a message naming the rule",
      visible: true,
      ruling: "not-ruled",
      summary:
        "Each rule must have a name and a metric. A negative threshold, and a cooldown that is not a whole number of minutes, are refused. The error names the rule, so an operator can find the line in the file.",
      why: "The first commit's message says a typo should fail at load with the rule's name, not later with a `TypeError` during an incident.",
      whySource: "commit",
      whyCommit: commits.validate,
      excerpts: [
        { file: "src/validate.js", caption: "Each check throws with the rule's name.", before: null, after: "  if (typeof raw.metric !== \"string\" || raw.metric === \"\") throw new Error(`Rule \"${name}\" needs a metric.`);\n  const threshold = Number(raw.threshold) || DEFAULT_THRESHOLD;\n  if (threshold < 0) throw new Error(`Rule \"${name}\": threshold must be 0 or more.`);\n  const cooldownMinutes = raw.cooldownMinutes ?? DEFAULT_COOLDOWN_MINUTES;\n  if (!Number.isInteger(cooldownMinutes) || cooldownMinutes < 0) throw new Error(`Rule \"${name}\": cooldownMinutes must be a whole number, 0 or more.`);" },
      ],
      tests: [
        { file: "test/validate.test.js", name: "rejects a rule with no name", kind: "unit", proves: "A blank name is refused, after trimming.", mutation: null },
        { file: "test/validate.test.js", name: "rejects a fractional cooldown", kind: "unit", proves: "2.5 minutes is refused rather than rounded.", mutation: null },
        { file: "test/validate.test.js", name: "keeps a cooldown of 0", kind: "unit", proves: "0 is a valid cooldown and survives the default.", mutation: null },
      ],
      steps: { setup: null, do: ["In the checkout, run `npm test`."], see: "All tests pass, including the three rule checks." },
      evidenceLead: "tests",
      files: ["src/validate.js", "test/validate.test.js"],
      story: {
        blocks: [
          { kind: "paragraph", text: "Before this branch a rule was a plain object and nothing checked it. A missing metric would only show up when the evaluator read `samples[undefined]` and quietly skipped the rule." },
          { kind: "excerpt", index: 0 },
          { kind: "detail", title: "What is not checked", text: "The metric name is not checked against the metrics the service actually collects, so a misspelt metric loads fine and never fires. That needs a list of known metrics the library does not have yet, so it is outside this change." },
        ],
        cases: ["Does a rule with a missing metric fail with the rule's name in the message?"],
      },
    },

    "cooldown": {
      chapter: 2,
      title: "A rule that fires stays quiet for its cooldown, 15 minutes by default",
      visible: true,
      ruling: "not-ruled",
      summary:
        "`evaluate` now remembers when each rule last fired and skips it until its cooldown has passed. The caller keeps that memory in a `Map` and passes it in on each run. One bad minute pages once, not every minute until it recovers.",
      why: "The second commit's message gives the reason: one bad minute should page once. Keeping the `Map` outside the function leaves `evaluate` free of hidden state, so a test can drive it with fixed times.",
      whySource: "commit",
      whyCommit: commits.evaluate,
      notRuled: ["The cooldown runs from when the rule last fired, even if the metric recovered in between."],
      open: ["If a metric recovers and breaks again within the cooldown, should the second break alert?"],
      excerpts: [
        { file: "src/rules.js", caption: "The rule is skipped while its last alert is younger than its cooldown.", before: null, after: "    if (value === undefined || !shouldAlert(rule, value)) continue;\n    const last = lastFired.get(rule.name);\n    if (last !== undefined && now - last < rule.cooldownMinutes * 60_000) continue;" },
      ],
      tests: [
        { file: "test/rules.test.js", name: "stays quiet inside the cooldown and fires again after it", kind: "unit", proves: "Fires at 0, not at 5 minutes, and again at exactly 15.", mutation: null },
        { file: "test/rules.test.js", name: "keeps a separate cooldown for each rule", kind: "unit", proves: "One rule's cooldown does not silence another.", mutation: null },
        { file: "test/rules.test.js", name: "skips a rule whose metric has no sample", kind: "unit", proves: "A missing sample is not treated as 0.", mutation: null },
      ],
      steps: { setup: null, do: ["In the checkout, run `node --test test/rules.test.js`."], see: "Four passing tests, including the cooldown timeline." },
      evidenceLead: "tests",
      files: ["src/rules.js", "test/rules.test.js"],
      story: {
        blocks: [
          { kind: "paragraph", text: "Samples arrive every minute. Without a cooldown, an error spike lasting ten minutes would post ten alerts. With the default of 15 minutes, it posts one." },
          {
            kind: "example",
            title: "API errors above 5 for twenty minutes, cooldown 15",
            cases: [
              { label: "10:00", input: "9 errors a minute, no earlier alert", after: "Alert posted. Last fired: 10:00." },
              { label: "10:05", input: "9 errors a minute", after: "Quiet. 5 minutes since the last alert." },
              { label: "10:15", input: "9 errors a minute", after: "Alert posted. Exactly 15 minutes have passed, and the check is `<`, not `<=`." },
              { label: "10:08 after a recovery", input: "Back to 2 at 10:06, then 9 at 10:08", after: "Quiet. The cooldown still runs from 10:00.", explanation: "This is the open question: the recovery does not reset the clock." },
            ],
          },
          { kind: "excerpt", index: 0 },
          { kind: "inference", text: "The `Map` is updated in place. A caller that builds a new `Map` on each run would lose the cooldown entirely and get one alert per minute again. The function comment says to keep it, but nothing enforces it." },
          { kind: "detail", title: "Why time is a parameter", text: "`now` defaults to `Date.now()` but can be passed in. The tests pass 0, 5 and 15 minutes directly, which is how they check the boundary without waiting or faking the clock." },
        ],
        docs: [{ term: "Map", url: "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Map" }],
        cases: ["Does a rule with `cooldownMinutes: 0` alert on every run?", "Does a metric that recovers and breaks again inside the cooldown stay quiet?"],
        learn: ["Why does keeping `lastFired` outside `evaluate` make the cooldown easy to test?"],
        knowledge: ["Functions that depend on the time take `now` as a parameter with a `Date.now()` default, so tests pass fixed times."],
      },
    },

    "config-channel": {
      chapter: 2,
      title: "Alerts go to #ops-alerts unless the config names a channel",
      visible: true,
      ruling: "not-ruled",
      summary: "`loadConfig` reads the config file, checks every rule, and posts to `#ops-alerts` when the file has no `channel`. A file without a `rules` list is refused.",
      excerpts: [{ file: "src/config.js", caption: "The channel default, and every rule through the checks.", before: null, after: "  return { channel: raw.channel ?? \"#ops-alerts\", rules: raw.rules.map(validateRule) };" }],
      tests: [
        { file: "test/config.test.js", name: "posts to #ops-alerts when the config names no channel", kind: "unit", proves: "The default channel applies.", mutation: null },
        { file: "test/config.test.js", name: "refuses a config with no rules list", kind: "unit", proves: "An empty object fails with a clear message.", mutation: null },
      ],
      steps: { setup: null, do: ["In the checkout, run `node --test test/config.test.js`."], see: "Three passing tests." },
      evidenceLead: "code",
      files: ["src/config.js", "test/config.test.js"],
    },

    "alert-wording": {
      chapter: 2,
      title: "An alert reads as the rule, the metric, its value and the threshold",
      visible: true,
      ruling: "not-ruled",
      summary: "Each alert is posted as one line, such as `API errors: errors_per_minute is 12, above 5`. The rule's name comes first, so the channel reads as a list of what broke.",
      excerpts: [{ file: "src/format.js", caption: "One line per alert.", before: null, after: "  return `${alert.rule}: ${alert.metric} is ${alert.value}, above ${alert.threshold}`;" }],
      tests: [{ file: "test/format.test.js", name: "names the rule, the metric, the value and the threshold", kind: "unit", proves: "The exact wording of one alert.", mutation: null }],
      steps: { setup: null, do: ["In the checkout, run `node --test test/format.test.js`."], see: "One passing test with the expected line." },
      evidenceLead: "tests",
      files: ["src/format.js", "test/format.test.js"],
    },
  };

  const manifest = {
    format: 1,
    chapters,
    items: Object.keys(items),
    path: [
      { why: "The bug first", items: ["zero-threshold"] },
      { why: "What loading checks", items: ["rule-checks", "config-channel"] },
      { why: "When alerts fire", items: ["cooldown", "alert-wording"] },
    ],
    pr: {
      title: "Check alert rules at load and add a cooldown",
      body: "Rules are now read from a JSON config and checked when the service starts. A bad rule fails with its name in the message. Each rule fires at most once per cooldown, 15 minutes by default, and alerts are posted as one readable line.\n\nKnown issue: a threshold of 0 is currently replaced by the default of 5.\n\nChecked with `npm test`.",
    },
    guide: {
      purpose: "Operators can write alert rules in a config file, find their mistakes at start-up, and get one alert per incident rather than one a minute.",
      approach: "`loadConfig` passes each rule through `validateRule`, which checks it and fills in defaults. `evaluate` compares samples with thresholds and remembers when each rule last fired.",
      attention: "One default is applied with `||`, so a threshold of 0 becomes 5. The example config depends on 0, so this needs fixing before merge.",
      attentionItems: ["zero-threshold"],
      explainers: [
        {
          id: "rule-journey",
          title: "From config line to posted alert",
          summary: "A rule is checked once at load, then compared with every sample.",
          body: "1. `loadConfig` parses the JSON and maps each rule through `validateRule`.\n2. `validateRule` refuses bad rules and fills in the threshold and cooldown defaults.\n3. Each minute, `evaluate` compares the samples with each rule and skips rules still in their cooldown.\n4. `formatAlert` turns each alert into the line the channel sees.",
          files: ["src/config.js", "src/validate.js", "src/rules.js", "src/format.js"],
          items: ["zero-threshold", "rule-checks", "cooldown", "config-channel", "alert-wording"],
        },
      ],
    },
  };
  return { manifest, items };
}
