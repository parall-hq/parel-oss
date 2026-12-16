# @parel/sandbox-cloudflare

## 0.2.26

### Patch Changes

- Updated dependencies [d64bf49]
  - @parel/capability-sandbox@0.6.0

## 0.2.25

### Patch Changes

- Updated dependencies [4a4d60f]
- Updated dependencies [47fbb45]
  - @parel/capability-sandbox@0.5.0
  - @parel/plugin-sdk@0.20.0

## 0.2.24

### Patch Changes

- Updated dependencies [2941915]
  - @parel/plugin-sdk@0.19.0

## 0.2.23

### Patch Changes

- Updated dependencies [0b7ee7d]
  - @parel/plugin-sdk@0.18.0

## 0.2.22

### Patch Changes

- @parel/plugin-sdk@0.17.3

## 0.2.21

### Patch Changes

- aec1eec: docs: refresh package READMEs and npm metadata (homepage https://parel.sh/docs, keywords). Plugin READMEs now use `${NAME}` secret references instead of literal keys, document `budget-cap` options, explain that steering is built into the runtime, and flag sandbox plugins that are not runnable or not yet verified on hosted PAREL.
- Updated dependencies [aec1eec]
  - @parel/capability-sandbox@0.4.1
  - @parel/plugin-sdk@0.17.2

## 0.2.20

### Patch Changes

- @parel/plugin-sdk@0.17.1

## 0.2.19

### Patch Changes

- Updated dependencies [2d60db5]
  - @parel/plugin-sdk@0.17.0

## 0.2.18

### Patch Changes

- Updated dependencies [245ec13]
  - @parel/plugin-sdk@0.16.0

## 0.2.17

### Patch Changes

- Updated dependencies [d9cd885]
  - @parel/plugin-sdk@0.15.2

## 0.2.16

### Patch Changes

- Updated dependencies [cd3b975]
  - @parel/plugin-sdk@0.15.1

## 0.2.15

### Patch Changes

- Updated dependencies
  - @parel/plugin-sdk@0.15.0

## 0.2.14

### Patch Changes

- Updated dependencies [646d5d4]
- Updated dependencies [646d5d4]
  - @parel/capability-sandbox@0.4.0
  - @parel/plugin-sdk@0.14.0

## 0.2.13

### Patch Changes

- Updated dependencies [1c2a8c7]
  - @parel/plugin-sdk@0.13.0

## 0.2.12

### Patch Changes

- Updated dependencies [23a01e0]
  - @parel/plugin-sdk@0.12.0

## 0.2.11

### Patch Changes

- Updated dependencies [c52c48d]
  - @parel/plugin-sdk@0.11.0
  - @parel/capability-sandbox@0.3.0

## 0.2.10

### Patch Changes

- @parel/plugin-sdk@0.10.2

## 0.2.9

### Patch Changes

- Updated dependencies [25352cf]
  - @parel/plugin-sdk@0.10.1

## 0.2.8

### Patch Changes

- Updated dependencies [c838bce]
  - @parel/plugin-sdk@0.10.0

## 0.2.7

### Patch Changes

- Updated dependencies [81d25db]
  - @parel/plugin-sdk@0.9.0

## 0.2.6

### Patch Changes

- Updated dependencies [73afdb1]
  - @parel/plugin-sdk@0.8.0

## 0.2.5

### Patch Changes

- Updated dependencies [440f4b9]
  - @parel/plugin-sdk@0.7.0

## 0.2.4

### Patch Changes

- Updated dependencies [3ee20d4]
  - @parel/plugin-sdk@0.6.0

## 0.2.3

### Patch Changes

- Updated dependencies [095391b]
  - @parel/plugin-sdk@0.5.0

## 0.2.2

### Patch Changes

- @parel/plugin-sdk@0.4.2

## 0.2.1

### Patch Changes

- @parel/plugin-sdk@0.4.1

## 0.2.0

### Minor Changes

- c3d6746: Add `createSandboxCapabilityViews` to `@parel/capability-sandbox` and provide the
  derived flat capability ids ("filesystem", "exec", "process", "ports") from every
  sandbox provider. Previously only `@parel/sandbox-e2b` exposed these ids, so the
  workspace and \*-tools plugins could not run on the other providers.

### Patch Changes

- Updated dependencies [c3d6746]
  - @parel/capability-sandbox@0.2.0

## 0.1.1

### Patch Changes

- Updated dependencies [429a42d]
  - @parel/plugin-sdk@0.4.0
  - @parel/capability-sandbox@0.1.1

## 0.1.0

### Minor Changes

- d2a0a3a: Add first-party sandbox provider plugins for Daytona, Vercel Sandbox, Modal, and
  Cloudflare Sandbox, and make E2B provide the shared `parel.sandbox` capability.

### Patch Changes

- Updated dependencies [6945eb2]
- Updated dependencies [d2a0a3a]
  - @parel/plugin-sdk@0.3.0
  - @parel/capability-sandbox@0.1.0

## 0.0.0

Initial package placeholder. Published versions are prepared through Changesets.
