import { reviewDrafts } from "./diveDrafts";

/** The notice that quotes words a settle left in comments' boxes, with any it left in dives' chats. */
export const SETTLED_TITLE = "The review was settled before your words were sent";

export type Attempt = {
  operation:string;
  action:string;
  seen?:import("../core/learning/types").Seen;
  surface?:"activity"|"review"|"item";
  revision?:number;
  shared?:number[];
};
export const submissions=reviewDrafts<string,Attempt>();

const DRAFTS = reviewDrafts<string, string>();

/** The words the user left in each comment's box, for one review, by `draftKey`. A box writes to it as they type. */
export const commentDraftsOf = DRAFTS.of;

/** Takes every comment draft of a review. A settled review offers no box to show them in. */
export const takeCommentDrafts = (id:Parameters<typeof DRAFTS.take>[0])=>{
  submissions.take(id);
  return DRAFTS.take(id);
};
