/** The most characters of the user's words that a conversation takes at once. */
export const WORDS_MAX = 4000;

/** What the user is told when they would change a settled review. */
export const SETTLED_REFUSAL = "This review is settled. Bring it back first.";
/** What a command that runs inside a thread of one kind says when it is given no thread, as in `outsideThread("review ask", "a dive's T3 thread")`. */
export const outsideThread = (command: string, thread: string): string => `${command} runs inside ${thread}. $T3CODE_THREAD_ID is not set, so pass --thread <id>`;
