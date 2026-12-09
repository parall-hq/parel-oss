---
"@parel/security-basic": patch
"@parel/memory-rolling-summary": patch
"@parel/core": patch
---

Skip returning unchanged `mutations.messages` from `@parel/security-basic` and `@parel/memory-rolling-summary` (plus incremental `uptoSeq` tracking on lazy hosts before the first summary), and align `consumes.media` docs/schema with default media omission for historical hooks and `hookCtx.transcript.read()`.
