# @parel/coding-agent

## 0.1.28

### Patch Changes

- c54d2ee: Subagents always run in the background. The `sync` mode, the `mode`, `instructions` and `maxTokens` settings, and the `mode` and `instructions` tool parameters are removed: `sync` was a single model call without any tools, and background subagents never received `instructions`. Put the role and constraints in `task`. On a host without `parel.runtime` the tool now returns an error instead of falling back to an inline call.

  The tool tells the caller to end its turn instead of polling and what a fork does not see, and tells the subagent that its final answer is delivered automatically. A result always opens its own turn; it is no longer injected into a turn that is already running, where it was visible for one model call and never recorded.

## 0.1.27

### Patch Changes

- Updated dependencies [47fbb45]
  - @parel/plugin-sdk@0.20.0

## 0.1.26

### Patch Changes

- Updated dependencies [2941915]
  - @parel/plugin-sdk@0.19.0

## 0.1.25

### Patch Changes

- Updated dependencies [0b7ee7d]
  - @parel/plugin-sdk@0.18.0

## 0.1.24

### Patch Changes

- @parel/plugin-sdk@0.17.3

## 0.1.23

### Patch Changes

- aec1eec: docs: refresh package READMEs and npm metadata (homepage https://parel.sh/docs, keywords). Plugin READMEs now use `${NAME}` secret references instead of literal keys, document `budget-cap` options, explain that steering is built into the runtime, and flag sandbox plugins that are not runnable or not yet verified on hosted PAREL.
- Updated dependencies [aec1eec]
  - @parel/plugin-sdk@0.17.2

## 0.1.22

### Patch Changes

- @parel/plugin-sdk@0.17.1

## 0.1.21

### Patch Changes

- Updated dependencies [2d60db5]
  - @parel/plugin-sdk@0.17.0

## 0.1.20

### Patch Changes

- Updated dependencies [245ec13]
  - @parel/plugin-sdk@0.16.0

## 0.1.19

### Patch Changes

- Updated dependencies [d9cd885]
  - @parel/plugin-sdk@0.15.2

## 0.1.18

### Patch Changes

- Updated dependencies [cd3b975]
  - @parel/plugin-sdk@0.15.1

## 0.1.17

### Patch Changes

- Updated dependencies
  - @parel/plugin-sdk@0.15.0

## 0.1.16

### Patch Changes

- Updated dependencies [646d5d4]
  - @parel/plugin-sdk@0.14.0

## 0.1.15

### Patch Changes

- Updated dependencies [1c2a8c7]
  - @parel/plugin-sdk@0.13.0

## 0.1.14

### Patch Changes

- Updated dependencies [23a01e0]
  - @parel/plugin-sdk@0.12.0

## 0.1.13

### Patch Changes

- Updated dependencies [c52c48d]
  - @parel/plugin-sdk@0.11.0

## 0.1.12

### Patch Changes

- @parel/plugin-sdk@0.10.2

## 0.1.11

### Patch Changes

- Updated dependencies [25352cf]
  - @parel/plugin-sdk@0.10.1

## 0.1.10

### Patch Changes

- Updated dependencies [c838bce]
  - @parel/plugin-sdk@0.10.0

## 0.1.9

### Patch Changes

- Updated dependencies [81d25db]
  - @parel/plugin-sdk@0.9.0

## 0.1.8

### Patch Changes

- Updated dependencies [73afdb1]
  - @parel/plugin-sdk@0.8.0

## 0.1.7

### Patch Changes

- Updated dependencies [440f4b9]
  - @parel/plugin-sdk@0.7.0

## 0.1.6

### Patch Changes

- Updated dependencies [3ee20d4]
  - @parel/plugin-sdk@0.6.0

## 0.1.5

### Patch Changes

- Updated dependencies [095391b]
  - @parel/plugin-sdk@0.5.0

## 0.1.4

### Patch Changes

- @parel/plugin-sdk@0.4.2

## 0.1.3

### Patch Changes

- @parel/plugin-sdk@0.4.1

## 0.1.2

### Patch Changes

- c3d6746: Add the missing `parel.plugin.json` manifests (and ship them in the published
  package) so the coding agent plugin suite can be deployed as local plugin
  artifacts and declares its capability requirements and snapshot policies.

## 0.1.1

### Patch Changes

- 429a42d: Add the public contracts and first-party plugin set needed to run a coding agent on PAREL.

  Core and plugin-sdk now expose runtime-owned tool invocation identity, structured tool outputs, tool scheduling metadata, prompt-cache metadata, and deploy-time plugin `version` / `source` fields in the public agent config contract. The sandbox capability contract is published as `@parel/capability-sandbox` so sandbox providers can share a standard `parel.sandbox` interface.

  The first-party coding plugin bundle adds workspace, filesystem, search, edit, git, shell, background process, port, approval, and coding agent profile plugins. The E2B sandbox plugin now exposes process and port capabilities, subagent consumes unified async callbacks, and security-basic covers the new shell/process tool names.

  The E2B sandbox package also ships `parel.plugin.json` metadata so runtime freeze can discover its required `apiKey` secret from the published package.

- Updated dependencies [429a42d]
  - @parel/plugin-sdk@0.4.0
