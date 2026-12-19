import { focused } from "../panes/windows"
/** Fit whole rows on opening and resizing. Scroll only the choices, never
 * the containing form, and leave keyboard navigation in charge once focused. */
export function showSelection(container: HTMLElement, selected: Element) {
  const sizes = new ResizeObserver(() => {
    container.style.maxHeight = "";
    const first = container.firstElementChild;
    if (first instanceof HTMLElement && container.scrollHeight > container.clientHeight) {
      // Use layout coordinates, independent of the portal's opening scale.
      let height = first.offsetHeight;
      for (const row of container.children) {
        if (!(row instanceof HTMLElement)) continue;
        const bottom = row.offsetTop + row.offsetHeight - first.offsetTop;
        if (bottom > container.clientHeight) break;
        height = bottom;
      }
      container.style.maxHeight = height + "px";
    }
    if (container.contains(focused(container))) return;
    const bounds = container.getBoundingClientRect();
    const item = selected.getBoundingClientRect();
    if (item.bottom > bounds.bottom) container.scrollTop += Math.ceil(item.bottom - bounds.bottom);
    else if (item.top < bounds.top) container.scrollTop -= Math.ceil(bounds.top - item.top);
  });
  // The parent owns the available height. Observing our own cap would hide
  // increases in available space.
  sizes.observe(container.parentElement!);
  return () => {
    sizes.disconnect();
    container.style.maxHeight = "";
  };
}
