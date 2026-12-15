# @parel/process-tools

Workspace background process tools for PAREL coding agents.

The plugin consumes the canonical `workspace` capability plus a lower-level
`process` capability supplied by a sandbox provider. Logs are returned as
bounded previews with `sandbox_path` refs.

The plugin declares `consumes.invocationContext`. `workspace_start_process`
passes the tool call's per-turn invocation context to `process.start` as
`invocation`, so a provider can give a background process the same per-turn
context a foreground command gets and record which turn started it. Providers
that ignore the option start the process as before.

When the session is stopped (`POST /sessions/{id}/stop`, the `session:stop`
hook), the plugin stops every process the `process` capability lists as
`running` — including a long foreground command the sandbox promoted to the
background. A command the sandbox never registered there keeps running until
its own timeout.
