# @parel/sandbox-e2b

## 0.10.0

### Minor Changes

- 22e94af: Add an optional `domain` setting, so the plugin can use a self-hosted E2B or another service that speaks the E2B API: creating, connecting to and killing a sandbox all go to `https://api.<domain>`. `apiKey` must be a key issued by that service, in whatever format it uses. The value is a bare domain name; a protocol, path, port or non-string value is an error when the plugin starts, never a silent fallback to E2B's own service. Without `domain` (or with an empty value) nothing changes.

## 0.9.3

### Patch Changes

- Updated dependencies [d64bf49]
  - @parel/capability-sandbox@0.6.0

## 0.9.2

### Patch Changes

- 4a4d60f: fix(sandbox): keep stderr in a successful shell tool result

  `renderCommandToolOutput` returned only stdout when a command exited 0, so the model never saw stderr from a command line that ended in success. A shell line's exit status is its last command's: in `parall messages send …; cd ~; sed …` the send failed and wrote its error to stderr, `sed` exited 0, and the `bash` tool reported an empty success — the agent then told the user it had sent a message that never went out. CLIs also put their conclusions and next steps on stderr, which the model lost on every successful command.

  A successful tool result is now stdout followed by stderr (unchanged when stderr is empty); failures render as before. `renderCommandText`, which backs the string `exec` capability that plugins parse programmatically, still returns stdout alone on success.

- Updated dependencies [4a4d60f]
- Updated dependencies [47fbb45]
  - @parel/capability-sandbox@0.5.0
  - @parel/plugin-sdk@0.20.0

## 0.9.1

### Patch Changes

- Updated dependencies [2941915]
  - @parel/plugin-sdk@0.19.0

## 0.9.0

### Minor Changes

- 3a43d9b: A sandbox E2B has reclaimed no longer breaks the agent until someone resets
  the instance.

  - When E2B says the stored sandbox does not exist (`SandboxNotFoundError`), the
    plugin creates a new one, stores its id in place of the old one (through
    `cas()` in instance mode), and puts a note in front of the next `bash`,
    `file_read` or `file_write` result telling the model the previous sandbox and
    its files are gone. Timeouts, network errors and 5xx still never replace or
    delete anything: they retry briefly, keep the stored id, and report the error.
  - A failed reconnect at the start of a step no longer fails the step; the first
    tool call that needs the sandbox retries and reports the error.
  - `timeout` now means idle time before reclaim: every reconnect passes it to
    E2B, and a foreground command whose time limit is longer than what is left
    lengthens the sandbox's timer first (lengthen-only, so sessions sharing a
    sandbox never shorten each other's).
  - New `sandboxId` option for a sandbox managed outside PAREL (e.g.
    `sandboxId: ${var:SANDBOX_ID}`): the plugin only connects to it, a missing
    sandbox is a clear error, and stop or session end never kill it.
  - New sandboxes carry E2B metadata (`parelOrgId`, `parelAgentId`,
    `parelInstanceKey`, `parelSessionId`), so one left behind can be found and
    cleaned up in E2B.

### Patch Changes

- Updated dependencies [0b7ee7d]
  - @parel/plugin-sdk@0.18.0

## 0.8.8

### Patch Changes

- @parel/plugin-sdk@0.17.3

## 0.8.7

### Patch Changes

