# @parel/core

## 0.23.0

### Minor Changes

- 98bda12: feat(core): add opt-in consumes.media, runtime.toolTimeoutMs, and WS sync.truncated

  - `PluginManifest.consumes.media` (`"inline" | "omitted"`): allows hook-subscribing plugins to declare that they do not need inline base64 media payloads, enabling hosts to omit media across the plugin boundary (`data: ""`, `dataOmitted: true`) when every subscriber for the event opts in.
  - `RuntimeConfig.toolTimeoutMs`: optional per-tool execution timeout in milliseconds (minimum 1000, supports whole-value `${var:NAME}` references).
  - WebSocket `sync` event schema: optional `truncated?: boolean` flag indicating older messages were omitted to stay within the transport frame budget.

- 47fbb45: Add additive `workingFromSeq` working-set coordinate primitives to `TranscriptReader` (`workingFromSeq`, `setWorkingFromSeq`, `TranscriptReadRange.full`) and `ExecutionSnapshotPointers.workingFromSeq`, plus protocol documentation in `protocol/plugins.md`.

### Patch Changes

- c317827: Skip returning unchanged `mutations.messages` from `@parel/security-basic` and `@parel/memory-rolling-summary` (plus incremental `uptoSeq` tracking on lazy hosts before the first summary), and align `consumes.media` docs/schema with default media omission for historical hooks and `hookCtx.transcript.read()`.

## 0.22.0

### Minor Changes

- 2941915: Add the `session:stop` lifecycle event: someone asked the session to stop everything it is doing (`POST /sessions/{id}/stop`); the session lives on. `@parel/process-tools` handles it by stopping every running process it lists. The channel `turn_failed` agent event gains an optional `code` (`turn_stopped`, `session_terminated`).

### Patch Changes

