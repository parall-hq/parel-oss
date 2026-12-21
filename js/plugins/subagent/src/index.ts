import {
	definePlugin,
	type Message,
	PAREL_RUNTIME_CAPABILITY,
	type ParelPlugin,
	type RuntimeControl,
} from "@parel/plugin-sdk";
import manifest from "../parel.plugin.json" with { type: "json" };

// @parel/subagent — delegate work to subagents.
//
// A subagent is a child session: the agent it runs brings its own instructions and
// tools, and it works in the background while the caller carries on. The tool only
// starts it. The host later delivers the child's final answer back to this session as
// an `async_callback` input (payload.callbackKind "subagent_result") that opens a new
// turn, which this plugin renders as a <subagent_notification>.
//
// All of it goes through the host's parel.runtime capability; without one the tools
// say so. There is no inline fallback: a bare model call has none of the agent's
// tools, so it cannot do the delegated work.

interface SubagentConfig {
	/** Agent a subagent runs when a call does not name one. */
	agent?: string;
}

interface SubagentToolParams {
	task?: unknown;
	agent?: unknown;
	context?: unknown;
}

const TOOL_NAME = "subagent";
const ASYNC_CALLBACK_TYPE = "async_callback";
const SUBAGENT_CALLBACK_KIND = "subagent_result";

const NO_RUNTIME =
	"Error: subagents require the parel.runtime capability, which this host does not provide.";

/** Closes every task: the child sees only its task, not where its answer goes. */
const RESULT_DELIVERY =
	"You are working as a subagent. Your final answer is delivered automatically to the agent that gave you this task; do not send it anywhere yourself unless the task says to. That agent sees only this answer, not your tool calls or their output, so include the result and the evidence it needs.";