- aec1eec: docs: refresh package READMEs and npm metadata (homepage https://parel.sh/docs, keywords). Plugin READMEs now use `${NAME}` secret references instead of literal keys, document `budget-cap` options, explain that steering is built into the runtime, and flag sandbox plugins that are not runnable or not yet verified on hosted PAREL.
- 8aaf357: Pin `@e2b/code-interpreter` to 2.7.2. Plugin dependency ranges are resolved when the hosted runtime bundles the plugin, and `^2.6.1` now resolves to 2.8.0, which imports `E2B` from `e2b` — an export the pinned `e2b@2.32.0` doesn't have. The bundle failed ("No matching export … for import \"E2B\""), so every fresh deploy of sandbox-e2b returned 500 since 2026-09-09. 2.7.2 only imports names 2.32.0 exports. Move both pins together when `e2b` is unpinned.
- Updated dependencies [aec1eec]
  - @parel/capability-sandbox@0.4.1
  - @parel/plugin-sdk@0.17.2

## 0.8.6

### Patch Changes

- @parel/plugin-sdk@0.17.1

## 0.8.5

### Patch Changes

- Updated dependencies [2d60db5]
  - @parel/plugin-sdk@0.17.0

## 0.8.4

### Patch Changes

- 5b010a3: Prevent destructive recovery from E2B reconnect failures. Every reconnect
  error, including an explicit not-found response, now retries briefly and then
  fails without creating a replacement, changing the stored sandbox id, or
  deleting the old sandbox.

## 0.8.3

### Patch Changes

- Updated dependencies [245ec13]
  - @parel/plugin-sdk@0.16.0

## 0.8.2

### Patch Changes

- Updated dependencies [d9cd885]
  - @parel/plugin-sdk@0.15.2

## 0.8.1

### Patch Changes

- Updated dependencies [cd3b975]
  - @parel/plugin-sdk@0.15.1

## 0.8.0

### Minor Changes

- 67fc1ed: bash sync→async promotion (`promoteAfterMs`, default off): when configured, bash
  commands launch detached with file-redirected output and a durable exit marker
  from t=0, and the sync window is a push-style `handle.wait()` raced against the
  threshold. Commands finishing inside the window return exactly as before (~1
  extra roundtrip, no polling). A command that outlives the window keeps running
  in the sandbox and the tool returns an honest handle registered in the shared
  process store, so the model can follow up with the process tools (tail / list /
  stop). Timeout stops being a failure that discards work (exit 124) and becomes
  a shape transition.

  The process record is registered at launch (removed when the command finishes
  in-window), so even an isolate death inside the sync window leaves the
  still-running command discoverable via processes.list. Output-file read
  failures on the completed path are reported honestly instead of rendering as
  an empty success, and the promotion message now includes the stderr tail and
  names the sandbox-lifetime hard cap.

  The wrapper now runs under `bash` (not `sh`, which is dash on the Debian base
  template — bashisms like `[[ ]]` and arrays keep working), persists the
  command's exit status to `exit_code` AND exits with it (previously the last
  command was `echo`, so `handle.wait()` reported exit 0 for every command), and
  the completed path trusts the `exit_code` file as the authoritative status.
  `processes.start` records now also carry `exitCodePath`, and `processes.list`
  reports finished processes as `completed` instead of `unknown`.

## 0.7.1

### Patch Changes

- Updated dependencies
  - @parel/plugin-sdk@0.15.0

## 0.7.0

### Minor Changes

- 646d5d4: fix(sandbox-e2b): report non-zero shell exits as errors, and stop losing exit codes and output streams

  The `bash` tool returned a bare string, so the runtime recorded every result
  with `isError ?? false` — `exit 7`, `command not found` (127) and a timed-out
  command all persisted as `success`. It now returns a `ToolOutput` whose
  `isError` reflects the real exit status.

  Two adjacent losses are fixed with it. The old `exitCode !== 0 && stderr`
  guard dropped the exit code entirely when a command failed without writing to
  stderr (`bash -lc 'exit 7'` came back as empty output, success). And its
  stdout/stderr branches were mutually exclusive, so a failure that wrote to
  both surfaced only one.

  `renderCommandText` / `renderCommandToolOutput` now live in
  `@parel/capability-sandbox` and back both surfaces, replacing the two
  divergent copies of this logic — the capability view's copy had already fixed
  the guard and the mutual exclusion, but sandbox-e2b's inline one never picked
  those up, and neither set `isError`.

### Patch Changes

- Updated dependencies [646d5d4]
- Updated dependencies [646d5d4]
  - @parel/capability-sandbox@0.4.0
  - @parel/plugin-sdk@0.14.0

## 0.6.5

### Patch Changes

- 28543ba: Bound every foreground command (bash tool, exec/shell) with a per-command timeout: the SDK `timeoutMs` is now passed on each run, plus a host-side race fallback that fires even when the transport dies silently (a hung connection previously stalled a turn for 15 minutes until the platform watchdog). New `commandTimeout` config (default 120000ms); per-call `timeoutMs` overrides. A timed-out command returns exit code 124 with an explanatory stderr instead of hanging or crashing the tool. `timeout` config docs clarified: it is the sandbox lifetime TTL, not a command timeout.

## 0.6.4

### Patch Changes

- Updated dependencies [1c2a8c7]
  - @parel/plugin-sdk@0.13.0

## 0.6.3

### Patch Changes

- 55f5f0f: Pin the transitive `e2b` SDK to 2.32.0 (exact).

  `e2b@2.33.0` switched its bundler to rolldown, whose runtime shim executes
  `createRequire(import.meta.url)` at module evaluation. In runtimes where
  `import.meta.url` is `undefined` — e.g. dynamically-loaded Cloudflare
  Workers — the `node:module` polyfill throws

      The argument 'path' The argument must be a file URL object, a file URL
      string, or an absolute path string.. Received 'undefined'

  at plugin load. `@e2b/code-interpreter`'s own range (`e2b: ^2.28.0`) dedupes
  onto this exact pin at install/bundle time.

  Remove the pin once `e2b` ships a build without the eager module-scope
  `createRequire(import.meta.url)` IIFE.

