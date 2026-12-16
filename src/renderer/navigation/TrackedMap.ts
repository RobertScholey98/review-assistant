/** Keep existing map consumers, including asynchronous updates after a page unmounts. */
export class TrackedMap<K, V> extends Map<K, V> {
  changed?: () => void;
  limit?: number;

  override set(key: K, value: V) {
    if (!this.has(key) || this.get(key) !== value) {
      if (this.limit) super.delete(key);
      super.set(key, value);
      if (this.limit && this.size > this.limit) super.delete(this.keys().next().value!);
      this.changed?.();
    }
    return this;
  }

  override delete(key: K) {
    const removed = super.delete(key);
    if (removed) this.changed?.();
    return removed;
  }

  override clear() {
    if (this.size) {
      super.clear();
      this.changed?.();
    }
  }
}
