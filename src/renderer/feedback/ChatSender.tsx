import { Bot, PenLine } from "lucide-react";
import type { AgentChoice } from "../../core/types";
import { ProviderIcon } from "../planning/ProviderIcon";
import { providerName } from "../progress/labels";

/** Keep incoming messages recognisable even when they contain rich document content. */
export const incomingMessage = "w-fit max-w-full rounded-xl rounded-tl-sm bg-muted px-3 py-2";
export const outgoingMessage = "mine-wash rounded-xl rounded-tr-sm px-3 py-2";

/** The provider is the one recorded for this particular reply. Imported
 * questions and older replies can have a known role but no provider. */
export function ChatSender({ writer, provider }: { writer: boolean; provider?: AgentChoice["provider"] }) {
  return (
    <strong className="inline-flex shrink-0 items-center gap-1.5 text-sm font-semibold text-fg" data-chat-sender>
      {provider ? <ProviderIcon provider={provider} /> : writer ? <PenLine aria-hidden className="size-4" /> : <Bot aria-hidden className="size-4" />}
      {writer ? "Review writer" : provider ? providerName(provider) : "Assistant"}
    </strong>
  );
}
