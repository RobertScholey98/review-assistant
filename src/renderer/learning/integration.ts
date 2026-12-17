import { createContext } from "react";
import type { LearnN, LearnSource } from "../../core/learning/types";
import type { ReviewId } from "../../core/types";
import type { ReviewMemory } from "../navigation/storage";

type Integration = {
  memory?: ReviewMemory;
  onSource?: (source: LearnSource) => void;
  onFile?: (path: string, line?: number, revision?: string, from?: HTMLElement) => void;
  onSession?: (key: string) => void;
  related?: readonly { id: ReviewId; title: string }[];
  onRelated?: (id: ReviewId, n: LearnN) => void;
};
export const LearnIntegration = createContext<Integration>({});
