---
"@parel/capability-sandbox": minor
"@parel/process-tools": minor
---

Background processes can now receive the per-turn invocation context. `@parel/capability-sandbox` adds `SandboxProcessStartOptions` with an optional `invocation` (the `InvocationContext` of the tool call that started the process): a provider may apply it the way it applies a foreground command's context, e.g. merge `context` into the process env, and its `turnId` tells which turn started the process. Providers that ignore it keep working unchanged. `@parel/process-tools` now declares `consumes.invocationContext` and passes the context to `process.start` from `workspace_start_process` when the tool call has one.
