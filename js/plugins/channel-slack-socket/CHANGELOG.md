# @parel/channel-slack-socket

## 0.3.19

### Patch Changes

- Updated dependencies [47fbb45]
  - @parel/plugin-sdk@0.20.0

## 0.3.18

### Patch Changes

- Updated dependencies [2941915]
  - @parel/plugin-sdk@0.19.0

## 0.3.17

### Patch Changes

- Updated dependencies [0b7ee7d]
  - @parel/plugin-sdk@0.18.0

## 0.3.16

### Patch Changes

- @parel/plugin-sdk@0.17.3

## 0.3.15

### Patch Changes

- aec1eec: docs: refresh package READMEs and npm metadata (homepage https://parel.sh/docs, keywords). Plugin READMEs now use `${NAME}` secret references instead of literal keys, document `budget-cap` options, explain that steering is built into the runtime, and flag sandbox plugins that are not runnable or not yet verified on hosted PAREL.
- Updated dependencies [aec1eec]
  - @parel/plugin-sdk@0.17.2

## 0.3.14

### Patch Changes

- @parel/plugin-sdk@0.17.1

## 0.3.13

### Patch Changes

- Updated dependencies [2d60db5]
  - @parel/plugin-sdk@0.17.0

## 0.3.12

### Patch Changes

- Updated dependencies [245ec13]
  - @parel/plugin-sdk@0.16.0

## 0.3.11

### Patch Changes

- Updated dependencies [d9cd885]
  - @parel/plugin-sdk@0.15.2

## 0.3.10

### Patch Changes

- Updated dependencies [cd3b975]
  - @parel/plugin-sdk@0.15.1

## 0.3.9

### Patch Changes

- Updated dependencies
  - @parel/plugin-sdk@0.15.0

## 0.3.8

### Patch Changes

- Updated dependencies [646d5d4]
  - @parel/plugin-sdk@0.14.0

## 0.3.7

### Patch Changes

- Updated dependencies [1c2a8c7]
  - @parel/plugin-sdk@0.13.0

## 0.3.6

### Patch Changes

- Updated dependencies [23a01e0]
  - @parel/plugin-sdk@0.12.0

## 0.3.5

### Patch Changes

- Updated dependencies [c52c48d]
  - @parel/plugin-sdk@0.11.0

## 0.3.4

### Patch Changes

- @parel/plugin-sdk@0.10.2

## 0.3.3

### Patch Changes

- Updated dependencies [25352cf]
  - @parel/plugin-sdk@0.10.1

## 0.3.2

### Patch Changes

- Updated dependencies [c838bce]
  - @parel/plugin-sdk@0.10.0

## 0.3.1

### Patch Changes

- Updated dependencies [81d25db]
  - @parel/plugin-sdk@0.9.0

## 0.3.0

### Minor Changes

- 04aa1e9: Expose a top-level `text` on the inbound event `data` (the human message) alongside the raw
  `payload`, so hosts that materialize the event into a transcript show the message rather than
  the whole Slack Socket Mode envelope. Text is surfaced only for human-authored message /
  app_mention / slash_command events — bot-authored messages (`bot_id` / `bot_message`) and an
  interactive payload's bot prompt are not promoted as the human message.

### Patch Changes

- Updated dependencies [73afdb1]
  - @parel/plugin-sdk@0.8.0

## 0.2.7

### Patch Changes

- Updated dependencies [440f4b9]
  - @parel/plugin-sdk@0.7.0

## 0.2.6

### Patch Changes

- Updated dependencies [3ee20d4]
  - @parel/plugin-sdk@0.6.0

## 0.2.5

### Patch Changes

- Updated dependencies [095391b]
  - @parel/plugin-sdk@0.5.0

## 0.2.4

### Patch Changes

- @parel/plugin-sdk@0.4.2

## 0.2.3

### Patch Changes

- @parel/plugin-sdk@0.4.1

## 0.2.2

### Patch Changes

- c3d6746: Republish: the previous versions were published manually with `npm publish`,
  which does not rewrite `workspace:*` dependency ranges, making the packages
  uninstallable from npm. Publishing through the changesets flow rewrites the
  ranges correctly. (The coding agent suite and sandbox providers are republished
  via their own changesets in this release.)

## 0.2.1

### Patch Changes

- Updated dependencies [429a42d]
  - @parel/plugin-sdk@0.4.0

## 0.2.0

### Minor Changes

- 6945eb2: Add first-party Telegram webhook and Slack Socket Mode channel connector plugins.

### Patch Changes

- Updated dependencies [6945eb2]
  - @parel/plugin-sdk@0.3.0

## 0.1.0

### Minor Changes

- Add the Slack Socket Mode channel connector.