/** Deterministic string hash (djb2) — no Date/Math.random, safe for idempotency keys. */
function hashKey(input: string): string {
	let hash = 5381;
	for (let i = 0; i < input.length; i++) {
		hash = ((hash << 5) + hash + input.charCodeAt(i)) | 0;
	}
	return (hash >>> 0).toString(36);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

/** Render a subagent_result callback payload as a canonical user notification message. */
function renderSubagentResult(p: Record<string, unknown>): Message {
	const status = typeof p.status === "string" ? p.status : "completed";
	const session = typeof p.childSessionId === "string" ? p.childSessionId : "";
	const summary = typeof p.summary === "string" ? p.summary : "";
	return {
		role: "user",
		parts: [
			{
				type: "text",
				text: `<subagent_notification session="${session}" status="${status}">\n${summary}\n</subagent_notification>`,
				visibility: "chat",
			},
		],
	};
}

export default definePlugin({
	name: "@parel/subagent",
	provides: { tools: true, normalize: [ASYNC_CALLBACK_TYPE] },
	execution: manifest.execution as ParelPlugin["execution"],

	async setup(ctx) {
		const config = (ctx.config ?? {}) as SubagentConfig;

		let runtime: RuntimeControl | undefined;
		try {
			runtime = ctx.require<RuntimeControl>(PAREL_RUNTIME_CAPABILITY);
		} catch {
			runtime = undefined;
		}

		ctx.tool(
			{
				name: TOOL_NAME,
				description:
					"Start a subagent: a separate agent with its own tools that works on a task in the background. Returns at once. Its final answer reaches you as a <subagent_notification> in a new turn, which starts only after this turn ends, so you cannot see it in this turn. Start independent tasks together and carry on with other work. When only their answers are left to wait for, end your turn: do not poll or sleep.",
				parameters: {
					type: "object",
					properties: {
						task: {
							type: "string",
							description:
								"The complete task, with any role or constraints the subagent should follow. A fresh subagent sees nothing else of this conversation.",
						},
						agent: {
							type: "string",
							description: "Which agent it runs. Omit for the default.",
						},
						context: {
							type: "string",
							enum: ["fresh", "fork"],
							description:
								"fresh (default): starts with the task alone. fork: starts with this conversation up to the previous turn; it does not see the current turn, so put what matters from it in the task.",
						},
					},
					required: ["task"],
				},
			},
			async (params: SubagentToolParams, toolCtx) => {
				if (!runtime) return NO_RUNTIME;
				const task = typeof params.task === "string" ? params.task.trim() : "";
				if (!task) return "Error: 'task' is required.";

				const context = params.context === "fork" ? "fork" : "fresh";
				const agent = typeof params.agent === "string" ? params.agent : config.agent;
				if (context === "fresh" && !agent) {
					return "Error: a fresh subagent needs an 'agent' (pass `agent` or set config.agent).";
				}
				const origin = toolCtx.invocation
					? {
							parentTurnId: toolCtx.invocation.turnId,
							parentStepId: String(toolCtx.invocation.stepNumber),
							parentToolCallId: toolCtx.invocation.toolCallId,
							originPlugin: toolCtx.invocation.pluginName,
						}
					: undefined;
				try {
					const handle = await runtime.startChildSession({
						input: `${task}\n\n${RESULT_DELIVERY}`,
						mode: "async",
						context,
						...(agent ? { agent } : {}),
						// Plugin-side portion of the idempotency key; the host augments it with
						// the parent session/turn/step/tool identity so a workflow-step retry is
						// a no-op without colliding with another tool call.
						idempotencyKey: hashKey(`${agent ?? "parent"}\n${task}`),
						...(origin ? { origin } : {}),
					});
					return `Started subagent (invocation ${handle.childInvocationId}, session ${handle.childSessionId}). It works on its own now; its answer reaches you only after this turn ends, as a <subagent_notification> in a new turn. Until then you do not know what it found.`;
				} catch (err) {
					const msg = err instanceof Error ? err.message : String(err);
					return `Failed to start subagent: ${msg}`;
				}
			},
		);

		ctx.tool(
			{
				name: "subagent_status",
				description:
					"Check a subagent's state by its invocation id. For when someone asks; do not call it to wait for an answer.",
				parameters: {
					type: "object",
					properties: {
						invocation_id: {
							type: "string",
							description: "The invocation id returned when the subagent was started.",
						},
					},
					required: ["invocation_id"],
				},
			},
			async (params: { invocation_id?: unknown }) => {
				if (!runtime) return NO_RUNTIME;
				const id = typeof params.invocation_id === "string" ? params.invocation_id.trim() : "";
				if (!id) return "Error: 'invocation_id' is required.";
				try {
					const child = await runtime.getChild(id);
					const fields = [`status=${child.status}`];
					if (child.childSessionId) fields.push(`session=${child.childSessionId}`);
					if (child.resultRef) fields.push(`result=${child.resultRef}`);
					if (child.error) {
						fields.push(
							`error=${child.error instanceof Error ? child.error.message : String(child.error)}`,
						);
					}
					return fields.join(" ");
				} catch (err) {
					return `Failed to get subagent status: ${err instanceof Error ? err.message : String(err)}`;
				}
			},
		);

		ctx.tool(
			{
				name: "subagent_cancel",
				description: "Cancel a running subagent (and its descendants) by invocation id.",
				parameters: {
					type: "object",
					properties: {
						invocation_id: { type: "string", description: "The invocation id to cancel." },
					},
					required: ["invocation_id"],
				},
			},
			async (params: { invocation_id?: unknown }) => {
				if (!runtime) return NO_RUNTIME;
				const id = typeof params.invocation_id === "string" ? params.invocation_id.trim() : "";
				if (!id) return "Error: 'invocation_id' is required.";
				try {
					await runtime.cancelChild(id);
					return `Cancelled subagent ${id}.`;
				} catch (err) {
					return `Failed to cancel subagent: ${err instanceof Error ? err.message : String(err)}`;
				}
			},
		);

		ctx.tool(
			{
				name: "subagent_signal",
				description: "Send a follow-up message to a running subagent to redirect it.",
				parameters: {
					type: "object",
					properties: {
						invocation_id: { type: "string", description: "The invocation id to message." },
						message: { type: "string", description: "The follow-up message for the subagent." },
					},
					required: ["invocation_id", "message"],
				},
			},
			async (params: { invocation_id?: unknown; message?: unknown }) => {
				if (!runtime) return NO_RUNTIME;
				const id = typeof params.invocation_id === "string" ? params.invocation_id.trim() : "";
				const message = typeof params.message === "string" ? params.message.trim() : "";
				if (!id) return "Error: 'invocation_id' is required.";
				if (!message) return "Error: 'message' is required.";
				try {
					await runtime.signalChild(id, message);
					return `Signalled subagent ${id}.`;
				} catch (err) {
					return `Failed to signal subagent: ${err instanceof Error ? err.message : String(err)}`;
				}
			},
		);

		// The host takes the result in at the start of the turn it opens, so it is part of
		// the transcript. Nothing else consumes it: a result that arrives while another
		// turn runs waits for its own.
		ctx.normalize?.([ASYNC_CALLBACK_TYPE], async (_type, payload) =>
			isRecord(payload) && payload.callbackKind === SUBAGENT_CALLBACK_KIND
				? [renderSubagentResult(payload)]
				: null,
		);
	},
});
