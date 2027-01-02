/**
 * What two stored values are compared by. The server gives a mark back with its fields in another order than the page
 * sent them, and leaves out a field with no value, so neither says that anything changed.
 */
export const flat = (value: unknown): string => JSON.stringify(value, (_name, part: unknown) =>
  part !== null && typeof part === "object" && !Array.isArray(part) ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => (a < b ? -1 : 1))) : part);
