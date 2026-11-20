import { useEffect, useState } from "react";
import type { BlobHash } from "../core/types";
import type { Api } from "./api";

/** Where an image stands: still loading, shown from an object URL, or not to be had. */
export type BlobState = { readonly kind: "loading" } | { readonly kind: "ready"; readonly url: string } | { readonly kind: "failed" };

const LOADING: BlobState = { kind: "loading" };

/**
 * A stored image as an object URL. An <img> can't send the bearer header, so the Api fetches the bytes and caches the
 * URL by hash for the life of the window; this hook only waits for it.
 */
export function useBlob(api: Api, hash: BlobHash | null): BlobState {
  const [state, setState] = useState<{ hash: BlobHash | null; blob: BlobState }>({ hash, blob: LOADING });
  useEffect(() => {
    if (hash === null) return;
    let live = true;
    void api.blobUrl(hash).then((url) => {
      if (live) setState({ hash, blob: url === null ? { kind: "failed" } : { kind: "ready", url } });
    });
    return () => {
      live = false;
    };
  }, [api, hash]);
  // A hash that changed shows as loading at once, never as the picture before it.
  return state.hash === hash ? state.blob : LOADING;
}

/** Whether the OS, or Settings through it, asks for dark. Diagrams come drawn once for each theme. */
export function useDark(): boolean {
  const [dark, setDark] = useState(() => matchMedia("(prefers-color-scheme: dark)").matches);
  useEffect(() => {
    const mql = matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => setDark(mql.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);
  return dark;
}
