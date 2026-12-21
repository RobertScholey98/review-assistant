import type { ChainN, ItemId } from "../types";

export type TopicGroup = "needs" | "working" | "pending" | "resolved";
export type Topic = {
  chain: ChainN;
  title: string;
  anchor: string;
  at: string;
  group: TopicGroup;
  item: ItemId | null;
  gone: boolean;
  messages: number;
  open: number;
  total: number;
};
export type Cursor = { at: string; id: string; priority?: number };
export type TopicQuery =
  | { kind: "list"; recent?: boolean; search?: string; focus?: ChainN; before?: Cursor }
  | { kind: "history"; chain: ChainN; before?: Cursor }
  | { kind: "revision"; item: ItemId; revision: number }
  | { kind: "rename"; chain: ChainN; expected: string; title: string };
export type TopicEvent = Cursor & {
  actor: string;
  text: string;
  seq?: number;
  reply?: string;
  part?: string;
  assignment?: number;
  revision?: number;
  item?: ItemId;
};
export type TopicPage =
  | { kind: "list"; topics: Topic[]; selected?: Topic; older?: Cursor }
  | {
      kind: "revision";
      item: ItemId;
      revision: number;
      title: string;
      summary: string;
      files: string[];
      notes: string[];
      parked: boolean;
      approved: boolean;
    }
  | { kind: "history"; events: TopicEvent[]; older?: Cursor }
  | { kind: "rename" };