- c4cc34f: Document that `context:build`'s `hookCtx.messages` carries the step's recent history (the host's window), and deprecate reading history through it in favour of `hookCtx.transcript.read(range)`.

## 0.21.0

### Minor Changes

- 0b7ee7d: New first-party plugin `@parel/prompt-cache`: before every model call it marks the end of the conversation history as cacheable, so Anthropic models read the history from the prompt cache instead of billing it as fresh input on every step, and gives OpenAI-family calls a per-session `prompt_cache_key`. It leaves authored cache settings alone (`promptCache.enabled: false`, `mode: "off"`, an explicit `breakpoints` plan, a tail hint, an existing key). `PromptCacheOptions` now types the fields the runtime already reads — `breakpoints` (`PromptCacheBreakpoint`, `PromptCacheControl`, `PromptCacheTarget`), `ttl` and `scope` — and the plugin SDK re-exports them. The CLI lists the plugin as the `prompt.cache` capability. Protocol: protocol/model-calls.md#prompt-cache.

## 0.20.0

### Minor Changes

- 6015697: `runtime.reasoning.effort` (`low` | `medium` | `high`): how hard a reasoning model thinks, as a first-class setting. A level asks for level-based reasoning, `budgetTokens` alone for budget-based reasoning, neither means medium — decided by the config, never the model name (protocol/model-calls.md#reasoning). Adds `REASONING_EFFORTS`, `ReasoningEffort` and `ReasoningConfig.effort`; `RuntimeConfig.reasoning` is now `ReasoningConfig`.

## 0.19.1

### Patch Changes

- aec1eec: docs: refresh package READMEs and npm metadata (homepage https://parel.sh/docs, keywords). Plugin READMEs now use `${NAME}` secret references instead of literal keys, document `budget-cap` options, explain that steering is built into the runtime, and flag sandbox plugins that are not runnable or not yet verified on hosted PAREL.

## 0.19.0

### Minor Changes

- b7c339e: `TokenUsage.costUsd` carries a provider-reported call cost (e.g. OpenRouter's `usage.cost`), which runtimes prefer over price-table estimates. The CLI's `parel billing plan` shows the plan and this month's metered usage (steps, connection-days, allowance, overage, spend cap); `parel billing balance` is removed now that the hosted service keeps no prepaid balance, and `parel billing summary` reports model spend as an estimate paid to your providers.

## 0.18.0

### Minor Changes

- 245ec13: Slash commands: plugins register `/name` commands the user can type into a session via the optional `ctx.command(definition, handler)` (`CommandDefinition`, `CommandContext`, `CommandResult`, `CommandHandler`), and declare them in the manifest's `provides.commands` (declaration is authorization — hosts recognize `/name` only for declared names). A command runs at a turn boundary, never inside a turn; `reply` is shown to the user without entering the transcript, `prompt` expands the command into the user message of a new turn.

## 0.17.0

### Minor Changes

- d9cd885: Add `HookTurnInfo` and the optional `hookCtx.turn` block on every hook context: `{ turnId, stepNumber, inputIds, absorbed }` — the turn a hook runs in, the input ids the turn has consumed so far, and the inputs absorbed at this step boundary (messages delivered into the turn in flight). Observation only; absent on older hosts.

## 0.16.0

### Minor Changes

- cd3b975: Add the transcript read handle to hook contexts (`hookCtx.transcript: TranscriptReader`, with `TranscriptReadRange`) and the `consumes.transcript: "lazy"` manifest declaration. A plugin that declares it pulls history by path-coordinate range instead of receiving the full `messages` array on every dispatch; hosts that serve the reader attach the handle, older hosts leave it undefined.

## 0.15.0

### Minor Changes

- c705c9d: Additive media-part contract fields for the multimodal input path: `ImagePart.width`/`ImagePart.height` (pixel dimensions when known at intake) and `dataOmitted` on `ImagePart`/`FilePart` — set only on stripped read surfaces (WS sync snapshot, derived query mirrors) where bytes are omitted for transport bounds; the HTTP transcript read keeps full `data`. See the runtime's multimodal-media design doc.
- c52c48d: Tool-result media (multimodal tool-result leg): tools can return inline base64 media via `ToolOutput.media`; it flows to `ToolResult.media` (hooks) and `ToolResultPart.media` (transcript), rendered natively by providers that support media in tool results. `ModelCapabilities.documents` declares PDF input support. `SandboxFilesystemView.readFile` forwards `SandboxReadFileOptions` (e2b implements binary-safe base64 reads); `workspace_read_file` returns image files (png/jpg/gif/webp, ≤1MiB) as attached media with magic-byte self-checks.

## 0.14.0

### Minor Changes

- 0046e27: RuntimeConfig gains `instanceBudgetUsd` — an instance-level spend ceiling in USD enforced by the platform at turn admission (one-turn lag). Public agent-config schema documents it alongside the new instance vars (`${var:NAME}`) substitution described in protocol/agent-config.md.

## 0.13.0

### Minor Changes

- 25352cf: `InstanceStore.casDelete?(key, expectedVersion)` — compare-and-delete for retiring shared resource handles. An unconditional `delete()` can erase a sibling session's just-swapped-in replacement handle without killing the resource it points at; `casDelete` makes the retire race explicit. Optional: probe and fall back to `delete()` on hosts that predate it.
- 45d8e5d: Add instance-scoped plugin state contract: `InstanceStore` (versioned get/set/delete/list + `cas`), `InstanceStoreEntry`, `InstanceInfo`, and optional `PluginContext.instanceStore` / `PluginContext.instance`. The instance bucket is shared across every session of the same agent instance and is multi-writer — prefer `cas()` for read-modify-write. `undefined` on hosts without instance storage: probe explicitly and degrade honestly (hosts never substitute the per-session store).

## 0.12.0

### Minor Changes

- 3eedc5e: `ChannelEnvelope` gains an optional `context` field: per-turn invocation context a channel connector attaches to its emitted envelope, snapshotted at turn start and exposed to consume-gated plugins (e.g. flattened into sandbox per-exec env).

## 0.11.0

### Minor Changes

- 440f4b9: Add per-turn invocation context. `InputQueueItem` gains an optional `context` (opaque, JSON-able, non-transcript metadata carried by the ingress); a new `InvocationContext` type (`{ inputId, turnId, context }`) is exposed on `ToolHandlerContext.invocationContext` (distinct from the existing `ToolHandlerContext.invocation` tool identity). `PluginManifest` gains `consumes.invocationContext` so a plugin can opt in to receiving it. All additive and optional. (Hook-context delivery for policy/channel plugins lands later, once host-side gated hook delivery is wired.) See docs/invocation-context.md.

## 0.10.0

### Minor Changes

- 3ee20d4: Add `Message.origin` (`MessageOrigin`: `channel`/`conversationId`/`author`) for multi-speaker / group-chat attribution of channel-sourced messages.

## 0.9.0

### Minor Changes

- 095391b: Add an optional `normalize` plugin capability for intake.

  Runtime plugins can register `ctx.normalize(types, handler)` to turn inbound platform inputs (e.g. `async_callback`) into canonical transcript messages at intake, so content is persisted to the transcript SSOT instead of being rendered ephemerally into the model prompt each step. `PluginManifest.provides.normalize` declares the input types a plugin handles, and `@parel/subagent` now registers a normalizer for its `subagent_result` callbacks. The context method is optional and the plugin call is guarded (`ctx.normalize?.(...)`), so plugins built against this SDK keep loading on hosts that predate the capability.

## 0.8.0

### Minor Changes

- 5f78c93: Add `"ready"` to `SessionStatus`: idle between turns, accepting input. A
  cleanly finished turn now parks the session at `ready` instead of leaving it
  `running` (which staleness reapers then killed as `timeout`); `suspended`
  keeps its existing meaning of parked mid-turn awaiting external input.
  Mirrored in the websocket-event schema enum.

## 0.7.0

### Minor Changes

- f61ecc8: Secret references: agent configs bind secrets with `${NAME}` placeholders.

  - `@parel/core`: new `secret-refs` module — `parseSecretRef`, `collectSecretRefs`,
    `collectAgentSecretRefs`, `resolveSecretRefs`, `formatSecretRef` — the SSOT for
    the whole-value `${NAME}` reference syntax shared by CLI, runtime, and consoles.
  - `@parel/cli`: `parel secrets` command group (org/agent-scoped named values)
    replaces `parel plugin-secrets`; `deploy`/`run`/`agents update` gain secret
    logistics (referenced names upload automatically from the local environment,
    `--secret NAME=value` overrides) and send the JSON deploy form with a
    `secrets` sidecar; `capabilities doctor` reports per-reference resolution
    (local env / org store / missing) under schema `parel.capability_doctor.v2`
    and flags literal values in secret-declared fields as deploy-blocking.

## 0.6.0

### Minor Changes

- 429a42d: Add the public contracts and first-party plugin set needed to run a coding agent on PAREL.

  Core and plugin-sdk now expose runtime-owned tool invocation identity, structured tool outputs, tool scheduling metadata, prompt-cache metadata, and deploy-time plugin `version` / `source` fields in the public agent config contract. The sandbox capability contract is published as `@parel/capability-sandbox` so sandbox providers can share a standard `parel.sandbox` interface.

  The first-party coding plugin bundle adds workspace, filesystem, search, edit, git, shell, background process, port, approval, and coding agent profile plugins. The E2B sandbox plugin now exposes process and port capabilities, subagent consumes unified async callbacks, and security-basic covers the new shell/process tool names.

  The E2B sandbox package also ships `parel.plugin.json` metadata so runtime freeze can discover its required `apiKey` secret from the published package.

## 0.5.0

### Minor Changes

- 6945eb2: Add core channel envelope/reply-route protocol types, move connector authoring contracts to plugin-sdk without platform routing config types, remove the unused legacy ChannelAdapter core type, and expose predicate-based InputQueue draining for generic async callbacks.

## 0.4.0

### Minor Changes

- 830e31b: feat(core): add `requires.secrets` to the plugin manifest

  Plugins can now declare the credentials the host must inject into their `config`
  at setup time (keyed by config field name, e.g. `apiKey`), with a `description`
  and `required` flag. This lets the host store secrets org-scoped and validate
  required ones before `setup` runs — without hard-coding which plugins need which
  keys.

  `@parel/sandbox-e2b` declares its `apiKey` requirement, so the host no longer
  needs to special-case the e2b plugin to inject its key.

## 0.3.0

### Minor Changes

- bf352a3: Add an optional `version` (semver range) to the full-form plugin declaration
  (`PluginFullForm`), so a runtime can resolve and freeze an exact plugin version +
  integrity at deploy time. Omitted means "latest at resolution time". Purely
  additive and backwards compatible — `@parel/core` does not resolve it.

## 0.2.1

### Patch Changes

- 5eb50e6: security-basic: close two allowlist bypasses where a command substitution
  supplied the program name. `$(echo rm) -rf /` (substitution in program
  position) and `echo $(( $(nc evil) + 0 ))` (substitution inside arithmetic
  expansion) both ran an arbitrary program while only the inner, allowlisted
  command was inspected. Such substitution-derived programs are now refused in
  allowlist mode, with regression tests.

  cli: send the API credential as a WebSocket subprotocol (`token.<key>`) instead
  of a `?token=` query parameter so it no longer leaks into request URLs or
  access logs.

  core: `PluginManifest.provides` / `requires` are now optional, matching the
  plugin-manifest schema (which no longer marks them required).

- 16e1721: Ship a README and LICENSE inside every published package tarball so npm package
  pages render documentation and the MIT license travels with the package.

## 0.2.0

### Minor Changes

- c85f198: Add the async-subagent runtime substrate contract and the `@parel/subagent` plugin.

  - **@parel/core**: new `RuntimeControl` host capability (`startChildSession` / `getChild` / `cancelChild` / `signalChild`) plus the `ChildInvocation` / `ChildPolicy` / `StartChildSessionOptions` / `ChildSessionHandle` types and the `PAREL_RUNTIME_CAPABILITY` constant. Type-only — the host runtime provides the implementation and plugins consume it via `ctx.require(PAREL_RUNTIME_CAPABILITY)`.
  - **@parel/plugin-sdk**: re-export the new runtime types and the `PAREL_RUNTIME_CAPABILITY` constant.
  - **@parel/subagent**: new plugin that delegates work to subagents — synchronous inline delegation via `ctx.model`, plus asynchronous background spawning when the runtime provides `parel.runtime` (falls back to sync when it does not). Renders completed child results delivered as `subagent_result` inputs into `<subagent_notification>` context.

## 0.1.0

### Minor Changes

- 31cc0dd: Reconcile public packages with the production runtime (single source of truth in this repo going forward):

  - `@parel/core`: add optional `provides`/`requires` to the plugin type, used for plugin dependency resolution by the runtime kernel.
  - `@parel/plugin-sdk`: `definePlugin` now passes through `provides`/`requires`.
  - `@parel/security-basic`: replace the simpler command filter with the hardened shell tokenizer/allowlist (defends against substitution/quote/wrapper bypasses) plus secret redaction, with tests. Previously the published package shipped a weaker filter under the same version as the runtime's hardened implementation.

## 0.0.2

### Patch Changes

- Set up release automation and npm package metadata.
