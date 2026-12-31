import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/tooltip";
import { Truncate } from "@/components/ui/truncate";
import type { ItemListing } from "../../core/types";
import { FileName } from "../inspection/FileName";
import { filename } from "../inspection/identity";
import { plainLabel } from "../navigation/copy";
import type { Offer } from "./readingPlace";

/** Where another of the user's devices was last reading, at the foot of the review. It waits to be taken and moves nothing. */
export function ContinueFrom({ offer, items, onContinue, onDismiss }: {
  offer: Offer; items: readonly ItemListing[]; onContinue: () => void; onDismiss: () => void;
}) {
  const { place, name } = offer;
  return (
    <div role="status" data-continue-from={offer.client} className="mx-auto flex w-full max-w-sheet min-w-0 items-center gap-2 px-3 pt-1 pb-3">
      <span className="flex min-w-0 flex-1 items-baseline text-sm text-fg-muted" data-continue-place>
        {place.kind === "item" ? <Truncate>{plainLabel(items.find((item) => item.id === place.item)?.title ?? "")}</Truncate> : <>
          <FileName path={place.path} label={filename(place.path)} />
          {place.line !== null && <span className="shrink-0 font-mono">:{place.line}</span>}
        </>}
      </span>
      <Button className="shrink-0" onClick={onContinue} data-continue>Continue from {name}</Button>
      <Hint label="Dismiss" side="top">
        <Button variant="ghost" size="icon-xs" aria-label={"Dismiss the place from " + name} onClick={onDismiss} data-continue-dismiss>
          <X aria-hidden />
        </Button>
      </Hint>
    </div>
  );
}
