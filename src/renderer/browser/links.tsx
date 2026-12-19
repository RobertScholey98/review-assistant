import { ExternalLink } from "lucide-react";
import { createContext, useContext, type ComponentProps, type MouseEvent } from "react";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/tooltip";
import { onReviewCopy, type ReviewCopy } from "../../core/browser/browser";

/** Opens a page under test in the Browser pane. Null where there is no pane: a plain browser, or a page with no workspace. */
export const BrowserLinks = createContext<((url: string) => void) | null>(null);

/** Where the review's copy of the application runs when that isn't the project's usual port. Null when it is, or when nothing runs. */
export const RunningCopy = createContext<ReviewCopy | null>(null);

/** The address a link from the review opens. One at the project's usual port means the review's copy, wherever that runs. */
function useReviewAddress(href: string): string {
  return onReviewCopy(href, useContext(RunningCopy)) ?? href;
}

/** A click that asks for somewhere else: a modifier or a middle button sends the link to the system browser as before. */
const elsewhere = (event: MouseEvent) => event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;

/**
 * A link to a page of the running application. With a Browser pane it opens there; held with a modifier, or without a
 * pane, it is the ordinary new-window link the main process hands to the system browser.
 */
export function PageLink({ href: written, onClick, ...props }: ComponentProps<"a"> & { href: string }) {
  const href = useReviewAddress(written);
  const open = useContext(BrowserLinks);
  return <a {...props} href={href} target="_blank" rel="noopener noreferrer" data-opens={open ? "pane" : "system"} onClick={(event) => {
    onClick?.(event);
    if (open === null || event.defaultPrevented || elsewhere(event)) return;
    event.preventDefault();
    open(href);
  }} />;
}

/** The visible way out to the system browser, shown beside a link that opens in the pane. */
export function SystemBrowserLink({ href: written }: { href: string }) {
  const href = useReviewAddress(written);
  const open = useContext(BrowserLinks);
  if (open === null) return null;
  return <Hint label="Open in your browser" side="top">
    <Button variant="ghost" size="icon-xs" nativeButton={false} data-system-link aria-label={"Open " + href + " in your browser"}
      render={<a href={href} target="_blank" rel="noopener noreferrer" />}><ExternalLink /></Button>
  </Hint>;
}

export const usePageLinks = () => useContext(BrowserLinks) !== null;
