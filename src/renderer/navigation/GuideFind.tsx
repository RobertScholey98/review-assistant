import { Search } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Popover, PopoverContent, PopoverHeader, PopoverTrigger } from "@/components/ui/popover";
import { SidebarMenuItem } from "@/components/ui/sidebar";
import { Hint } from "@/components/ui/tooltip";
import type { ItemId, ReviewView } from "../../core/types";
import { LONG_LIST, References } from "../document/References";
import { fileReferences, itemReferences } from "../document/referenceIndex";
import { useReading } from "../readingState";
import type { SidebarTab } from "../ReviewSidebar";
import type { ReviewMemory } from "./storage";

/** Keep the reader's current place and the overview's saved searches independent. */
export function GuideFind({ review, tab, cautions, memory, onFile, onItem }: {
  review: ReviewView;
  tab: SidebarTab;
  cautions: ReadonlyMap<ItemId, string>;
  memory: ReviewMemory;
  onFile: (path: string) => void;
  onItem: (item: ItemId) => void;
}) {
  const [open, setOpen] = useState(false);
  const reading = useReading();
  const files = tab === "files";
  if ((files ? review.files : review.items).length < LONG_LIST || (files && review.git.kind !== "ok")) return null;
  const name = files ? "Find a file" : "Find an item";
  const rows = () => files
    ? fileReferences(review, path => { setOpen(false); onFile(path); })
    : itemReferences(review, review.items, reading, id => { setOpen(false); onItem(id); }).map(row => {
        const caution = cautions.get(row.id as ItemId);
        if (!caution) return row;
        const detail = row.detail?.includes(caution) || (caution === "Open question" && row.filters?.includes("Questions"))
          ? row.detail : [caution, row.detail].filter(Boolean).join(" · ");
        return { ...row, filters: [...(row.filters ?? []), "Worth checking"], detail };
      });
  return (
    <SidebarMenuItem>
      <Popover open={open} onOpenChange={setOpen}>
        <Hint label={name} shortcut="/" side="right">
          <PopoverTrigger render={<Button variant="ghost" size="xs" aria-label={name} aria-keyshortcuts="/" data-guide-find>
            <Search aria-hidden /><span>Find</span><Kbd>/</Kbd>
          </Button>} />
        </Hint>
        <PopoverContent size="lg" side="right" align="start" data-guide-search
          initialFocus={() => document.querySelector<HTMLInputElement>("[data-guide-search] input") ?? true}>
          <PopoverHeader heading={name} />
          {open && <References target={files ? "index-file" : "index-item"} scope={"guide-" + tab}
            rows={rows()} name={files ? "Search changed files" : "Search items or paths"} memory={memory} />}
        </PopoverContent>
      </Popover>
    </SidebarMenuItem>
  );
}
