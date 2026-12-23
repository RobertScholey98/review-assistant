import { ArrowRight, CornerUpLeft } from "lucide-react";
import { Truncate } from "@/components/ui/truncate";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/tooltip";
import type { Page } from "../ReviewWorkspace";
import type { ItemListing } from "../../core/types";
import { privateLabel } from "./copy";

export function ReturnToReading({ from, items, pending, onReturn, onNext }: {
  from: Page; items: readonly ItemListing[]; pending: boolean;
  onReturn: () => void; onNext?: () => void;
}) {
  const title = from.kind === "item" && items.find(item => item.id === from.item)?.title;
  const name = from.kind === "comments" ? "messages" : from.kind === "overview" ? "overview" :
    from.checkpoint ? "chapter end" : title ? "“" + privateLabel(title) + "”" : "reading";
  return (
    <nav aria-label="Review updates" data-reading-tour className="mx-auto flex w-full max-w-sheet min-w-0 items-center gap-2 px-3 pt-1 pb-3">
      <Hint side="top" label={"Return to " + name}>
        <Button variant={onNext ? "ghost" : pending ? "outline" : "accent"} onClick={onReturn}
          className="min-w-0 shrink" data-return-reading>
          <CornerUpLeft aria-hidden /><Truncate className="min-w-0">{"Return to " + name}</Truncate>
        </Button>
      </Hint>
      {onNext && <Button className="ml-auto" variant={pending ? "outline" : "accent"} onClick={onNext} data-next-update>
        Next update <ArrowRight aria-hidden />
      </Button>}
    </nav>
  );
}
