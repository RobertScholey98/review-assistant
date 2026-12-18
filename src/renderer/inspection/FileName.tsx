import { Hint } from "@/components/ui/tooltip";
import { nameParts } from "./identity";

export function FileName({ path, label = path, showParent }: { path: string; label?: string; showParent?: boolean }) {
  const { folder, stem, tail } = nameParts(label);
  const parent = showParent && !folder && path.split("/").at(-2);
  return (
    <Hint label={path} side="bottom">
      <span className="flex min-w-0 font-mono text-sm" data-source-name data-optional-parent={parent || undefined}>
        {parent && <bdi className="shrink-0 text-fg-muted" dir="ltr">{parent}/</bdi>}
        <span className="flex min-w-0 max-w-full">
          {folder && <span className="text-fg-muted" data-source-dir><bdi dir="ltr">{folder}</bdi></span>}
          <bdi className="font-medium" data-source-stem>{stem}</bdi>
          {tail && <bdi className="shrink-0 font-medium">{tail}</bdi>}
        </span>
      </span>
    </Hint>
  );
}
