/** Locate an actual line in the retained, sanitised output. A truncated stack
 * or a count of failures doesn't identify a test. Never use this for readiness. */
export function failureLine(log: string | undefined): string | undefined {
  if (!log) return undefined;
  const lines = log.split("\n");
  return lines.find(line => /^\s*(?:[✖×✗❌]|not ok\b|FAIL(?:ED)?\b)\s+\S/.test(line) && !/^\s*✖ failing tests:\s*$/i.test(line))
    ?? lines.find(line => /^\s*(?:[\w.]*Error(?: \[[\w-]+\])?|error|fatal|panic):\s*\S/i.test(line));
}

/** Node repeats the failed test below its totals, beside the assertion and
 * stack. Prefer that occurrence to the one in the progress list. */
export function failureOffset(log: string, line: string): number {
  const details = log.indexOf("\n✖ failing tests:\n");
  if (details >= 0) {
    const repeated = log.indexOf("\n" + line + "\n", details);
    if (repeated >= 0) return repeated + 1;
  }
  return log.indexOf(line);
}

/** A display-only reading of a single Node spec/TAP report. Avoid combining
 * separate commands or inferring counts from partial output. */
export function testReport(log: string): string | undefined {
  const reports = log.match(/^(?:ℹ|#) tests \d+$/gm);
  if (reports?.length !== 1 || log.includes("… earlier output dropped")) return;
  const report = /^(ℹ|#) tests (\d+)\n\1 suites \d+\n\1 pass (\d+)\n\1 fail (\d+)\n\1 cancelled (\d+)\n\1 skipped (\d+)\n\1 todo (\d+)\n\1 duration_ms (\d+(?:\.\d+)?)$/m.exec(log);
  if (!report) return;
  const [, , total, passed, failed, cancelled, skipped, todo, duration] = report;
  if (![total, passed, failed, cancelled, skipped, todo].every(n => Number.isSafeInteger(Number(n))) ||
    Number(total) !== Number(passed) + Number(failed) + Number(cancelled) + Number(skipped) + Number(todo) ||
    !Number.isFinite(Number(duration))) return;
  const parts = [passed + " passed", failed + " failed"];
  if (Number(cancelled)) parts.push(cancelled + " cancelled");
  if (Number(skipped)) parts.push(skipped + " skipped");
  if (Number(todo)) parts.push(todo + " todo");
  return [...parts, Math.round(Number(duration)) + " ms"].join(" · ");
}
