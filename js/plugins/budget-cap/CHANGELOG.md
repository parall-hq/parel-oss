# @parel/budget-cap

## 0.0.35

### Patch Changes

- Updated dependencies [47fbb45]
  - @parel/plugin-sdk@0.20.0

## 0.0.34

### Patch Changes

- Updated dependencies [2941915]
  - @parel/plugin-sdk@0.19.0

## 0.0.33

### Patch Changes

- d99589c: Log one warning per session when the session has used tokens but its cost is still `$0`: the model has no price (an unpriced model on your own key), so `max_usd` cannot take effect. Before, the cap silently never fired. `max_turns` is unaffected.
- Updated dependencies [0b7ee7d]
  - @parel/plugin-sdk@0.18.0

## 0.0.32

### Patch Changes

- @parel/plugin-sdk@0.17.3

## 0.0.31

### Patch Changes

- aec1eec: docs: refresh package READMEs and npm metadata (homepage https://parel.sh/docs, keywords). Plugin READMEs now use `${NAME}` secret references instead of literal keys, document `budget-cap` options, explain that steering is built into the runtime, and flag sandbox plugins that are not runnable or not yet verified on hosted PAREL.
- Updated dependencies [aec1eec]
  - @parel/plugin-sdk@0.17.2

## 0.0.30

### Patch Changes

- @parel/plugin-sdk@0.17.1

## 0.0.29

### Patch Changes

- Updated dependencies [2d60db5]
  - @parel/plugin-sdk@0.17.0

## 0.0.28

### Patch Changes

- Updated dependencies [245ec13]
  - @parel/plugin-sdk@0.16.0

## 0.0.27

### Patch Changes

- Updated dependencies [d9cd885]
  - @parel/plugin-sdk@0.15.2

## 0.0.26

### Patch Changes

- Updated dependencies [cd3b975]
  - @parel/plugin-sdk@0.15.1

## 0.0.25

### Patch Changes

- Updated dependencies
  - @parel/plugin-sdk@0.15.0

## 0.0.24

### Patch Changes

- Updated dependencies [646d5d4]
  - @parel/plugin-sdk@0.14.0

## 0.0.23

### Patch Changes

- Updated dependencies [1c2a8c7]
  - @parel/plugin-sdk@0.13.0

## 0.0.22

### Patch Changes

- Updated dependencies [23a01e0]
  - @parel/plugin-sdk@0.12.0

## 0.0.21

### Patch Changes

- Updated dependencies [c52c48d]
  - @parel/plugin-sdk@0.11.0

## 0.0.20

### Patch Changes

- @parel/plugin-sdk@0.10.2

## 0.0.19

### Patch Changes

- Updated dependencies [25352cf]
  - @parel/plugin-sdk@0.10.1

## 0.0.18

### Patch Changes

- Updated dependencies [c838bce]
  - @parel/plugin-sdk@0.10.0

## 0.0.17

### Patch Changes

- Updated dependencies [81d25db]
  - @parel/plugin-sdk@0.9.0

## 0.0.16

### Patch Changes

- Updated dependencies [73afdb1]
  - @parel/plugin-sdk@0.8.0

## 0.0.15

### Patch Changes

- Updated dependencies [440f4b9]
  - @parel/plugin-sdk@0.7.0

## 0.0.14

### Patch Changes

- Updated dependencies [3ee20d4]
  - @parel/plugin-sdk@0.6.0

## 0.0.13

### Patch Changes

- Updated dependencies [095391b]
  - @parel/plugin-sdk@0.5.0

## 0.0.12

### Patch Changes

- @parel/plugin-sdk@0.4.2

## 0.0.11

### Patch Changes

- @parel/plugin-sdk@0.4.1

## 0.0.10

### Patch Changes

- Updated dependencies [429a42d]
  - @parel/plugin-sdk@0.4.0

## 0.0.9

### Patch Changes

- Updated dependencies [6945eb2]
  - @parel/plugin-sdk@0.3.0

## 0.0.8

### Patch Changes

- @parel/plugin-sdk@0.2.4

## 0.0.7

### Patch Changes

- @parel/plugin-sdk@0.2.3

## 0.0.6

### Patch Changes

- 5622bac: `definePlugin` no longer requires a `version`: `package.json` is the single source
  of truth, and the SDK fills a placeholder when it is omitted. First-party plugins
  drop their hardcoded (and stale) in-source manifest version so it can no longer
  drift from the published package version.
- Updated dependencies [5622bac]
  - @parel/plugin-sdk@0.2.2

## 0.0.5

### Patch Changes

- 16e1721: Ship a README and LICENSE inside every published package tarball so npm package
  pages render documentation and the MIT license travels with the package.
- Updated dependencies [16e1721]
  - @parel/plugin-sdk@0.2.1

## 0.0.4

### Patch Changes

- Updated dependencies [c85f198]
  - @parel/plugin-sdk@0.2.0

## 0.0.3

### Patch Changes

- Updated dependencies [31cc0dd]
  - @parel/plugin-sdk@0.1.0

## 0.0.2

### Patch Changes

- Set up release automation and npm package metadata.
- Updated dependencies
  - @parel/plugin-sdk@0.0.2
