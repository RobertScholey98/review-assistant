import { createContext, type RefObject } from "react";
import type { ChatCitation } from "../../core/learning/chat";

export type ChatHandle = {
  cite: (citation: ChatCitation, anchor: Range | HTMLElement, selection?: readonly Range[]) => void;
  focus: () => void;
  /** Adds files to the message being written, as a drop on the pane does. */
  attach: (files: readonly File[]) => void;
};
export const ItemChat = createContext<RefObject<ChatHandle | null> | null>(null);
