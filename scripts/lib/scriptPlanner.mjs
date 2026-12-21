/** A read-only turn on the real session path, with scripted grouping and no provider traffic. */
export function scriptPlanner(bridge) {
  const plans = new Map();
  const start = bridge.start.bind(bridge);
  bridge.start = async input => {
    const result = await start(input);
    if (result.kind === "started" && input.title === "Plan change requests") {
      if (input.agent?.access !== "read-only" || input.worktree) throw Error("Expected a read-only planner");
      const { outgoing, allowedWriters } = JSON.parse(input.message.split("\n").find(line=>line.startsWith('{"title":')));
      const groups = new Map();
      for (const row of outgoing) {
        const target = row.item ?? row.comment;
        if (!groups.has(target)) groups.set(target, []);
        groups.get(target).push(row.id);
      }
      const writers = allowedWriters && Array.from(groups.keys(), (_, index) => allowedWriters[index % allowedWriters.length].id);
      const text = JSON.stringify({ groups: [...groups.values()], writers, conflicts: [] });
      plans.set(result.thread, { kind: "text", text });
      bridge.finish(result.thread, false, text);
    }
    return result;
  };
  return plans;
}
