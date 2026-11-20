declare module "*.css";

/**
 * Vite's glob import: the modules a pattern matches, which may be none. Eager loads them with the chunk that asks;
 * otherwise each is a loader to call.
 */
interface ImportMeta {
  glob<T>(pattern: string, options: { readonly eager: true }): Record<string, T>;
  glob<T>(pattern: string): Record<string, () => Promise<T>>;
}