## 0.6.2

### Patch Changes

- Updated dependencies [23a01e0]
  - @parel/plugin-sdk@0.12.0

## 0.6.1

### Patch Changes

- cd51631: Fix: the hand-rolled legacy `filesystem` capability view dropped the options argument, so `readFile(path, {encoding: "base64"})` silently returned UTF-8-mangled text — breaking `workspace_read_file`'s image branch (its magic-byte self-check rejected every image) on the filesystem-tools × sandbox-e2b combination. The legacy view now forwards options with a binary-safe base64 read, with a combination-level regression test.

## 0.6.0

### Minor Changes

- c52c48d: Tool-result media (multimodal tool-result leg): tools can return inline base64 media via `ToolOutput.media`; it flows to `ToolResult.media` (hooks) and `ToolResultPart.media` (transcript), rendered natively by providers that support media in tool results. `ModelCapabilities.documents` declares PDF input support. `SandboxFilesystemView.readFile` forwards `SandboxReadFileOptions` (e2b implements binary-safe base64 reads); `workspace_read_file` returns image files (png/jpg/gif/webp, ≤1MiB) as attached media with magic-byte self-checks.

### Patch Changes

- Updated dependencies [c52c48d]
  - @parel/plugin-sdk@0.11.0
  - @parel/capability-sandbox@0.3.0

## 0.5.2

### Patch Changes

- 78b5c47: Carry `config.env` as the per-command environment base on every command
  surface (bash tool, exec capability, background processes). E2B injects
  cold-start envs only at sandbox creation, so a persistent sandbox resumed
  from a pause comes back with a fresh process environment — commands without
  a per-turn invocation context previously ran with no configured env at all
  after a resume.

## 0.5.1

### Patch Changes

- c76b388: Clear ghost process/port records when the instance sandbox is destroyed (explicit `lifecycle.stop`) or replaced after becoming unreachable — records describing a dead machine would mislead sibling sessions' list/tail/stop. Matches the behavior shipped with the vercel/modal/daytona instance-mode migrations.
  - @parel/plugin-sdk@0.10.2

## 0.5.0

### Minor Changes

- 25352cf: sandbox-e2b: instance mode — on hosts providing `ctx.instanceStore`, the sandbox belongs to the agent instance instead of a single session. Every session of the instance shares one sandbox (authoritative handle in the instance store, all mutations via `cas()` so racing sessions converge on one machine and losers reap their orphans), a conversation ending releases the local handle without killing the shared sandbox, and process/port records move to the instance store so sibling sessions see them. Pre-migration per-session sandboxes are migrated on first acquire: promoted to authoritative when the instance has none, reaped as orphans when a sibling's sandbox already holds authority. Hosts without instance storage keep the exact per-session behavior. plugin-sdk re-exports `InstanceStore`/`InstanceStoreEntry`/`InstanceInfo` from `@parel/core`.

### Patch Changes

- Updated dependencies [25352cf]
  - @parel/plugin-sdk@0.10.1

## 0.4.0

### Minor Changes

- 67854ad: Sandbox tools self-heal instead of failing the whole turn. Every tool and
  capability call now lazily (re)establishes the sandbox when the in-memory
  handle is missing — reconnect the stored sandbox id first, create fresh as a
  fallback — with a single-flight guard so concurrent calls share one recovery.
  Previously a missed lifecycle hook left every sandbox tool of the turn failing
  instantly with a generic "E2B sandbox not available".

  Failures now name their real cause: a missing `apiKey` throws loudly at
  creation time (it used to silently skip creation and break every tool), and
  creation failures carry the underlying E2B error.

  Safer sandbox swaps: reconnect retries once before giving up, so a transient
  network blip no longer silently replaces a persistent sandbox (losing its
  filesystem); when the swap does happen it is logged as a filesystem reset and
  the unreachable sandbox is killed best-effort so its paused snapshot stops
  accruing storage. Session end now also reaps a stored-but-unloaded sandbox id.

## 0.3.1

### Patch Changes

- 16296de: Restore the 1.x contract for failing commands: e2b SDK 2.x throws
  `CommandExitError` on any non-zero exit, which crashed the bash tool and
  sandbox exec with an opaque "Dynamic plugin runtime /tool failed with 500:
  exit status 1" instead of returning the command's stderr/exit code to the
  agent. Foreground command paths now treat `CommandExitError` as the result
  (it implements `CommandResult`); genuine transport errors still throw.

## 0.3.0

### Minor Changes

