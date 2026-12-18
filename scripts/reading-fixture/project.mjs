// The example project the reading seed reviews: a small alert-rules library with working `node --test` tests. `main`
// holds one comparison function. The `alert-rules` branch adds rule validation, config loading, a cooldown and alert
// wording, in two commits. The first commit carries a real bug: `Number(raw.threshold) || 5` turns a threshold of 0
// into 5, and the example config the branch ships relies on 0.

export const BASE = {
  "README.md": "# uptime-alerts\n\nTurns metric samples into alerts for the on-call channel.\n\nRun the tests with `npm test`.\n",
  "package.json": JSON.stringify({ name: "uptime-alerts", version: "0.3.0", private: true, type: "module", scripts: { test: "node --test" } }, null, 2) + "\n",
  ".gitignore": "node_modules/\n",
  "src/rules.js": `/** True when a sample is above the rule's threshold. */
export function shouldAlert(rule, value) {
  return value > rule.threshold;
}
`,
  "test/rules.test.js": `import { test } from "node:test";
import assert from "node:assert/strict";
import { shouldAlert } from "../src/rules.js";

test("alerts above the threshold, not at it", () => {
  assert.equal(shouldAlert({ threshold: 5 }, 6), true);
  assert.equal(shouldAlert({ threshold: 5 }, 5), false);
});
`,
};

/** The first commit on the branch: rules are checked and read from a config file. */
export const VALIDATE = {
  "src/validate.js": `const DEFAULT_THRESHOLD = 5;
const DEFAULT_COOLDOWN_MINUTES = 15;

/** Turns a rule from the config file into one the evaluator can trust, or throws with a message for the operator. */
export function validateRule(raw) {
  if (typeof raw.name !== "string" || raw.name.trim() === "") throw new Error("A rule needs a name.");
  const name = raw.name.trim();
  if (typeof raw.metric !== "string" || raw.metric === "") throw new Error(\`Rule "\${name}" needs a metric.\`);
  const threshold = Number(raw.threshold) || DEFAULT_THRESHOLD;
  if (threshold < 0) throw new Error(\`Rule "\${name}": threshold must be 0 or more.\`);
  const cooldownMinutes = raw.cooldownMinutes ?? DEFAULT_COOLDOWN_MINUTES;
  if (!Number.isInteger(cooldownMinutes) || cooldownMinutes < 0) throw new Error(\`Rule "\${name}": cooldownMinutes must be a whole number, 0 or more.\`);
  return { name, metric: raw.metric, threshold, cooldownMinutes };
}
`,
  "src/config.js": `import { validateRule } from "./validate.js";

/** Reads the alerts config: the channel to post to and the rules, each checked. */
export function loadConfig(text) {
  const raw = JSON.parse(text);
  if (!Array.isArray(raw.rules)) throw new Error("The config needs a rules list.");
  return { channel: raw.channel ?? "#ops-alerts", rules: raw.rules.map(validateRule) };
}
`,
  "config/alerts.example.json": JSON.stringify(
    {
      channel: "#ops-alerts",
      rules: [
        { name: "API errors", metric: "errors_per_minute", threshold: 20 },
        { name: "Payment failures", metric: "payment_failures", threshold: 0, cooldownMinutes: 5 },
        { name: "Queue backlog", metric: "queue_depth", threshold: 500, cooldownMinutes: 30 },
      ],
    },
    null,
    2,
  ) + "\n",
  "test/validate.test.js": `import { test } from "node:test";
import assert from "node:assert/strict";
import { validateRule } from "../src/validate.js";

test("keeps the threshold a rule gives", () => {
  assert.equal(validateRule({ name: "API errors", metric: "errors_per_minute", threshold: 20 }).threshold, 20);
});

test("uses the default threshold when none is given", () => {
  assert.equal(validateRule({ name: "API errors", metric: "errors_per_minute" }).threshold, 5);
});

test("rejects a negative threshold", () => {
  assert.throws(() => validateRule({ name: "API errors", metric: "errors_per_minute", threshold: -1 }), /threshold must be 0 or more/);
});

test("rejects a rule with no name", () => {
  assert.throws(() => validateRule({ name: "  ", metric: "errors_per_minute" }), /needs a name/);
});

test("keeps a cooldown of 0", () => {
  assert.equal(validateRule({ name: "Deploys", metric: "deploys", threshold: 1, cooldownMinutes: 0 }).cooldownMinutes, 0);
});

test("rejects a fractional cooldown", () => {
  assert.throws(() => validateRule({ name: "Deploys", metric: "deploys", cooldownMinutes: 2.5 }), /whole number/);
});
`,
  "test/config.test.js": `import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadConfig } from "../src/config.js";

test("posts to #ops-alerts when the config names no channel", () => {
  assert.equal(loadConfig('{"rules": []}').channel, "#ops-alerts");
});

test("refuses a config with no rules list", () => {
  assert.throws(() => loadConfig("{}"), /needs a rules list/);
});

test("reads the example config", () => {
  const config = loadConfig(readFileSync(new URL("../config/alerts.example.json", import.meta.url), "utf8"));
  assert.deepEqual(config.rules.map((r) => r.name), ["API errors", "Payment failures", "Queue backlog"]);
});
`,
};

