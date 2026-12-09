---
"@parel/core": minor
---

feat(core): add opt-in consumes.media, runtime.toolTimeoutMs, and WS sync.truncated

- `PluginManifest.consumes.media` (`"inline" | "omitted"`): allows hook-subscribing plugins to declare that they do not need inline base64 media payloads, enabling hosts to omit media across the plugin boundary (`data: ""`, `dataOmitted: true`) when every subscriber for the event opts in.
- `RuntimeConfig.toolTimeoutMs`: optional per-tool execution timeout in milliseconds (minimum 1000, supports whole-value `${var:NAME}` references).
- WebSocket `sync` event schema: optional `truncated?: boolean` flag indicating older messages were omitted to stay within the transport frame budget.
