// Runs in place of Claude Code with an empty test HOME. No network or model.
// Exercise the real SDK's initialization, input gate and message stream.
import { createInterface } from "node:readline";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { strict as assert } from "node:assert";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const blocked = process.argv.includes("--model=claude-opus-5-6");
const model = blocked ? "claude-opus-5-6" : "claude-sonnet-5-6";
const usage = {
  rate_limits_available: true,
  subscription_type: "max",
  rate_limits: {
    seven_day: { utilization: blocked ? 65 : 10, resets_at: new Date(Date.now() + 60000).toISOString() },
    spend: { enabled: false },
    extra_usage: { is_enabled: false },
  },
};
const controls = {
  initialize: {
    account: { apiProvider: "firstParty", apiKeySource: "none" },
    fast_mode_state: "off",
    current_permission_mode: "dontAsk",
    commands: [],
    models: [],
  },
  get_settings: {
    applied: { model, effort: blocked ? "high" : "medium" },
    effective: { disableAllHooks: true, autoMemoryEnabled: false },
  },
  mcp_status: { mcpServers: [] },
  get_usage: usage,
};
const record = (text) => appendFileSync(join(process.env.HOME, "fixture.log"), text + "\n");
record("open " + process.ppid);
assert(process.argv.includes("--output-format"));
assert(process.argv.includes("--model=" + model));
assert(process.argv.includes("--effort=" + controls.get_settings.applied.effort));
assert(process.argv.includes("--restricted"));
assert(process.argv.includes("--tools="));
for await (const line of createInterface({ input: process.stdin })) {
  const msg = JSON.parse(line);
  if (msg.type === "control_request") {
    const key = msg.request.subtype;
    record(key);
    send({
      type: "control_response",
      response: { subtype: "success", request_id: msg.request_id, response: controls[key] ?? {} },
    });
  } else if (msg.type === "user") {
    const text = msg.message.content;
    const input = JSON.parse(text.split("\n").at(-1));
    const stage = input.observations ? "editor" : input.inventory ? "comparison" : "inventory";
    record(stage);
    const facts = "The input gains rounded corners independently of the border colour.";
    let answer;
    if (stage === "inventory") {
      assert(!text.includes("Input border contrast"));
      const ids = input.files.flatMap((f) => f.blocks.map((b) => b.id));
      answer = {
        effects: [{ id: "radius", reason: facts, kind: "behaviour", evidence: ids, requests: [] }],
        requests: [],
        unchecked: [],
      };
    } else if (stage === "comparison") {
      assert(text.includes("Input border contrast"));
      const items = Object.fromEntries(
        input.items.map((x) => [x.id, ["supported", x.evidence, "The CSS contains the stated edit."]]),
      );
      answer = {
        effects: { radius: [["behaviour", "unexplained", "*", [], null, null, "Neither summary mentions the radius."]] },
        items,
      };
    } else {
      assert(input.observations[0].subject === "edit/radius/1");
      answer = {
        cards: [{ refs: [1], reason: "The corner radius changes to 8px. Check this separately from the border colour." }],
      };
    }
    send({ type: "system", subtype: "init", model, apiKeySource: "none", tools: [], mcp_servers: [] });
    send({ type: "stream_event", event: { type: "message_start" } });
    send({ type: "stream_event", event: { type: "message_delta", delta: { stop_reason: "end_turn" } } });
    send({
      type: "result",
      subtype: "success",
      num_turns: 1,
      is_error: false,
      result: JSON.stringify(answer),
      stop_reason: "end_turn",
      modelUsage: { [model]: {} },
    });
  }
}
