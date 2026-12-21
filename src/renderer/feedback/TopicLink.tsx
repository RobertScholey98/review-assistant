import { createContext, useContext } from "react";
import { Button } from "@/components/ui/button";
import type { ChainN, ItemId } from "../../core/types";
import { ChainContext } from "./chainActions";
import { PartControls, targetName } from "../progress/PartControls";
import type { Progress } from "../progress/Changes";

export const OpenTopic = createContext<{ topic: (n: ChainN) => void; activity: Progress["activity"] } | null>(null);

/** A target links back to the original transcript. A change of target
 * never copies a private conversation into another item. */
export function LinkedRequests({ item }: { item: ItemId }) {
  const ctx = useContext(ChainContext);
  const links = useContext(OpenTopic);
  if (!ctx || !links) return null;
  const { topic, activity } = links;
  const { review, api, refresh } = ctx.host;
  const p: Pick<Progress, "review" | "api" | "item" | "refresh" | "chain" | "activity"> = {
    review,
    api,
    refresh,
    item: ctx.openItem,
    chain: topic,
    activity,
  };
  const linked = [...review.itemChains, ...review.chains].flatMap((c) => {
    const here = c.anchor.kind !== "review" && c.anchor.item === item && !("gone" in c && c.gone);
    return (c.parts ?? []).flatMap((part) => {
      if (part.state === "superseded" || part.state === "withdrawn") return [];
      const target = part.targets.some((t) => t.item === item);
      if (!here && !target) return [];
      return [{ part, here, target, chain: c }];
    });
  });
  const active = linked.filter((r) => r.part.state === "open");
  const history = linked.filter((r) => r.part.state === "resolved");
  if (!linked.length) return null;
  return (
    <div className="grid min-w-0 gap-2 text-sm" data-linked-requests>
      {active.map(({ part, here, target, chain }) =>
        target && (!here || active.filter((r) => r.chain === chain).length > 1 || part.targets.length > 1 || part.report) ? (
          <details key={part.key} data-linked-part={part.key} className="rounded-md border border-border p-2">
            <summary className="cursor-pointer wrap-anywhere">
              {here ? "Request" : "From Comment " + part.chain} · {part.label}
            </summary>
            <Button size="xs" variant="ghost" onClick={() => topic(part.chain)}>
              Open original
            </Button>
            <PartControls key={part.expected + review.requestBasis} progress={p} part={part} parts={chain.parts!} atItem={item} />
          </details>
        ) : (
          <div key={part.key} className="flex flex-wrap items-center gap-1 text-xs text-fg-muted">
            {target ? (
              <Button size="xs" variant="ghost" onClick={() => topic(part.chain)}>
                Review request · {part.key}
              </Button>
            ) : (
              <>
                <span>Continues in</span>
                {part.targets.map((t) => (
                  <Button size="xs" variant="ghost" key={t.item} onClick={() => p.item(t.item)}>
                    {targetName(review, t.item)}
                  </Button>
                ))}
                <Button size="xs" variant="ghost" onClick={() => topic(part.chain)}>
                  Activity · {part.key}
                </Button>
              </>
            )}
          </div>
        ),
      )}
      {!!history.length && (
        <details>
          <summary className="cursor-pointer text-xs text-fg-muted">History · {history.length} resolved</summary>
          {history.map(({ part }) => (
            <Button key={part.key} size="choice" variant="ghost" onClick={() => topic(part.chain)}>
              {part.label} · {part.key}
            </Button>
          ))}
        </details>
      )}
    </div>
  );
}
