/**
 * What two stored values are compared by. The server gives a mark back with its fields in another order than the page
 * sent them, and leaves out a field with no value, so neither says that anything changed.
 */
export const flat = (value: unknown): string => JSON.stringify(value, (_name, part: unknown) =>
  part !== null && typeof part === "object" && !Array.isArray(part) ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => (a < b ? -1 : 1))) : part);

/** One of a list as a part holds it while the list is read again: what it says, and where it stood when it was picked. */
export type Picked<T> = { readonly value: T; readonly at: number };

/**
 * Where a picked entry stands in the list as it is read now, or -1 when it is no longer there. Each reading makes new
 * objects of the same entries, so an entry is known by what it says. Of several that say the same, it is the one where
 * it was picked, and the first of them when that place holds another.
 */
export function pickedAt<T>(list: readonly T[], { value, at }: Picked<T>): number {
  const wanted = flat(value);
  const picked = (other: T | undefined) => other !== undefined && flat(other) === wanted;
  return picked(list[at]) ? at : list.findIndex(picked);
}
