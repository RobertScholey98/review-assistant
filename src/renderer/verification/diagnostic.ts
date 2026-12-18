/** Locate an actual line in the retained, sanitised output. A truncated stack
 * or a count of failures doesn't identify a test. Never use this for readiness. */
export function failureLine(log: string | undefined): string | undefined {
  if (!log) return undefined;
  const lines = log.split("\n");
  return lines.find(line => /^\s*(?:[✖×✗❌]|not ok\b|FAIL(?:ED)?\b)\s+\S/.test(line) && !/^\s*✖ failing tests:\s*$/i.test(line))
    ?? lines.find(line => /^\s*(?:[\w.]*Error(?: \[[\w-]+\])?|error|fatal|panic):\s*\S/i.test(line));
}
