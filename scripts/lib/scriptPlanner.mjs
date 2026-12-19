/** A read-only turn on the real session path, with scripted grouping and no provider traffic. */
export function scriptPlanner(bridge) {
  const plans = new Map();
  const start = bridge.start.bind(bridge);
  const answer = bridge.answer?.bind(bridge);
  const final = bridge.final?.bind(bridge);
  bridge.start = async input => {
    const result = await start(input);
    if (result.kind === "started" && input.title === "Plan change requests") {
      if (input.agent?.access !== "read-only" || input.worktree) throw Error("Expected a read-only planner");
      const { outgoing, allowedWriters } = JSON.parse(input.message.split("\n").at(-1));
      const groups = new Map();
      for (const row of outgoing) {
        const target = row.item ?? row.comment;
        if (!groups.has(target)) groups.set(target, []);
        groups.get(target).push(row.id);
      }
      const writers = allowedWriters && Array.from(groups.keys(), (_, index) => allowedWriters[index % allowedWriters.length].id);
      const text = JSON.stringify({ groups: [...groups.values()], writers, conflicts: [] });
      plans.set(result.thread, { kind: "text", text });
      bridge.finish(result.thread);
    }
    return result;
  };
  if (answer) bridge.answer = async (thread, run) => plans.has(thread) && bridge.statuses.get(thread)?.status.latestRunId === run
    ? { ok: true, data: plans.get(thread) } : answer(thread, run);
  else bridge.final = async (thread, ...rest) => plans.get(thread) ?? final?.(thread, ...rest) ?? null;
  return plans;
}