/** The second commit: evaluation with a cooldown, and the words an alert is posted with. */
export const EVALUATE = {
  "src/rules.js": `/** True when a sample is above the rule's threshold. */
export function shouldAlert(rule, value) {
  return value > rule.threshold;
}

/**
 * The alerts a set of samples raises. \`lastFired\` maps a rule's name to when it last fired, and is updated in place so
 * the caller keeps it between runs. A rule that fired less than its cooldown ago stays quiet.
 */
export function evaluate(rules, samples, lastFired = new Map(), now = Date.now()) {
  const alerts = [];
  for (const rule of rules) {
    const value = samples[rule.metric];
    if (value === undefined || !shouldAlert(rule, value)) continue;
    const last = lastFired.get(rule.name);
    if (last !== undefined && now - last < rule.cooldownMinutes * 60_000) continue;
    lastFired.set(rule.name, now);
    alerts.push({ rule: rule.name, metric: rule.metric, value, threshold: rule.threshold });
  }
  return alerts;
}
`,
  "src/format.js": `/** The line posted to the channel for one alert. */
export function formatAlert(alert) {
  return \`\${alert.rule}: \${alert.metric} is \${alert.value}, above \${alert.threshold}\`;
}
`,
  "test/rules.test.js": `import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluate, shouldAlert } from "../src/rules.js";

const MINUTE = 60_000;
const rule = { name: "API errors", metric: "errors_per_minute", threshold: 5, cooldownMinutes: 15 };

test("alerts above the threshold, not at it", () => {
  assert.equal(shouldAlert({ threshold: 5 }, 6), true);
  assert.equal(shouldAlert({ threshold: 5 }, 5), false);
});

test("skips a rule whose metric has no sample", () => {
  assert.deepEqual(evaluate([rule], {}), []);
});

test("stays quiet inside the cooldown and fires again after it", () => {
  const fired = new Map();
  assert.equal(evaluate([rule], { errors_per_minute: 9 }, fired, 0).length, 1);
  assert.equal(evaluate([rule], { errors_per_minute: 9 }, fired, 5 * MINUTE).length, 0);
  assert.equal(evaluate([rule], { errors_per_minute: 9 }, fired, 15 * MINUTE).length, 1);
});

test("keeps a separate cooldown for each rule", () => {
  const other = { ...rule, name: "Queue backlog", metric: "queue_depth", threshold: 500 };
  const fired = new Map([["API errors", 0]]);
  assert.deepEqual(evaluate([rule, other], { errors_per_minute: 9, queue_depth: 900 }, fired, MINUTE).map((a) => a.rule), ["Queue backlog"]);
});
`,
  "test/format.test.js": `import { test } from "node:test";
import assert from "node:assert/strict";
import { formatAlert } from "../src/format.js";

test("names the rule, the metric, the value and the threshold", () => {
  assert.equal(formatAlert({ rule: "API errors", metric: "errors_per_minute", value: 12, threshold: 5 }), "API errors: errors_per_minute is 12, above 5");
});
`,
};

export const COMMITS = {
  base: "uptime-alerts 0.3: one comparison",
  validate: "Check alert rules and read them from a config file\n\nAn operator's typo in the config should fail at load with a message naming the rule, not at 3am with a TypeError.\nMissing thresholds fall back to 5 errors per minute, the value the on-call rota agreed.",
  evaluate: "Add a cooldown per rule and the alert wording\n\nOne bad minute should page once, not every minute until it recovers.",
};
