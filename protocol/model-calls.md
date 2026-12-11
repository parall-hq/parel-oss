# Model Calls

Parel owns the model provider subsystem. These rules apply independently of the
application consuming Parel. Provider options are configured through
[agent.yaml](agent-config.md); runtime plugins remain a separate extension point.

## Completion and failure

A model response is successful only after its API's completion state is checked.
A closed connection alone is insufficient. Incomplete output, output limits,
filtering, and failed responses retain distinct error codes in the turn result.
The current response's tools execute only after response validation succeeds.

Temporary failures before model output may be retried within the same model call,
with a shared time budget and bounded attempts. This does not rerun preceding
steps, model hooks, or tools. Authentication and configuration failures, cancelled
calls, and incomplete protocol responses are not automatically retried. A retry
hint that exceeds the remaining call budget ends the call instead of shortening
the provider's requested wait. A plugin model callback reports its failure to the
plugin; it does not acquire the step executor's retry loop.

Cancellation stops model requests and retry waits and prevents further tool
dispatch when execution ownership is lost. It cannot undo a completed tool's
side effects. Applications and plugins own decisions to continue work, steer a
running turn, fork, or request another turn; model failure handling adds no such
business policy.

## Request correlation

Built-in provider adapters generate the following HTTP request headers by default
for step model calls and plugin model callbacks. They contain only execution
identifiers and counters, never prompts, credentials, organization fields, or
invocation context.

| Header | Value |
| --- | --- |
| `X-Parel-Call-Id` | Logical model call ID; unchanged across that call's retries. |
| `X-Parel-Attempt` | One-based attempt number within the call. |
| `X-Parel-Session-Id` | Session ID, when available. |
| `X-Parel-Turn-Id` | Turn ID, when available. |
| `X-Parel-Step` | Step number supplied by the execution host. |

Set the literal boolean `model.config.requestMetadata: false` to disable generated
headers for an endpoint. The default is `true`. Explicit `model.config.headers`
remain caller-owned and are still sent, as are authentication headers. Model
calls, billing, and turn receipts do not depend on the endpoint accepting or
storing correlation fields. Receivers must treat these fields as untrusted
metadata, not authentication or billing idempotency keys.

Clients integrating with earlier deployments that generated `X-Parall-*` headers
should accept both families during rollout, preferring each new field when
present. Deploy the receiver's compatibility change before upgrading the sender.

## Parameter formats

`model.config.parameterDialect` selects Chat Completions parameter conversion:

| Value | Output limit | Reasoning |
| --- | --- | --- |
| `openai` | `max_completion_tokens` | `reasoning_effort` (a level only) |
| `openrouter` | `max_tokens` | `reasoning.effort` (a level) or `reasoning.max_tokens` (a budget) |
| `compatible` | `max_tokens` | Reject enabled reasoning without an explicit supported format. |
| `parall` | Deprecated alias of `openrouter`; retained for existing configurations. | Same as `openrouter`. |

Without an explicit format, `openai` uses its native format; `openai-compatible`
preserves its historical `openrouter` format. No URL or model-name inference is
performed. A native-compatible endpoint, even with a GPT model name, should set
`parameterDialect: openai`. Responses, Anthropic and Gemini generateContent use
their own API fields; Chat Completions dialect selection does not override them
(a `parameterDialect` on a `google` or `google-compatible` model is ignored).

## Output limit

The output limit is the most tokens one model response may produce, thinking
included. PAREL sends the first of these that applies:

| Source | Anthropic Messages | Chat Completions / Responses |
| --- | --- | --- |
| A per-call limit (a plugin's own model call) | `max_tokens` | The dialect's output-limit field; `max_output_tokens` on Responses |
| `model.config.maxTokens` | `max_tokens` | Same |
| Neither | The model's own maximum, from the endpoint's model list; 8192 when that can't be read | No limit: the provider's default applies (on OpenAI, the model's own maximum) |

Gemini generateContent (`google`, `google-compatible`) follows the Chat Completions
column: `generationConfig.maxOutputTokens`, and no limit when neither is set.

The model's own maximum is read the first time the runtime uses a model on an
endpoint and then remembered: `max_tokens` from Anthropic's
`GET /v1/models/{model}`, or the hosted supplier's model list for PAREL-hosted
Claude. The lookup uses the call's own endpoint, key and headers, and it never
fails the call; when an endpoint has no such list, as with some
`anthropic-compatible` gateways, the call sends 8192 and the runtime logs a
warning. Set `model.config.maxTokens` there.

Claude models before 4.5 reject a request whose prompt plus `max_tokens` is
larger than the context window, so very long conversations on them may need a
smaller `model.config.maxTokens`. Manual thinking budgets must stay below the
limit sent (see [Reasoning](#reasoning)).

## Reasoning

With `runtime.reasoning.enabled`, what PAREL asks the provider for depends only
on what the agent configured, never on the model name:

| Configured | Anthropic Messages | Chat Completions / Responses |
| --- | --- | --- |
| `effort` | Adaptive thinking with `output_config.effort` | The dialect's level field |
| `budgetTokens` only | Adaptive thinking at the level the budget stands for | The dialect's budget field; a level-only format (`openai`, Responses) gets the level the budget stands for, at most `high` |
| Neither | As `effort: medium` | As `effort: medium` |

A budget stands for the first level whose budget covers it: low 4096, medium
8192, high 16384, xhigh 32768, max 65536 (above 32768 is max).

Gemini generateContent (`google`, `google-compatible`) asks for
`generationConfig.thinkingConfig: {includeThoughts: true, thinkingLevel}`, by
level: `minimal` and `low` → `LOW`, `medium` → `MEDIUM`, `high` → `HIGH`,
`xhigh` and `max` → `XHIGH`; a budget alone gets the level it stands for. It
never sends `thinkingBudget` or `MINIMAL`, which current Gemini models reject.
With reasoning off, no `thinkingConfig` is sent. Thought summaries (parts with
`thought: true`) become `reasoning` parts, never text.

`model.config.thinkingMode` (Anthropic) overrides that choice: `enabled` asks
for manual thinking with `thinking.budget_tokens`, taking a missing budget from
the level (the same table); `adaptive` is the default above; `disabled` turns
thinking off. Current Claude models reject manual thinking, so `enabled` is for
older models that require it. Manual thinking must fit below the
[output limit](#output-limit); incompatible explicit limits fail before sending
a request. Provider configuration changes follow normal immutable agent
versioning; existing pinned sessions are not rewritten.

### Reasoning replay

Reasoning text in `reasoning` parts is for people. PAREL never sends it to a
model as content, neither to the model that wrote it nor to another one: a model
that reads earlier thoughts back as conversation can start writing its own into
its replies.

What a model needs back is its provider's own reasoning state. PAREL keeps it
as [provider artifacts](message-parts.md#provider-artifacts), verbatim, complete
and in order, and returns it only in the field it came from:

| Artifact (`provider` / `artifactType`) | Comes from | Sent back as | Sent to |
| --- | --- | --- | --- |
| `anthropic` / `anthropic_thinking_signature` | Anthropic Messages | The `thinking` block it came with | Any Anthropic Messages request (`same_provider`) |
| `anthropic` / `anthropic_redacted_thinking` | Anthropic Messages | The `redacted_thinking` block | Any Anthropic Messages request (`same_provider`) |
| `openai` / `openai_reasoning_item` | Responses | The reasoning item, unchanged | Any Responses request (`same_provider`) |
| `openai` / `openai_response_item_id` | Responses | The item's `id` | Any Responses request (`same_provider`) |
| `openrouter` / `openrouter_reasoning_details` | Chat Completions that return `reasoning_details` (OpenRouter) | `reasoning_details` on that assistant message | The same endpoint and model only (`same_provider_model`) |
| `google` / `google_thought_signature` | Gemini generateContent | `thoughtSignature` on the part it came on: the same function call or text part; a thought part's, or one on an empty part, goes back as a text-less part in its place | The same endpoint and model only (`same_provider_model`) |

- Anthropic and OpenAI document that their APIs drop reasoning state the target
  model cannot use, so that state goes to every request of the same API,
  including after a model switch.
- A translating gateway cannot say what its upstream does with another model's
  state, so OpenRouter's stays with the endpoint and model that produced it.
  Gemini thought signatures do too: gateways wrap them in their own format.
  Of parallel function calls Gemini signs only the first; the others go back
  unsigned, as they came.
  Only formats verified end to end are kept; currently Gemini's
  (`format: google-gemini-v1`), which carries its thought signatures.
- Reasoning without state that may go to the request (another provider's, or a
  stream cut before its signature arrived) is left out. An assistant message
  left with nothing else to send is left out entirely.
- `replayScope` on a stored artifact records this rule for exporters. The
  runtime applies the current rule to stored data.
- When a provider rejects replayed state (HTTP 400 naming a signature, before
  any output), the request is sent once more without any reasoning state and
  the runtime logs it, so the session continues and only that request's
  reasoning starts over.

Leaving state out changes only the request being sent; the transcript keeps
everything.


## Prompt cache

Plugins mark prompt units worth caching with a provider-neutral `cacheHint` on
messages, content parts, or tool definitions, usually at `model:before`. Before
sending, the runtime turns hints into cache breakpoints for adapters that place
them explicitly (Anthropic Messages: at most 4, 5 minute lifetime). The system
prompt and the tool definitions are candidates by default (priority 50 and 40);
a message or part is a candidate only when it has an `id` and a hint without
`eligible: false` (default priority 60). When a provider caps breakpoints, the
highest priorities win. Adapters that cache automatically (OpenAI-family) ignore
hints; their cache routing goes through `providerOptions.openai.prompt_cache_key`.

`ModelCallParams.promptCache` controls planning for one call: `enabled: false`
or `mode: "off"` plans nothing, and a non-empty `breakpoints` list is sent as
written instead of being planned. Breakpoints outside the adapter's advertised
limits (count, TTL, scope) fail the call before sending. The first-party
`@parel/prompt-cache` plugin hints the end of the conversation history.
