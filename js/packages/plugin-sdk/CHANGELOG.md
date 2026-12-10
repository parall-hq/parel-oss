# @parel/plugin-sdk

## 0.20.0

### Minor Changes

- 47fbb45: Add additive `workingFromSeq` working-set coordinate primitives to `TranscriptReader` (`workingFromSeq`, `setWorkingFromSeq`, `TranscriptReadRange.full`) and `ExecutionSnapshotPointers.workingFromSeq`, plus protocol documentation in `protocol/plugins.md`.

### Patch Changes

- Updated dependencies [98bda12]
- Updated dependencies [c317827]
- Updated dependencies [47fbb45]
  - @parel/core@0.23.0

## 0.19.0

### Minor Changes

- 2941915: Add the `session:stop` lifecycle event: someone asked the session to stop everything it is doing (`POST /sessions/{id}/stop`); the session lives on. `@parel/process-tools` handles it by stopping every running process it lists. The channel `turn_failed` agent event gains an optional `code` (`turn_stopped`, `session_terminated`).

### Patch Changes

- Updated dependencies [c4cc34f]
- Updated dependencies [2941915]
  - @parel/core@0.22.0

## 0.18.0

### Minor Changes

- 0b7ee7d: New first-party plugin `@parel/prompt-cache`: before every model call it marks the end of the conversation history as cacheable, so Anthropic models read the history from the prompt cache instead of billing it as fresh input on every step, and gives OpenAI-family calls a per-session `prompt_cache_key`. It leaves authored cache settings alone (`promptCache.enabled: false`, `mode: "off"`, an explicit `breakpoints` plan, a tail hint, an existing key). `PromptCacheOptions` now types the fields the runtime already reads — `breakpoints` (`PromptCacheBreakpoint`, `PromptCacheControl`, `PromptCacheTarget`), `ttl` and `scope` — and the plugin SDK re-exports them. The CLI lists the plugin as the `prompt.cache` capability. Protocol: protocol/model-calls.md#prompt-cache.

### Patch Changes

- Updated dependencies [0b7ee7d]
  - @parel/core@0.21.0

## 0.17.3

### Patch Changes

- Updated dependencies [6015697]
  - @parel/core@0.20.0

## 0.17.2

### Patch Changes

