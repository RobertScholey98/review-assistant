import type { ItemListing } from "../../core/types";
import type { Page } from "../ReviewWorkspace";
import { parseMarkdown, type Inline } from "../markdownSubset";

function words(parts: readonly Inline[]): string {
  return parts.map((part) => "text" in part ? part.text : words(part.children)).join("");
}

/** Use the same supported markup as the document, without turning links into actions in a notice. */
export function plainLabel(source: string): string {
  if (!/[`*_#~\[\n]/.test(source)) return source;
  return parseMarkdown(source).map(block => {
    if (block.kind === "code") return block.text;
    if (block.kind === "list") return block.items.map(words).join(" · ");
    return words(block.inline);
  }).join("\n");
}

/** A private review has no external T3 thread to visit. Keep service identities in the routing data. */
export function privateLabel(source: string): string {
  return plainLabel(source)
    .replace(/Model (\S+) is not advertised by provider (codex|claudeAgent)\. Choose another\.?/gi,
      (_, model: string, provider: string) => (provider.toLowerCase() === "codex" ? "Codex" : "Claude") + " doesn’t offer " + model + ". Choose another model or provider.")
    // A shortened preview may stop in the middle of a bold phrase or link.
    .replace(/\*\*/g, "")
    .replace(/\[([^\]\n]+)\]\([^)]*…$/g, "$1…")
    .replace(/\b(?:assignment|operation)\/\d+(?:\/[a-z0-9_-]+)*/gi, "this task")
    .replace(/\b(?:session\/|mcp:launch:)?[0-9a-f]{64}\b/gi, "this session")
    .replace(/\bThread\s+#?\d+\b/gi, (match) => match.startsWith("T") ? "The agent" : "the agent")
    .replace(/\br_[0-9a-z]{6,16}\b/g, "this review")
    .replace(/\bp_[0-9a-f]{12}\b/g, "this project")
    .replace(/\b(?:[a-z]+:)?[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi, "this session");
}

/** Use the history entry itself, including checkpoints that share an item ID. */
export function backDestination(page?: Page, items?: readonly ItemListing[], privateRuntime?: boolean) {
  if (!page) return;
  if (page.kind === "overview") return "Overview";
  if (page.kind === "comments") return privateRuntime ? "Messages" : "Comments";
  if (page.checkpoint) return "Checkpoint";
  return items?.find(item => item.id === page.item)?.title;
}
