/**
 * A ResizeObserver that follows its nodes from window to window. The browser's own reports only as the window that made
 * it draws a frame, so one made by an idle main window says nothing of a node in another. This one has the browser's
 * observer made in the window each node is in. It takes the place of the global, so the app's many uses and the
 * libraries' all get it; main.tsx imports it before anything that might make one.
 */
const Native = typeof window === "undefined" ? undefined : window.ResizeObserver;
const live = new Set<FollowingResizeObserver>();

class FollowingResizeObserver implements ResizeObserver {
  readonly #callback: ResizeObserverCallback;
  readonly #byWindow = new Map<Window, ResizeObserver>();
  readonly #targets = new Map<Element, { native: ResizeObserver; options: ResizeObserverOptions | undefined }>();
  constructor(callback: ResizeObserverCallback) { this.#callback = callback; }

  observe(node: Element, options?: ResizeObserverOptions) {
    this.unobserve(node);
    const view = node.ownerDocument.defaultView ?? window;
    let native = this.#byWindow.get(view);
    if (!native) {
      const Observer = view === window ? Native! : (view as Window & typeof globalThis).ResizeObserver;
      native = new Observer(entries => this.#callback(entries, this));
      this.#byWindow.set(view, native);
    }
    this.#targets.set(node, { native, options });
    live.add(this);
    native.observe(node, options);
  }
  unobserve(node: Element) {
    const native = this.#targets.get(node)?.native;
    native?.unobserve(node);
    this.#targets.delete(node);
    // An observer can outlive many windows, and one it still knew by name could never be freed.
    if (![...this.#targets.values()].some(target => target.native === native)) for (const [view, made] of this.#byWindow) if (made === native) this.#byWindow.delete(view);
    if (!this.#targets.size) live.delete(this);
  }
  disconnect() {
    for (const native of this.#byWindow.values()) native.disconnect();
    this.#byWindow.clear();
    this.#targets.clear();
    live.delete(this);
  }
  /** Watches whatever in `container` has come to another window from there. */
  resettle(container: Element) {
    for (const [node, { options }] of [...this.#targets]) if (container.contains(node)) this.observe(node, options);
  }
}

export const resettleObservers = (container: Element) => { for (const observer of [...live]) observer.resettle(container); };

if (Native) window.ResizeObserver = FollowingResizeObserver;