- aec1eec: docs: refresh package READMEs and npm metadata (homepage https://parel.sh/docs, keywords). Plugin READMEs now use `${NAME}` secret references instead of literal keys, document `budget-cap` options, explain that steering is built into the runtime, and flag sandbox plugins that are not runnable or not yet verified on hosted PAREL.
- Updated dependencies [aec1eec]
  - @parel/core@0.19.1

## 0.17.1

### Patch Changes

- Updated dependencies [b7c339e]
  - @parel/core@0.19.0

## 0.17.0

### Minor Changes

- 2d60db5: Two new `AgentEvent` variants close the per-envelope lifecycle on the connector surface:

  - `inputs_absorbed` (scope `turn`): envelopes that arrived mid-turn joined the running turn at a step boundary (`routing.injectInFlight`). With `turn_started`, every processed envelope is now named by exactly one "picked up" event instead of only surfacing at turn end.
  - `envelope_dropped` (ungated, like `child_spawn_failed`): envelopes the connector emitted will never be processed — oversized, no agent bound, unknown or failed `childRef`, or the target session was terminated (including envelopes still queued there). `emitEvent` has no synchronous return, so this is its failure channel; success and platform-retried deferrals stay silent.

  Additive: connectors that do not handle the new types are unaffected.

## 0.16.0

### Minor Changes

- 245ec13: Slash commands: plugins register `/name` commands the user can type into a session via the optional `ctx.command(definition, handler)` (`CommandDefinition`, `CommandContext`, `CommandResult`, `CommandHandler`), and declare them in the manifest's `provides.commands` (declaration is authorization — hosts recognize `/name` only for declared names). A command runs at a turn boundary, never inside a turn; `reply` is shown to the user without entering the transcript, `prompt` expands the command into the user message of a new turn.

### Patch Changes

- Updated dependencies [245ec13]
  - @parel/core@0.18.0

## 0.15.2

### Patch Changes

- d9cd885: Re-export `HookTurnInfo` for plugins reading `hookCtx.turn`.
- Updated dependencies [d9cd885]
  - @parel/core@0.17.0

## 0.15.1

### Patch Changes

- cd3b975: Re-export `TranscriptReader` and `TranscriptReadRange` for plugins reading history through `hookCtx.transcript`.
- Updated dependencies [cd3b975]
  - @parel/core@0.16.0

## 0.15.0

### Minor Changes

- Add `ConnectRequest.liveness`: a per-connection liveness contract a channel
  connector's `connect()` can declare. `staleAfterMs` sets the silence window the
  platform tolerates before treating the socket as dead and re-dialing (clamped
  to the platform range); `ping` asks the host to send a literal keepalive frame
  on an interval without waking the connector. Undeclared connectors keep the
  platform's conservative default behavior.

## 0.14.0

### Minor Changes

- 646d5d4: feat(plugin-sdk): `invocationContext` on the `spawnChildSession` effect

  A connector-spawned child's OPENING turn was the one turn in its life without
  per-turn invocation context: it starts from the effect's `input` rather than an
  envelope, and the effect had nowhere to carry one. Every later `deliverTo`
  envelope carries its own, so a connector routing replies from context saw
  exactly the child's first reply detach.

  Named apart from the effect's existing `context`, which is the transcript
  seeding mode (`fresh` | `fork`).

## 0.13.0

### Minor Changes

- 1c2a8c7: Add `context: "fresh" | "fork"` to the `spawnChildSession` connector effect. `"fork"` (default, the original behavior) snapshots the parent's transcript at the turn boundary, inheriting the parent's in-flight config/version and plugin session store. `"fresh"` starts the child from an empty transcript, provisioned like a new session of the binding's agent (active deployment or instance pin, plugin store starts empty) while still joining the parent's instance — for work lanes (per-fire schedule/task dispatch) that should not pay for or see the main conversation's history. Everything else is unchanged in both modes: the child runs the binding's agent, and `childRef` idempotency (context is not part of the anchor), `child_spawn_failed` feedback, `deliverTo.childRef` routing, depth/concurrency gates, and `childRef` event correlation are identical. Unrecognized values reject with `invalid_request` instead of silently forking.

## 0.12.0

### Minor Changes

- 23a01e0: Add the child-session connector contract types: the `spawnChildSession` effect (idempotent on `childRef`, gated on the binding's child-sessions opt-in and `main` routing), `deliverTo.childRef` targeting on `emitEvent`, the `childRef` correlation field on agent events, and the `child_spawn_failed` agent event (pushed regardless of observe scopes; documents per-code retry semantics). `AgentEventEffect` now also excludes `spawnChildSession` — agent-event hooks must not spawn execution, matching the runtime guard. Also updates the `AgentEvent` doc to reflect that all three observe scopes (`turn`, `steps`, `pause`) are emitted.

  Note: `child_spawn_failed` is not turn-scoped — it declares the turn-scoped common fields (`sessionId`, `turnId`, `subject`, `envelopeIds`) as explicitly absent (`?: undefined`), so pre-narrowing access to them across `AgentEvent` now types as `T | undefined`. Narrow on `event.type` (or exclude `child_spawn_failed`) before relying on them.

## 0.11.0

### Minor Changes

- c52c48d: Tool-result media (multimodal tool-result leg): tools can return inline base64 media via `ToolOutput.media`; it flows to `ToolResult.media` (hooks) and `ToolResultPart.media` (transcript), rendered natively by providers that support media in tool results. `ModelCapabilities.documents` declares PDF input support. `SandboxFilesystemView.readFile` forwards `SandboxReadFileOptions` (e2b implements binary-safe base64 reads); `workspace_read_file` returns image files (png/jpg/gif/webp, ≤1MiB) as attached media with magic-byte self-checks.

### Patch Changes

- Updated dependencies [c705c9d]
- Updated dependencies [c52c48d]
  - @parel/core@0.15.0

## 0.10.2

### Patch Changes

- Updated dependencies [0046e27]
  - @parel/core@0.14.0

## 0.10.1

### Patch Changes

- 25352cf: sandbox-e2b: instance mode — on hosts providing `ctx.instanceStore`, the sandbox belongs to the agent instance instead of a single session. Every session of the instance shares one sandbox (authoritative handle in the instance store, all mutations via `cas()` so racing sessions converge on one machine and losers reap their orphans), a conversation ending releases the local handle without killing the shared sandbox, and process/port records move to the instance store so sibling sessions see them. Pre-migration per-session sandboxes are migrated on first acquire: promoted to authoritative when the instance has none, reaped as orphans when a sibling's sandbox already holds authority. Hosts without instance storage keep the exact per-session behavior. plugin-sdk re-exports `InstanceStore`/`InstanceStoreEntry`/`InstanceInfo` from `@parel/core`.
- Updated dependencies [25352cf]
- Updated dependencies [45d8e5d]
  - @parel/core@0.13.0

## 0.10.0

### Minor Changes

- c838bce: Add the `resolvePause` connector effect: the human-in-the-loop decision backflow for the `execution_paused` agent event. A connector returns `{ type: "resolvePause", pauseId, approve, comment? }` from any hook (typically `onMessage`/`onWebhook` after an external approval); the platform executes it with host-side authorization — the connector never holds platform credentials. Ships together with the platform's `execution_paused` emission and step-trace (`observe: [steps]`) events.

## 0.9.0

### Minor Changes

- 81d25db: Add the `onAgentEvent` connector hook with the `AgentEvent` union and `AgentEventEffect` return type: opt-in, best-effort agent execution events (turn lifecycle now; step-trace and execution-pause events contract-reserved) pushed to channel connectors for turns their envelopes triggered. `AgentEventEffect` excludes `emitEvent` at the type level (self-trigger guard); the platform also drops any `emitEvent` arriving at runtime.

## 0.8.0

### Minor Changes

- 73afdb1: Add channel connector authoring surface: `ConnectorContext.store` (a durable per-connection key-value store the platform persists across reconnect/eviction — use it for protocol state such as a resume cursor) and the `defineChannelConnector` identity helper for type-checked connector authoring. A connector package's default export is the `ChannelConnector`; declare `type: "channel"` plus `channel.connectionTypes` / `channel.sources` in `parel.plugin.json`.

### Patch Changes

- Updated dependencies [3eedc5e]
  - @parel/core@0.12.0

## 0.7.0

### Minor Changes

- 440f4b9: Re-export the new `InvocationContext` type and thread the manifest `consumes` declaration through `definePlugin`, so plugins can declare `consumes.invocationContext` and read `ctx.invocationContext` on their tool/hook contexts.

### Patch Changes

- Updated dependencies [440f4b9]
  - @parel/core@0.11.0

## 0.6.0

### Minor Changes

- 3ee20d4: Add `Message.origin` (`MessageOrigin`: `channel`/`conversationId`/`author`) for multi-speaker / group-chat attribution of channel-sourced messages.

### Patch Changes

- Updated dependencies [3ee20d4]
  - @parel/core@0.10.0

## 0.5.0

### Minor Changes

- 095391b: Add an optional `normalize` plugin capability for intake.

  Runtime plugins can register `ctx.normalize(types, handler)` to turn inbound platform inputs (e.g. `async_callback`) into canonical transcript messages at intake, so content is persisted to the transcript SSOT instead of being rendered ephemerally into the model prompt each step. `PluginManifest.provides.normalize` declares the input types a plugin handles, and `@parel/subagent` now registers a normalizer for its `subagent_result` callbacks. The context method is optional and the plugin call is guarded (`ctx.normalize?.(...)`), so plugins built against this SDK keep loading on hosts that predate the capability.

### Patch Changes

- Updated dependencies [095391b]
  - @parel/core@0.9.0

## 0.4.2

### Patch Changes

- Updated dependencies [5f78c93]
  - @parel/core@0.8.0

## 0.4.1

### Patch Changes

- Updated dependencies [f61ecc8]
  - @parel/core@0.7.0

## 0.4.0

### Minor Changes

- 429a42d: Add the public contracts and first-party plugin set needed to run a coding agent on PAREL.

  Core and plugin-sdk now expose runtime-owned tool invocation identity, structured tool outputs, tool scheduling metadata, prompt-cache metadata, and deploy-time plugin `version` / `source` fields in the public agent config contract. The sandbox capability contract is published as `@parel/capability-sandbox` so sandbox providers can share a standard `parel.sandbox` interface.

  The first-party coding plugin bundle adds workspace, filesystem, search, edit, git, shell, background process, port, approval, and coding agent profile plugins. The E2B sandbox plugin now exposes process and port capabilities, subagent consumes unified async callbacks, and security-basic covers the new shell/process tool names.

  The E2B sandbox package also ships `parel.plugin.json` metadata so runtime freeze can discover its required `apiKey` secret from the published package.

### Patch Changes

- Updated dependencies [429a42d]
  - @parel/core@0.6.0

## 0.3.0

### Minor Changes

- 6945eb2: Add core channel envelope/reply-route protocol types, move connector authoring contracts to plugin-sdk without platform routing config types, remove the unused legacy ChannelAdapter core type, and expose predicate-based InputQueue draining for generic async callbacks.

### Patch Changes

- Updated dependencies [6945eb2]
  - @parel/core@0.5.0

## 0.2.4

### Patch Changes

- Updated dependencies [830e31b]
  - @parel/core@0.4.0

## 0.2.3

### Patch Changes

- Updated dependencies [bf352a3]
  - @parel/core@0.3.0

## 0.2.2

### Patch Changes

- 5622bac: `definePlugin` no longer requires a `version`: `package.json` is the single source
  of truth, and the SDK fills a placeholder when it is omitted. First-party plugins
  drop their hardcoded (and stale) in-source manifest version so it can no longer
  drift from the published package version.

## 0.2.1

### Patch Changes

- 16e1721: Ship a README and LICENSE inside every published package tarball so npm package
  pages render documentation and the MIT license travels with the package.
- Updated dependencies [5eb50e6]
- Updated dependencies [16e1721]
  - @parel/core@0.2.1

## 0.2.0

### Minor Changes

- c85f198: Add the async-subagent runtime substrate contract and the `@parel/subagent` plugin.

  - **@parel/core**: new `RuntimeControl` host capability (`startChildSession` / `getChild` / `cancelChild` / `signalChild`) plus the `ChildInvocation` / `ChildPolicy` / `StartChildSessionOptions` / `ChildSessionHandle` types and the `PAREL_RUNTIME_CAPABILITY` constant. Type-only — the host runtime provides the implementation and plugins consume it via `ctx.require(PAREL_RUNTIME_CAPABILITY)`.
  - **@parel/plugin-sdk**: re-export the new runtime types and the `PAREL_RUNTIME_CAPABILITY` constant.
  - **@parel/subagent**: new plugin that delegates work to subagents — synchronous inline delegation via `ctx.model`, plus asynchronous background spawning when the runtime provides `parel.runtime` (falls back to sync when it does not). Renders completed child results delivered as `subagent_result` inputs into `<subagent_notification>` context.

### Patch Changes

- Updated dependencies [c85f198]
  - @parel/core@0.2.0

## 0.1.0

### Minor Changes

- 31cc0dd: Reconcile public packages with the production runtime (single source of truth in this repo going forward):

  - `@parel/core`: add optional `provides`/`requires` to the plugin type, used for plugin dependency resolution by the runtime kernel.
  - `@parel/plugin-sdk`: `definePlugin` now passes through `provides`/`requires`.
  - `@parel/security-basic`: replace the simpler command filter with the hardened shell tokenizer/allowlist (defends against substitution/quote/wrapper bypasses) plus secret redaction, with tests. Previously the published package shipped a weaker filter under the same version as the runtime's hardened implementation.

### Patch Changes

- Updated dependencies [31cc0dd]
  - @parel/core@0.1.0

## 0.0.2

### Patch Changes

- Set up release automation and npm package metadata.
- Updated dependencies
  - @parel/core@0.0.2
