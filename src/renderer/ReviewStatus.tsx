import { lazy, Suspense } from "react";
import type { LearnN } from "../core/learning/types";
import type { ChainN, ItemId, ReviewView } from "../core/types";
import type { Api } from "./api";
import type { ChainFilter } from "./commentsPage";
import type { ContentsGroup } from "./contents";
import type { NoteHost } from "./feedback/Promotion";
import type { Note } from "./feedback/notes";
import type { Verify } from "./progress/Status";
import type { Target } from "./progress/model";

const ReviewProgress = lazy(() => import("./progress/ReviewProgress"));

export type Tab = "status" | "activity";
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
  onComments: (filter: ChainFilter, at?: ChainN) => void;
  onOverview: () => void;
  onChangeAgent?: () => void;
  api?: Api;
  initialTab?: Tab;
  initialTarget?: Target;
  onRefresh?: () => void;
  onVerify?: Verify;
  onReturnToTests?: () => void;
  onLearn?: (n: LearnN) => void;
  onChain?: (item: ItemId | null, chain: ChainN, seq?: number) => void;
};

export function ReviewStatus(props: StatusProps) {
  return (
    <Suspense fallback={<p role="status" className="sr-only">Reading review status…</p>}>
      <ReviewProgress key={props.review.review.id} {...props} />
    </Suspense>
  );
}
