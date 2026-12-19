type Box = Pick<DOMRect, "left" | "right" | "top" | "bottom">

/** The gap between a row's label and its trailing metadata can look empty,
 * but it still belongs to the button. Try just beyond the whole row. Keep
 * the original text-safe spot if the pane has no room there. */
export function clearOfControls(
  words: Box, width: number, height: number, gap: number, line: number,
  controls: readonly Box[], find: (gap: number) => { left: number; top: number } | null,
) {
  let fallback = null
  let distance = gap
  for (let attempt = 0; attempt < 4 && distance <= gap + 3 * line; attempt++) {
    const spot = find(distance)
    if (!spot) {
      distance += line
      continue
    }
    fallback ??= spot
    const touching = controls.filter(row =>
      row.left < spot.left + width && row.right > spot.left &&
      row.top < spot.top + height && row.bottom > spot.top)
    if (!touching.length) return spot
    distance = gap + Math.max(...touching.map(row =>
      spot.top < words.top ? words.top - row.top : row.bottom - words.bottom))
  }
  return fallback
}

/** With no blank line nearby, keep a short, wrapped paragraph together.
 * Skip any links directly underneath it, but don't strand the actions
 * several paragraphs away from a selection in a long passage. */
export function besideParagraph(
  bounds: Box, words: Box, paragraph: Box, width: number, height: number,
  gap: number, line: number, controls: readonly Box[],
) {
  const left = Math.max(bounds.left, Math.min((words.left + words.right - width) / 2, bounds.right - width))
  const nearby = controls.filter(row => row.left < left + width && row.right > left)
  for (const below of [true, false]) {
    const edge = below ? words.bottom : words.top
    let start = below ? Math.max(edge, paragraph.bottom) : Math.min(edge, paragraph.top)
    // Allow two wrapped lines and the pair of saved explanation links.
    for (let attempt = 0; attempt < 4 && Math.abs(start - edge) <= 5 * line; attempt++) {
      const top = below ? start + gap : start - gap - height
      if (top < bounds.top || top + height > bounds.bottom) break
      const row = nearby.find(r => r.bottom > top && r.top < top + height)
      if (!row) return { left, top }
      start = below ? row.bottom : row.top
    }
  }
  return null
}

/** When neither adjacent line is empty, keep the selected passage in view.
 * A tall selection can still leave space beside it in a split diff. */
export function besideSelection(bounds: Box, words: Box, width: number, height: number, gap: number) {
  const last = bounds.bottom - height
  const left = Math.max(bounds.left, Math.min((words.left + words.right - width) / 2, bounds.right - width))
  const below = words.bottom + gap
  const above = words.top - height - gap
  if (below <= last) return { left, top: below }
  if (above >= bounds.top) return { left, top: above }

  const top = Math.max(bounds.top, Math.min(last, words.top))
  if (words.right + gap + width <= bounds.right) return { left: words.right + gap, top }
  if (words.left - gap - width >= bounds.left) return { left: words.left - gap - width, top }

  // The selection spans the viewport. Cover as little of its nearer end
  // as possible and keep every action accessible.
  return { left, top: bounds.bottom - words.bottom >= words.top - bounds.top ? last : bounds.top }
}
