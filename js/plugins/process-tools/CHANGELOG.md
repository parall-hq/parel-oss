# @parel/process-tools

## 0.3.0

### Minor Changes

- d64bf49: Background processes can now receive the per-turn invocation context. `@parel/capability-sandbox` adds `SandboxProcessStartOptions` with an optional `invocation` (the `InvocationContext` of the tool call that started the process): a provider may apply it the way it applies a foreground command's context, e.g. merge `context` into the process env, and its `turnId` tells which turn started the process. Providers that ignore it keep working unchanged. `@parel/process-tools` now declares `consumes.invocationContext` and passes the context to `process.start` from `workspace_start_process` when the tool call has one.

## 0.2.2

### Patch Changes

- Updated dependencies [47fbb45]
  - @parel/plugin-sdk@0.20.0
  - @parel/workspace@0.2.15

## 0.2.1

### Patch Changes

- b0d26b8: The `session:stop` hook now registers by its name. A plugin graph holds one copy of each package, so next to a plugin that pins an older `@parel/plugin-sdk` the `LifecycleEvent.SessionStop` constant was undefined and the hook never ran: running processes kept running after a stop.

## 0.2.0

### Minor Changes

- 2941915: Add the `session:stop` lifecycle event: someone asked the session to stop everything it is doing (`POST /sessions/{id}/stop`); the session lives on. `@parel/process-tools` handles it by stopping every running process it lists. The channel `turn_failed` agent event gains an optional `code` (`turn_stopped`, `session_terminated`).

### Patch Changes

- Updated dependencies [2941915]
  - @parel/plugin-sdk@0.19.0
  - @parel/workspace@0.2.14

## 0.1.25

### Patch Changes

- Updated dependencies [0b7ee7d]
  - @parel/plugin-sdk@0.18.0
  - @parel/workspace@0.2.13

## 0.1.24

### Patch Changes

- @parel/plugin-sdk@0.17.3
- @parel/workspace@0.2.12

## 0.1.23

### Patch Changes

- aec1eec: docs: refresh package READMEs and npm metadata (homepage https://parel.sh/docs, keywords). Plugin READMEs now use `${NAME}` secret references instead of literal keys, document `budget-cap` options, explain that steering is built into the runtime, and flag sandbox plugins that are not runnable or not yet verified on hosted PAREL.
- Updated dependencies [aec1eec]
  - @parel/plugin-sdk@0.17.2
  - @parel/workspace@0.2.11

## 0.1.22

### Patch Changes

- @parel/plugin-sdk@0.17.1
- @parel/workspace@0.2.10

## 0.1.21

### Patch Changes

- Updated dependencies [2d60db5]
  - @parel/plugin-sdk@0.17.0
  - @parel/workspace@0.2.9

## 0.1.20

### Patch Changes

- Updated dependencies [245ec13]
  - @parel/plugin-sdk@0.16.0
  - @parel/workspace@0.2.8

## 0.1.19

### Patch Changes

- Updated dependencies [d9cd885]
  - @parel/plugin-sdk@0.15.2
  - @parel/workspace@0.2.7

## 0.1.18

### Patch Changes

- Updated dependencies [cd3b975]
  - @parel/plugin-sdk@0.15.1
  - @parel/workspace@0.2.6

## 0.1.17

### Patch Changes

- Updated dependencies
  - @parel/plugin-sdk@0.15.0
  - @parel/workspace@0.2.5

## 0.1.16

### Patch Changes

- Updated dependencies [646d5d4]
  - @parel/plugin-sdk@0.14.0
  - @parel/workspace@0.2.4

## 0.1.15

### Patch Changes

- Updated dependencies [1c2a8c7]
  - @parel/plugin-sdk@0.13.0
  - @parel/workspace@0.2.3

## 0.1.14

### Patch Changes

- Updated dependencies [23a01e0]
  - @parel/plugin-sdk@0.12.0
  - @parel/workspace@0.2.2

## 0.1.13

### Patch Changes

- Updated dependencies [c52c48d]
  - @parel/plugin-sdk@0.11.0
  - @parel/workspace@0.2.1

## 0.1.12

### Patch Changes

- Updated dependencies [c76b388]
  - @parel/workspace@0.2.0
  - @parel/plugin-sdk@0.10.2

## 0.1.11

### Patch Changes

- Updated dependencies [25352cf]
  - @parel/plugin-sdk@0.10.1
  - @parel/workspace@0.1.11

## 0.1.10

### Patch Changes

- Updated dependencies [c838bce]
  - @parel/plugin-sdk@0.10.0
  - @parel/workspace@0.1.10

## 0.1.9

### Patch Changes

- Updated dependencies [81d25db]
  - @parel/plugin-sdk@0.9.0
  - @parel/workspace@0.1.9

## 0.1.8

### Patch Changes

- Updated dependencies [73afdb1]
  - @parel/plugin-sdk@0.8.0
  - @parel/workspace@0.1.8

## 0.1.7

### Patch Changes

- Updated dependencies [440f4b9]
  - @parel/plugin-sdk@0.7.0
  - @parel/workspace@0.1.7

## 0.1.6

### Patch Changes

- Updated dependencies [3ee20d4]
  - @parel/plugin-sdk@0.6.0
  - @parel/workspace@0.1.6

## 0.1.5

### Patch Changes

- Updated dependencies [095391b]
  - @parel/plugin-sdk@0.5.0
  - @parel/workspace@0.1.5

## 0.1.4

### Patch Changes

- @parel/plugin-sdk@0.4.2
- @parel/workspace@0.1.4

## 0.1.3

### Patch Changes

- @parel/plugin-sdk@0.4.1
- @parel/workspace@0.1.3

## 0.1.2

### Patch Changes

- c3d6746: Add the missing `parel.plugin.json` manifests (and ship them in the published
  package) so the coding agent plugin suite can be deployed as local plugin
  artifacts and declares its capability requirements and snapshot policies.
- Updated dependencies [c3d6746]
  - @parel/workspace@0.1.2

## 0.1.1

### Patch Changes

- 429a42d: Add the public contracts and first-party plugin set needed to run a coding agent on PAREL.

  Core and plugin-sdk now expose runtime-owned tool invocation identity, structured tool outputs, tool scheduling metadata, prompt-cache metadata, and deploy-time plugin `version` / `source` fields in the public agent config contract. The sandbox capability contract is published as `@parel/capability-sandbox` so sandbox providers can share a standard `parel.sandbox` interface.

  The first-party coding plugin bundle adds workspace, filesystem, search, edit, git, shell, background process, port, approval, and coding agent profile plugins. The E2B sandbox plugin now exposes process and port capabilities, subagent consumes unified async callbacks, and security-basic covers the new shell/process tool names.

  The E2B sandbox package also ships `parel.plugin.json` metadata so runtime freeze can discover its required `apiKey` secret from the published package.

- Updated dependencies [429a42d]
  - @parel/plugin-sdk@0.4.0
  - @parel/workspace@0.1.1
