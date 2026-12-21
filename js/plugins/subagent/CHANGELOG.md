# @parel/subagent

## 0.5.0

### Minor Changes

- c54d2ee: Subagents always run in the background. The `sync` mode, the `mode`, `instructions` and `maxTokens` settings, and the `mode` and `instructions` tool parameters are removed: `sync` was a single model call without any tools, and background subagents never received `instructions`. Put the role and constraints in `task`. On a host without `parel.runtime` the tool now returns an error instead of falling back to an inline call.

  The tool tells the caller to end its turn instead of polling and what a fork does not see, and tells the subagent that its final answer is delivered automatically. A result always opens its own turn; it is no longer injected into a turn that is already running, where it was visible for one model call and never recorded.

## 0.4.22

### Patch Changes

- Updated dependencies [47fbb45]
  - @parel/plugin-sdk@0.20.0

## 0.4.21

### Patch Changes

- Updated dependencies [2941915]
  - @parel/plugin-sdk@0.19.0

## 0.4.20

### Patch Changes

- Updated dependencies [0b7ee7d]
  - @parel/plugin-sdk@0.18.0

## 0.4.19

### Patch Changes

- @parel/plugin-sdk@0.17.3

## 0.4.18

### Patch Changes

- aec1eec: docs: refresh package READMEs and npm metadata (homepage https://parel.sh/docs, keywords). Plugin READMEs now use `${NAME}` secret references instead of literal keys, document `budget-cap` options, explain that steering is built into the runtime, and flag sandbox plugins that are not runnable or not yet verified on hosted PAREL.
- Updated dependencies [aec1eec]
  - @parel/plugin-sdk@0.17.2

## 0.4.17

### Patch Changes

- @parel/plugin-sdk@0.17.1

## 0.4.16

### Patch Changes

- Updated dependencies [2d60db5]
  - @parel/plugin-sdk@0.17.0

## 0.4.15

### Patch Changes

- Updated dependencies [245ec13]
  - @parel/plugin-sdk@0.16.0

## 0.4.14

### Patch Changes

- Updated dependencies [d9cd885]
  - @parel/plugin-sdk@0.15.2

## 0.4.13

### Patch Changes

- Updated dependencies [cd3b975]
  - @parel/plugin-sdk@0.15.1

## 0.4.12

### Patch Changes

- Updated dependencies
  - @parel/plugin-sdk@0.15.0

## 0.4.11

### Patch Changes

- Updated dependencies [646d5d4]
  - @parel/plugin-sdk@0.14.0

## 0.4.10

### Patch Changes

- Updated dependencies [1c2a8c7]
  - @parel/plugin-sdk@0.13.0

## 0.4.9

### Patch Changes

- Updated dependencies [23a01e0]
  - @parel/plugin-sdk@0.12.0

## 0.4.8

### Patch Changes

- Updated dependencies [c52c48d]
  - @parel/plugin-sdk@0.11.0

## 0.4.7

### Patch Changes

- @parel/plugin-sdk@0.10.2

## 0.4.6

### Patch Changes

- Updated dependencies [25352cf]
  - @parel/plugin-sdk@0.10.1

## 0.4.5

### Patch Changes

- Updated dependencies [c838bce]
  - @parel/plugin-sdk@0.10.0

## 0.4.4

### Patch Changes

- Updated dependencies [81d25db]
  - @parel/plugin-sdk@0.9.0

## 0.4.3

### Patch Changes

- Updated dependencies [73afdb1]
  - @parel/plugin-sdk@0.8.0

## 0.4.2

### Patch Changes

- Updated dependencies [440f4b9]
  - @parel/plugin-sdk@0.7.0

## 0.4.1

### Patch Changes

- Updated dependencies [3ee20d4]
  - @parel/plugin-sdk@0.6.0

## 0.4.0

### Minor Changes

- 095391b: Add an optional `normalize` plugin capability for intake.

  Runtime plugins can register `ctx.normalize(types, handler)` to turn inbound platform inputs (e.g. `async_callback`) into canonical transcript messages at intake, so content is persisted to the transcript SSOT instead of being rendered ephemerally into the model prompt each step. `PluginManifest.provides.normalize` declares the input types a plugin handles, and `@parel/subagent` now registers a normalizer for its `subagent_result` callbacks. The context method is optional and the plugin call is guarded (`ctx.normalize?.(...)`), so plugins built against this SDK keep loading on hosts that predate the capability.

### Patch Changes

- Updated dependencies [095391b]
  - @parel/plugin-sdk@0.5.0

## 0.3.2

### Patch Changes

- @parel/plugin-sdk@0.4.2

## 0.3.1

### Patch Changes

- @parel/plugin-sdk@0.4.1

## 0.3.0

### Minor Changes

- 429a42d: Add the public contracts and first-party plugin set needed to run a coding agent on PAREL.

  Core and plugin-sdk now expose runtime-owned tool invocation identity, structured tool outputs, tool scheduling metadata, prompt-cache metadata, and deploy-time plugin `version` / `source` fields in the public agent config contract. The sandbox capability contract is published as `@parel/capability-sandbox` so sandbox providers can share a standard `parel.sandbox` interface.

  The first-party coding plugin bundle adds workspace, filesystem, search, edit, git, shell, background process, port, approval, and coding agent profile plugins. The E2B sandbox plugin now exposes process and port capabilities, subagent consumes unified async callbacks, and security-basic covers the new shell/process tool names.

  The E2B sandbox package also ships `parel.plugin.json` metadata so runtime freeze can discover its required `apiKey` secret from the published package.

### Patch Changes

- Updated dependencies [429a42d]
  - @parel/plugin-sdk@0.4.0

## 0.2.3

### Patch Changes

- 6945eb2: Read subagent completions from platform-level async_callback inputs while keeping legacy subagent_result compatibility.
- Updated dependencies [6945eb2]
  - @parel/plugin-sdk@0.3.0

## 0.2.2

### Patch Changes

- @parel/plugin-sdk@0.2.4

## 0.2.1

### Patch Changes

- @parel/plugin-sdk@0.2.3

## 0.2.0

### Minor Changes

- 5622bac: Add `subagent_status`, `subagent_cancel`, and `subagent_signal` tools so an agent
  can inspect, cancel, and redirect the async subagents it spawned, via the host
  `parel.runtime` capability (`getChild`/`cancelChild`/`signalChild`). Without that
  capability they return a clear error instead of silently doing nothing.

### Patch Changes

- Updated dependencies [5622bac]
  - @parel/plugin-sdk@0.2.2

## 0.1.1

### Patch Changes

- 16e1721: Ship a README and LICENSE inside every published package tarball so npm package
  pages render documentation and the MIT license travels with the package.
- Updated dependencies [16e1721]
  - @parel/plugin-sdk@0.2.1

## 0.1.0

### Minor Changes

- c85f198: Add the async-subagent runtime substrate contract and the `@parel/subagent` plugin.

  - **@parel/core**: new `RuntimeControl` host capability (`startChildSession` / `getChild` / `cancelChild` / `signalChild`) plus the `ChildInvocation` / `ChildPolicy` / `StartChildSessionOptions` / `ChildSessionHandle` types and the `PAREL_RUNTIME_CAPABILITY` constant. Type-only — the host runtime provides the implementation and plugins consume it via `ctx.require(PAREL_RUNTIME_CAPABILITY)`.
  - **@parel/plugin-sdk**: re-export the new runtime types and the `PAREL_RUNTIME_CAPABILITY` constant.
  - **@parel/subagent**: new plugin that delegates work to subagents — synchronous inline delegation via `ctx.model`, plus asynchronous background spawning when the runtime provides `parel.runtime` (falls back to sync when it does not). Renders completed child results delivered as `subagent_result` inputs into `<subagent_notification>` context.

### Patch Changes

- Updated dependencies [c85f198]
  - @parel/plugin-sdk@0.2.0
