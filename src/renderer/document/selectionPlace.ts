type Box = Pick<DOMRect, "top" | "right" | "bottom" | "left">;

/** Try the gaps between nearby words before letting a selection menu cover the next line. */
export function clearPlace(
  bounds: Box, anchor: Box, width: number, height: number, gap: number, words: readonly Box[],
): { left: number; top: number } | null {
  const centre = (anchor.left + anchor.right - width) / 2;
  const preferred = Math.max(bounds.left, Math.min(bounds.right - width, centre));
  let best: { left: number; top: number } | null = null;
  let distance = Infinity;
  for (const top of [anchor.bottom + gap, anchor.top - gap - height]) {
    if (top < bounds.top || top + height > bounds.bottom) continue;
    const line = words.filter((r) => r.top < top + height + 2 && r.bottom > top - 2);
    // The closest empty interval either contains the centre or begins at a word boundary.
    for (const left of [preferred, ...line.flatMap((r) => [r.right + gap, r.left - gap - width])]) {
      if (left < bounds.left || left + width > bounds.right) continue;
      if (line.some((r) => r.right + gap > left && r.left - gap < left + width)) continue;
      const shift = Math.abs(left - preferred);
      if (shift < distance && shift <= width) {
        best = { left, top };
        distance = shift;
      }
    }
  }
  return best;
}

/** Restrict measurement to neighbours of the selection, even on a long page with code samples. */
export function placeInDocument(node: HTMLElement, selected: Range, gap: number, edge: number) {
  const frame = node.offsetParent;
  const scroller = frame?.closest("[data-page-scroll]");
  if (!frame || !scroller || !frame.contains(selected.commonAncestorContainer)) return null;
  const viewport = scroller.getBoundingClientRect();
  const area = frame.getBoundingClientRect();
  const bounds = {
    left: Math.max(area.left, viewport.left) + edge, right: Math.min(area.right, viewport.right) - edge,
    top: viewport.top + edge, bottom: viewport.bottom - edge,
  };
  const words: Box[] = [];
  const walker = document.createTreeWalker(frame, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  const range = document.createRange();
  const add = (n: Node) => {
    if (node.contains(n)) return;
    if (n instanceof SVGSVGElement || n instanceof HTMLImageElement) words.push(n.getBoundingClientRect());
    if (n.nodeType !== Node.TEXT_NODE || !n.textContent?.trim() || n.parentElement?.closest(".sr-only")) return;
    range.selectNodeContents(n);
    for (const rect of range.getClientRects()) if (rect.width && rect.height) words.push(rect);
  };
  for (const before of [true, false]) {
    walker.currentNode = before ? selected.startContainer : selected.endContainer;
    add(walker.currentNode);
    for (let i = 0; i < 100; i++) {
      const n = before ? walker.previousNode() : walker.nextNode();
      if (!n) break;
      add(n);
    }
  }
  const place = clearPlace(bounds, selected.getBoundingClientRect(), node.offsetWidth, node.offsetHeight, gap, words);
  return place && { left: place.left - area.left, top: place.top - area.top };
}
