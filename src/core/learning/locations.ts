/** A mention in an answer. Its file and line numbers still need verification against the reviewed commit. */
export function* locationSpans(text: string) {
  const location = /(^|[\s(*`"'\[])(?:\.\/)?([\p{L}\p{M}\p{N}@_+.$/-]{1,400})(?::|#L)([1-9]\d{0,6})(?:-L?([1-9]\d{0,6}))?(?=$|[\s,;!?*`"'\])]|[.:](?![\p{L}\p{M}\p{N}_]))/gu;
  for (const match of text.matchAll(location)) {
    const file = match[2]!;
    const from = Number(match[3]);
    const to = Number(match[4] ?? match[3]);
    const start = match.index! + match[1]!.length;
    yield { file, from, to, start, end: match.index! + match[0].length };
  }
}
