# @parel/subagent

> PAREL plugin for delegating work to subagents: child sessions that run in the background and report back when they finish.

A first-party runtime plugin for [PAREL](https://github.com/parall-hq/parel-oss).

## Install

```bash
npm install @parel/subagent
```

## Usage

Adds a `subagent` tool that starts a child session and returns at once. The
child runs an agent with its own instructions and tools; when it finishes, its
final answer comes back as a `<subagent_notification>` in a new turn.

```yaml
plugins:
  - subagent:
      agent: researcher # the agent a subagent runs when a call names none
```

| Tool | What it does |
|---|---|
| `subagent` | Starts a subagent on `task`. `context: fork` starts it from this conversation up to the previous turn; the default, `fresh`, gives it the task alone. `agent` picks another agent. |
| `subagent_status` | A subagent's state. |
| `subagent_signal` | Sends a running subagent a follow-up message. |
| `subagent_cancel` | Cancels a subagent and everything it started. |

Needs the host's `parel.runtime` capability, which PAREL provides. Without it
the tools return an error.

### Upgrading from 0.4

- `mode` is gone: every subagent runs in the background. The old default,
  `sync`, was one model call without tools. For that, call the model from your
  own plugin (`ctx.model`).
- `instructions` is gone: put the role and constraints in `task`. Background
  subagents never received it.
- `maxTokens` is gone: a subagent uses its own agent's model settings.
- A result always opens its own turn. It no longer appears in a turn that was
  already running when it arrived.

## License

MIT — see [LICENSE](./LICENSE).
