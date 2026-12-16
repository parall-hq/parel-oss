# @parel/capability-sandbox

## 0.6.0

### Minor Changes

- d64bf49: Background processes can now receive the per-turn invocation context. `@parel/capability-sandbox` adds `SandboxProcessStartOptions` with an optional `invocation` (the `InvocationContext` of the tool call that started the process): a provider may apply it the way it applies a foreground command's context, e.g. merge `context` into the process env, and its `turnId` tells which turn started the process. Providers that ignore it keep working unchanged. `@parel/process-tools` now declares `consumes.invocationContext` and passes the context to `process.start` from `workspace_start_process` when the tool call has one.

## 0.5.0

### Minor Changes

- 4a4d60f: fix(sandbox): keep stderr in a successful shell tool result

  `renderCommandToolOutput` returned only stdout when a command exited 0, so the model never saw stderr from a command line that ended in success. A shell line's exit status is its last command's: in `parall messages send …; cd ~; sed …` the send failed and wrote its error to stderr, `sed` exited 0, and the `bash` tool reported an empty success — the agent then told the user it had sent a message that never went out. CLIs also put their conclusions and next steps on stderr, which the model lost on every successful command.

  A successful tool result is now stdout followed by stderr (unchanged when stderr is empty); failures render as before. `renderCommandText`, which backs the string `exec` capability that plugins parse programmatically, still returns stdout alone on success.

## 0.4.1

### Patch Changes

- aec1eec: docs: refresh package READMEs and npm metadata (homepage https://parel.sh/docs, keywords). Plugin READMEs now use `${NAME}` secret references instead of literal keys, document `budget-cap` options, explain that steering is built into the runtime, and flag sandbox plugins that are not runnable or not yet verified on hosted PAREL.

## 0.4.0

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

## 0.3.0

### Minor Changes

- c52c48d: Tool-result media (multimodal tool-result leg): tools can return inline base64 media via `ToolOutput.media`; it flows to `ToolResult.media` (hooks) and `ToolResultPart.media` (transcript), rendered natively by providers that support media in tool results. `ModelCapabilities.documents` declares PDF input support. `SandboxFilesystemView.readFile` forwards `SandboxReadFileOptions` (e2b implements binary-safe base64 reads); `workspace_read_file` returns image files (png/jpg/gif/webp, ≤1MiB) as attached media with magic-byte self-checks.

## 0.2.0

### Minor Changes

- c3d6746: Add `createSandboxCapabilityViews` to `@parel/capability-sandbox` and provide the
  derived flat capability ids ("filesystem", "exec", "process", "ports") from every
  sandbox provider. Previously only `@parel/sandbox-e2b` exposed these ids, so the
  workspace and \*-tools plugins could not run on the other providers.

## 0.1.1

### Patch Changes

- 429a42d: Add the public contracts and first-party plugin set needed to run a coding agent on PAREL.

  Core and plugin-sdk now expose runtime-owned tool invocation identity, structured tool outputs, tool scheduling metadata, prompt-cache metadata, and deploy-time plugin `version` / `source` fields in the public agent config contract. The sandbox capability contract is published as `@parel/capability-sandbox` so sandbox providers can share a standard `parel.sandbox` interface.

  The first-party coding plugin bundle adds workspace, filesystem, search, edit, git, shell, background process, port, approval, and coding agent profile plugins. The E2B sandbox plugin now exposes process and port capabilities, subagent consumes unified async callbacks, and security-basic covers the new shell/process tool names.

  The E2B sandbox package also ships `parel.plugin.json` metadata so runtime freeze can discover its required `apiKey` secret from the published package.

## 0.1.0

### Minor Changes

- d2a0a3a: Add the provider-neutral sandbox capability contract for plugin-to-plugin integration.