- ac2cc86: Opt-in sandbox persistence: `persistence: true` auto-pauses the sandbox on
  timeout instead of killing it, so the filesystem survives across turns and
  sessions; the stored sandbox id transparently resumes on reconnect. Optional
  `keepMemory: true` also snapshots memory for warm resumes (default is a
  filesystem-only snapshot that cold-boots on resume). Upgrades
  `@e2b/code-interpreter` to ^2.6.1 (e2b SDK 2.x) for the lifecycle API.

## 0.2.3

### Patch Changes

- Updated dependencies [c838bce]
  - @parel/plugin-sdk@0.10.0

## 0.2.2

### Patch Changes

- Updated dependencies [81d25db]
  - @parel/plugin-sdk@0.9.0

## 0.2.1

### Patch Changes

- Updated dependencies [73afdb1]
  - @parel/plugin-sdk@0.8.0

## 0.2.0

### Minor Changes

- 440f4b9: Consume per-turn invocation context. The plugin now declares `consumes.invocationContext` and, when the host injects it, flattens `toolCtx.invocationContext.context` into per-command env vars for each `bash` execution (`commands.run(cmd, { envs })`). This lets per-turn values (e.g. a chat id that changes every input) reach in-sandbox CLIs via `process.env` without baking them into the cold-start env. Cold-start `config.env` remains for values that are constant for the whole sandbox.
- 676f8be: Inject sandbox-level env vars at cold-start. The plugin now passes its `config.env` map through to `Sandbox.create({ envs })`, so a host can seed persistent environment variables (visible to every command in the sandbox) without a per-command prefix.

### Patch Changes

- Updated dependencies [440f4b9]
  - @parel/plugin-sdk@0.7.0

## 0.1.5

### Patch Changes

- Updated dependencies [3ee20d4]
  - @parel/plugin-sdk@0.6.0

## 0.1.4

### Patch Changes

- Updated dependencies [095391b]
  - @parel/plugin-sdk@0.5.0

## 0.1.3

### Patch Changes

- @parel/plugin-sdk@0.4.2

## 0.1.2

### Patch Changes

- @parel/plugin-sdk@0.4.1

## 0.1.1

### Patch Changes

- Updated dependencies [c3d6746]
  - @parel/capability-sandbox@0.2.0

## 0.1.0

### Minor Changes

- 429a42d: Add the public contracts and first-party plugin set needed to run a coding agent on PAREL.

  Core and plugin-sdk now expose runtime-owned tool invocation identity, structured tool outputs, tool scheduling metadata, prompt-cache metadata, and deploy-time plugin `version` / `source` fields in the public agent config contract. The sandbox capability contract is published as `@parel/capability-sandbox` so sandbox providers can share a standard `parel.sandbox` interface.

  The first-party coding plugin bundle adds workspace, filesystem, search, edit, git, shell, background process, port, approval, and coding agent profile plugins. The E2B sandbox plugin now exposes process and port capabilities, subagent consumes unified async callbacks, and security-basic covers the new shell/process tool names.

  The E2B sandbox package also ships `parel.plugin.json` metadata so runtime freeze can discover its required `apiKey` secret from the published package.

### Patch Changes

- Updated dependencies [429a42d]
  - @parel/plugin-sdk@0.4.0
  - @parel/capability-sandbox@0.1.1

## 0.0.10

### Patch Changes

- d2a0a3a: Add first-party sandbox provider plugins for Daytona, Vercel Sandbox, Modal, and
  Cloudflare Sandbox, and make E2B provide the shared `parel.sandbox` capability.
- Updated dependencies [6945eb2]
- Updated dependencies [d2a0a3a]
  - @parel/plugin-sdk@0.3.0
  - @parel/capability-sandbox@0.1.0

## 0.0.9

### Patch Changes

- a9a6aee: Ship a static plugin manifest at the package root (`parel.plugin.json`) declaring the
  secrets the plugin needs. The host reads it from a CDN (jsDelivr) at deploy time —
  without loading the plugin — to drive credential UIs (e.g. auto-render the secret form
  in the console). The plugin also imports it for its runtime `requires`, so the file is
  the single source of truth. No runtime behavior change.

## 0.0.8

### Patch Changes

- 830e31b: feat(core): add `requires.secrets` to the plugin manifest

  Plugins can now declare the credentials the host must inject into their `config`
  at setup time (keyed by config field name, e.g. `apiKey`), with a `description`
  and `required` flag. This lets the host store secrets org-scoped and validate
  required ones before `setup` runs — without hard-coding which plugins need which
  keys.

  `@parel/sandbox-e2b` declares its `apiKey` requirement, so the host no longer
  needs to special-case the e2b plugin to inject its key.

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
