---
"@parel/memory-rolling-summary": minor
---

Integrate `@parel/memory-rolling-summary` with `transcript.workingFromSeq`:
- Commit `transcript.setWorkingFromSeq(nextSeq)` at turn boundaries (`turn:end`, `turn:start` catch-up for upgraded sessions / mid-turn `step:end` folds) and in `/compact` so hosts skip folded R2 history pages in storage.
- Omit `mutations.messages` in `context:build` once the host's `workingFromSeq` is already past `summarizedUptoSeq`, preserving lean media refs and avoiding full-window message round-trips; seamlessly fall back to returning pruned `mutations.messages` mid-turn or on older hosts.
- Respect stricter `workingFromSeq` boundaries set by other plugins (e.g. `/clear`) without moving the coordinate backward.
