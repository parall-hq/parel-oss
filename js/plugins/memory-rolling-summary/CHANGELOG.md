# @parel/memory-rolling-summary

## 0.5.0

### Minor Changes

- 2d5017d: Integrate `@parel/memory-rolling-summary` with `transcript.workingFromSeq`:
  - Commit `transcript.setWorkingFromSeq(nextSeq)` at turn boundaries (`turn:end`, `turn:start` catch-up for upgraded sessions / mid-turn `step:end` folds) and in `/compact` so hosts skip folded R2 history pages in storage.
  - Omit `mutations.messages` in `context:build` once the host's `workingFromSeq` is already past `summarizedUptoSeq`, preserving lean media refs and avoiding full-window message round-trips; seamlessly fall back to returning pruned `mutations.messages` mid-turn or on older hosts.
  - Respect stricter `workingFromSeq` boundaries set by other plugins (e.g. `/clear`) without moving the coordinate backward.

## 0.4.2

### Patch Changes

- c317827: Skip returning unchanged `mutations.messages` from `@parel/security-basic` and `@parel/memory-rolling-summary` (plus incremental `uptoSeq` tracking on lazy hosts before the first summary), and align `consumes.media` docs/schema with default media omission for historical hooks and `hookCtx.transcript.read()`.
- Updated dependencies [47fbb45]
  - @parel/plugin-sdk@0.20.0

## 0.4.1

### Patch Changes

- Updated dependencies [2941915]
  - @parel/plugin-sdk@0.19.0

## 0.4.0

### Minor Changes

- c3dc8bf: Compaction now happens on long conversations instead of never starting or failing on every step:

  - The fold trigger uses the input the last model call reported (input + cache read + cache write tokens, recorded at `model:after`) plus an estimate of the messages added since; the character estimate is only the fallback before any call has reported, and now counts CJK text at about a token per character.
  - The summary call no longer caps its output at 2000 tokens (which a thinking model could spend before writing anything); it sets no limit, so the host's default output limit for the model applies.
  - A failed automatic compaction logs its real cause and is tried again next turn rather than on every step; `/compact` is never held back.
  - The recent window is measured in tokens (`keep_recent_tokens`, default 20000, at most half the fold threshold) and replaces `keep_recent_messages`, which is no longer read. It never splits a tool call from its result and is never empty.
  - Long tool results, tool arguments and text are cut to their head plus a `[truncated N chars]` marker in the summary call's input.
  - `/compact` reports a summary model that returned no text as a failure instead of "nothing to compact". The manifest no longer carries its own stale `version`; package.json is the only one.

### Patch Changes

- Updated dependencies [0b7ee7d]
  - @parel/plugin-sdk@0.18.0

## 0.3.4

### Patch Changes

- @parel/plugin-sdk@0.17.3

## 0.3.3

### Patch Changes

