import { ArrowRight, Search } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import type { ImportIndex, ImportLocation } from "../../core/history/types";
import type { ReviewId } from "../../core/types";
import type { Api } from "../api";
import { backShortcut } from "../navigation/keys";
import { viewOf } from "../panes/windows";

type Entry = ImportIndex["imports"][number];
type Match = Entry & { target: ImportLocation };

export function ImportPicker({ api, review, path, revision, pane, close, follow }: {
  api: Pick<Api, "imports">;
  review: ReviewId;
  path: string;
  revision: string;
  pane: RefObject<HTMLDivElement | null>;
  close: () => void;
  follow: (path: string, line: number) => void;
}) {
  const search = useRef<HTMLInputElement>(null);
  const rows = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState(() => {
    const selected = viewOf(pane.current).getSelection();
    const word = selected?.toString().trim();
    return word && selected?.anchorNode && pane.current?.contains(selected.anchorNode) &&
      /^[\p{ID_Start}_$][\p{ID_Continue}$]{0,120}$/u.test(word) ? word : "";
  });
  const [data, setData] = useState<ImportIndex>();
  const [problem, fail] = useState("");
  const [attempt, refresh] = useState(0);
  useEffect(() => {
    let cancelled = false;
    fail("");
    void api.imports(review, path, revision).then(result => {
      if (cancelled) return;
      if (!result.ok) return fail(result.error.message);
      if (result.data.revision !== revision || result.data.path !== path) return fail("The file changed. Open its current revision.");
      setData(result.data);
    }).catch(() => { if (!cancelled) fail("Couldn’t read this file’s imports. Check the connection and try again."); });
    return () => { cancelled = true; };
  }, [api, review, path, revision, attempt]);

  const term = filter.trim().toLowerCase();
  const matches = (data?.imports ?? []).filter(row =>
    [row.local, row.imported, row.from, row.target?.path].some(field => field?.toLowerCase().includes(term)));
  const found = matches.filter((row): row is Match => !!row.target);
  const unavailable = matches.filter(row => !row.target);
  function followImport(row: Match) {
    close();
    follow(row.target.path, row.target.line);
  }
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent size="form" data-import-picker data-no-dive initialFocus={search} finalFocus={pane}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
        const buttons = Array.from(rows.current?.querySelectorAll<HTMLButtonElement>("[data-follow-import]") ?? []);
        const target = event.target as HTMLButtonElement;
        const at = buttons.indexOf(target);
        if (at < 0 && event.target !== search.current) return;
        event.preventDefault();
        const next = event.key === "ArrowDown" ? at + 1 : at < 0 ? buttons.length - 1 : at - 1;
        (buttons[next] ?? search.current)?.focus();
      }}>
      <DialogHeader heading="Follow an import" />
      <div className="grid gap-3 px-4 pt-3">
        <DialogDescription className="text-xs text-fg-muted wrap-anywhere">
          <code className="text-fg">{path}</code> · <code>{revision.slice(0, 8)}</code>
        </DialogDescription>
        <div className="relative">
          <Search aria-hidden className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-fg-muted" />
          <Input ref={search} data-import-filter spellCheck={false} className="pl-8"
            aria-label="Find an imported symbol or file" placeholder="Find a symbol or file" value={filter}
            onFocus={e => e.currentTarget.select()} onChange={e => setFilter(e.currentTarget.value)}
            onKeyDown={e => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && found.length === 1) {
                e.preventDefault();
                followImport(found[0]!);
              }
            }} />
        </div>
      </div>
      <DialogBody ref={rows}>
        {!data && (problem ? <div className="grid justify-items-start gap-2">
          <p role="alert" className="wrap-anywhere text-danger">{problem}</p>
          <Button variant="outline" size="xs" onClick={() => refresh(attempt + 1)}>Check again</Button>
        </div> : <p role="status" className="text-fg-muted">Reading imports from Git…</p>)}
        {data && <>
          <p role="status" className="text-xs text-fg-muted">
            {found.length ? (found.length === 1 ? "1 local definition" : found.length + " local definitions") + " · " + backShortcut + " returns to this file."
              : !data.imports.length ? "No named imports in this file."
              : !matches.length ? "No matching symbols or files." : "No local definitions found for these imports."}
          </p>
          {!!found.length && <div className="grid gap-1">
            {found.map(row => <button key={row.local} type="button" data-follow-import={row.local}
              className="flex min-w-0 items-center gap-3 rounded-md px-2 py-2 text-left hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring"
              onClick={() => followImport(row)}>
              <span className="grid min-w-0 grow gap-0.5 wrap-anywhere">
                <span><code className="font-semibold">{row.local}</code>
                  {row.local !== row.imported && row.imported !== "default" && <span className="text-fg-muted"> · alias of <code>{row.imported}</code></span>}
                </span>
                <code className="text-xs text-fg-muted">{row.target.path}:{row.target.line}</code>
                {!!row.target.via.length && <span className="text-xs text-fg-muted">Via {row.target.via.join(" → ")}</span>}
              </span>
              <ArrowRight aria-hidden className="size-4 shrink-0 text-fg-muted" />
            </button>)}
          </div>}
          {!!unavailable.length && <details data-unresolved-imports>
            <summary className="cursor-pointer rounded-sm text-xs text-fg-muted focus-visible:outline-2 focus-visible:outline-ring">
              Other imports · {unavailable.length}
            </summary>
            <ul className="grid gap-2 pt-2">
              {unavailable.map(row => <li key={row.local} className="flex flex-wrap items-baseline justify-between gap-x-3 text-xs text-fg-muted wrap-anywhere">
                <span><code className="text-fg">{row.local}</code> from <code>{row.from}</code></span>
                <span>{row.reason}</span>
              </li>)}
            </ul>
          </details>}
          {data.limited && <p className="text-xs text-warning">This file has a large import tree. Some definitions are unavailable.</p>}
        </>}
      </DialogBody>
    </DialogContent>
  </Dialog>;
}
