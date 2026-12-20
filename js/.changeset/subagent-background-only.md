---
"@parel/subagent": minor
"@parel/coding-agent": patch
---

Subagents always run in the background. The `sync` mode, the `mode`, `instructions` and `maxTokens` settings, and the `mode` and `instructions` tool parameters are removed: `sync` was a single model call without any tools, and background subagents never received `instructions`. Put the role and constraints in `task`. On a host without `parel.runtime` the tool now returns an error instead of falling back to an inline call.

The tool tells the caller to end its turn instead of polling and what a fork does not see, and tells the subagent that its final answer is delivered automatically. A result always opens its own turn; it is no longer injected into a turn that is already running, where it was visible for one model call and never recorded.
