import { reviewDrafts } from "./diveDrafts";

/** The notice that quotes words a settle left in comments' boxes, with any it left in dives' chats. */
export const SETTLED_TITLE = "The review was settled before your words were sent";

const DRAFTS = reviewDrafts<string, string>();

/** The words the user left in each comment's box, for one review, by `draftKey`. A box writes to it as they type. */
export const commentDraftsOf = DRAFTS.of;

/** Takes every comment draft of a review. A settled review offers no box to show them in. */
export const takeCommentDrafts = DRAFTS.take;
