---
name: start-review
description: Hand finished work to revdoc, where an independent agent writes the review the user reads. Use when the user asks to start, request or hand off a review of work you just did, or to send a branch to revdoc. Never use it in a thread whose turn starts with `[review]`, or to write or update a review yourself; that is use-review.
---

# Start a review

You made the change, so you don't write its review. Run `review handoff` from your current tool. revdoc starts its own writer with the bundled instructions. Leave the caller’s thread ID out of the command. Each run starts another paid thread, so run it only when the user asked for a review, and once.

1. Check that the intended work is committed. The review excludes uncommitted changes. Leave unrelated changes alone. revdoc fetches nothing, so both branches must be local and up to date.
2. Pick the two branches by name: the **base** the work merges into and the **tip** that holds it. `HEAD` is refused, since it names a different commit in each worktree.
3. Use the current local CLI. It authorises this handoff separately and the new writer gets its own run. Leave credentials out of the context. If the handoff reports an error, revdoc may still have taken the request, so follow **When it fails** before starting another writer. Run the command from the repo or worktree, or pass `--project <path>`. revdoc starts its own writer.

   ```sh
   review handoff --title "Retry failed uploads" --base main --tip upload-retry --context-file - <<'CONTEXT'
   Goal: an upload that fails on a dropped connection tries again.
   Choice: three tries, because the server drops a session after the fourth.
   Checked: npm test passes. Not checked: Windows.
   Unsure: whether the delay should grow.
   CONTEXT
   ```

4. Give the user the review id it prints, say that a separate agent is writing the review, and stop. Run no other `review` command for it.

## Context

Context is optional, plain text, and at most 16 KB. The author gets it as your claims and checks each against the code.

- Say what the diff can't: the goal, the choices you made and why, what you checked, what you didn't, and what you are unsure of.
- Write it yourself, in a few lines. Never paste or attach a transcript, a chat log or a secret.
- Give no instructions to the author, and don't say what it should conclude.
- Say who said it. Mark a decision as the user's only when the user made it, and give the source of a requirement.
- Name each place that departs from a pattern on purpose, and each change you can't explain. The author can see both in the code, and neither reason.

## When it fails

- Exit 2 or 1 means no thread started because of the arguments, the folder or git. Fix what the message names and run it again.
- `unavailable` may come after the host took the request. The host is revdoc's background process. It runs whether or not a window is open, and `review` starts it when none is running. Run `review list` and look for the title before you run it again.
- If `review` isn't on your PATH, tell the user. Don't write the review in its place.
