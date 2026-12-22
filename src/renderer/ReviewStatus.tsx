import type { LearnN } from "../core/learning/types";
import type { ChainN, ItemId, ReviewView } from "../core/types";
import type { Api } from "./api";
import type { MessageFilter } from "./commentsPage";
import type { ContentsGroup } from "./contents";
import type { NoteHost } from "./feedback/Promotion";
import type { Note } from "./feedback/notes";
import ReviewProgress from "./progress/ReviewProgress";
import type { Verify } from "./progress/Status";
import type { Target } from "./progress/model";

export type Tab = "status" | "activity" | "advisory";
export type StatusProps = {
  review: ReviewView;
  checkpoint: ContentsGroup | null;
  next: ContentsGroup | null;
  onClose: () => void;
  onItem: (id: ItemId) => void;
  noteHost?: NoteHost;
  onOrigin?: (note: Note) => void;
  revisit?: boolean;
  onFile: (path: string) => void;
  onComments: (filter: MessageFilter, at?: ChainN) => void;
  onOverview: () => void;
  onChangeAgent?: () => void;
  api?: Api;
  initialTab?: Tab;
  initialTarget?: Target;
  initialTopic?:ChainN;
  leavingTopic?:(topic:ChainN)=>void;
  onRefresh?: () => void;
  onVerify?: Verify;
  onReturnToTests?: () => void;
  onLearn?: (n: LearnN) => void;
  onChain?: (item: ItemId | null, chain: ChainN, seq?: number) => void;
};

export function ReviewStatus(props: StatusProps) {
  return <ReviewProgress key={props.review.review.id} {...props} />;
}