- aec1eec: docs: refresh package READMEs and npm metadata (homepage https://parel.sh/docs, keywords). Plugin READMEs now use `${NAME}` secret references instead of literal keys, document `budget-cap` options, explain that steering is built into the runtime, and flag sandbox plugins that are not runnable or not yet verified on hosted PAREL.
- Updated dependencies [aec1eec]
  - @parel/plugin-sdk@0.17.2

## 0.3.2

### Patch Changes

- @parel/plugin-sdk@0.17.1

## 0.3.1

### Patch Changes

- Updated dependencies [2d60db5]
  - @parel/plugin-sdk@0.17.0

## 0.3.0

### Minor Changes

- 245ec13: `/compact [focus]`: fold older history into the running summary on demand, regardless of the budget threshold. An optional focus text steers what the summary keeps. The automatic fold at step/turn end and the command share one implementation.

### Patch Changes

- Updated dependencies [245ec13]
  - @parel/plugin-sdk@0.16.0

## 0.2.1

### Patch Changes

- Updated dependencies [d9cd885]
  - @parel/plugin-sdk@0.15.2

## 0.2.0

### Minor Changes

- 069ddc9: Read history through `hookCtx.transcript` (declares `consumes.transcript: "lazy"`): on hosts that serve the transcript reader the plugin pulls only the not-yet-summarized tail instead of receiving the whole history on every hook dispatch; older hosts keep working from the pushed `messages`. Compaction now also runs at `step:end` (a long agentic turn cannot blow the window between turn ends), the token budget defaults to the adapter's advertised `maxContextTokens` when `max_context_tokens` is not configured, and the high-water mark is a transcript path coordinate (`summarizedUptoSeq`) so pointer-forked sessions — whose seqs continue their parent's — stay correct. Existing `summarizedCount` state is read as a coordinate.

### Patch Changes

- Updated dependencies [cd3b975]
  - @parel/plugin-sdk@0.15.1

## 0.1.19

### Patch Changes

- Updated dependencies
  - @parel/plugin-sdk@0.15.0

## 0.1.18

### Patch Changes

- Updated dependencies [646d5d4]
  - @parel/plugin-sdk@0.14.0

## 0.1.17

### Patch Changes

- Updated dependencies [1c2a8c7]
  - @parel/plugin-sdk@0.13.0

## 0.1.16

### Patch Changes

- Updated dependencies [23a01e0]
  - @parel/plugin-sdk@0.12.0

## 0.1.15

### Patch Changes

- Updated dependencies [c52c48d]
  - @parel/plugin-sdk@0.11.0

## 0.1.14

### Patch Changes

- @parel/plugin-sdk@0.10.2

## 0.1.13

### Patch Changes

- Updated dependencies [25352cf]
  - @parel/plugin-sdk@0.10.1

## 0.1.12

### Patch Changes

- Updated dependencies [c838bce]
  - @parel/plugin-sdk@0.10.0

## 0.1.11

### Patch Changes

- Updated dependencies [81d25db]
  - @parel/plugin-sdk@0.9.0

## 0.1.10

### Patch Changes

- Updated dependencies [73afdb1]
  - @parel/plugin-sdk@0.8.0

## 0.1.9

### Patch Changes

- Updated dependencies [440f4b9]
  - @parel/plugin-sdk@0.7.0

## 0.1.8

### Patch Changes

- Updated dependencies [3ee20d4]
  - @parel/plugin-sdk@0.6.0

## 0.1.7

### Patch Changes

- Updated dependencies [095391b]
  - @parel/plugin-sdk@0.5.0

## 0.1.6

### Patch Changes

- @parel/plugin-sdk@0.4.2

## 0.1.5

### Patch Changes

- @parel/plugin-sdk@0.4.1

## 0.1.4

### Patch Changes

- Updated dependencies [429a42d]
  - @parel/plugin-sdk@0.4.0

## 0.1.3

### Patch Changes

- Updated dependencies [6945eb2]
  - @parel/plugin-sdk@0.3.0

## 0.1.2

### Patch Changes

- @parel/plugin-sdk@0.2.4

## 0.1.1

### Patch Changes

- @parel/plugin-sdk@0.2.3

## 0.1.0

### Minor Changes

- 5622bac: Real rolling context compaction. At turn end the plugin now folds messages older
  than `keep_recent_messages` into a running summary (folding the previous summary
  forward), and at context build it prunes that summarized prefix from the model
  call while injecting the summary — so the context window actually shrinks instead
  of only gaining an appended summary. New config: `keep_recent_messages` (default 12) and `compact_at` (default 0.8).

### Patch Changes

- Updated dependencies [5622bac]
  - @parel/plugin-sdk@0.2.2

## 0.0.5

### Patch Changes

- 16e1721: Ship a README and LICENSE inside every published package tarball so npm package
  pages render documentation and the MIT license travels with the package.
- Updated dependencies [16e1721]
  - @parel/plugin-sdk@0.2.1

## 0.0.4

### Patch Changes

- Updated dependencies [c85f198]
  - @parel/plugin-sdk@0.2.0

## 0.0.3

### Patch Changes

- Updated dependencies [31cc0dd]
  - @parel/plugin-sdk@0.1.0

## 0.0.2

### Patch Changes

- Set up release automation and npm package metadata.
- Updated dependencies
  - @parel/plugin-sdk@0.0.2
