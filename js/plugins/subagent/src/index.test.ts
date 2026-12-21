import {
	type Message,
	type NormalizeContext,
	type NormalizeHandler,
	PAREL_RUNTIME_CAPABILITY,
	type PluginContext,
	type RuntimeControl,
	type ToolDefinition,
	type ToolHandler,
	type ToolHandlerContext,
} from "@parel/plugin-sdk";
import { describe, expect, it, vi } from "vitest";
import subagentPlugin from "./index.js";

interface Harness {
	ctx: PluginContext;
	tools: Map<string, { def: ToolDefinition; handler: ToolHandler }>;
	hooks: string[];
	normalizers: { types: string[]; handler: NormalizeHandler }[];
}

function makeHarness(opts: {
	config?: Record<string, unknown>;
	runtime?: RuntimeControl;
}): Harness {
	const hooks: string[] = [];
	const normalizers: Harness["normalizers"] = [];
	const tools = new Map<string, { def: ToolDefinition; handler: ToolHandler }>();

	const ctx = {
		config: opts.config ?? {},
		store: {} as PluginContext["store"],
		log: { debug() {}, info() {}, warn() {}, error() {} },
		require<T>(name: string): T {
			if (name === PAREL_RUNTIME_CAPABILITY && opts.runtime) return opts.runtime as T;
			throw new Error(`capability not provided: ${name}`);
		},
		tool(def: ToolDefinition, handler: ToolHandler) {
			tools.set(def.name, { def, handler });
		},
		hook(event: string) {
			hooks.push(event);
		},
		normalize(types: string[], handler: NormalizeHandler) {
			normalizers.push({ types, handler });
		},
		provide() {},
		interrupt() {},
	} as unknown as PluginContext;

	return { ctx, tools, hooks, normalizers };
}

function toolOf(h: Harness, name: string): ToolHandler {
	const t = h.tools.get(name);
	if (!t) throw new Error(`tool not registered: ${name}`);
	return t.handler;
}

const toolCtx = {
	session: { id: "sess-1" },
	invocation: {
		sessionId: "sess-1",
		turnId: "turn-1",
		stepNumber: 3,
		toolCallId: "tc-1",
		toolName: "subagent",
		pluginName: "@parel/subagent",
	},
	log: {},
	store: {},
} as unknown as ToolHandlerContext;

function spawningRuntime() {
	const startChildSession = vi.fn().mockResolvedValue({
		childInvocationId: "inv-1",
		childSessionId: "child-1",
	});
	return { startChildSession, runtime: { startChildSession } as unknown as RuntimeControl };
}

describe("@parel/subagent", () => {
	it("starts a child session and returns at once", async () => {
		const { startChildSession, runtime } = spawningRuntime();
		const h = makeHarness({ runtime, config: { agent: "researcher" } });
		await subagentPlugin.setup(h.ctx);

		const result = await toolOf(h, "subagent")({ task: "  research X " }, toolCtx);

		expect(startChildSession).toHaveBeenCalledOnce();
		const arg = startChildSession.mock.calls[0][0];
		expect(arg).toMatchObject({
			agent: "researcher",
			mode: "async",
			context: "fresh",
			origin: {
				parentTurnId: "turn-1",
				parentStepId: "3",
				parentToolCallId: "tc-1",
				originPlugin: "@parel/subagent",
			},
		});
		expect(typeof arg.idempotencyKey).toBe("string");
		// The task first, as written; then where its answer goes.
		expect(arg.input).toMatch(/^research X\n\nYou are working as a subagent\./);
		expect(arg.input).toContain("delivered automatically");
		expect(result).toContain("inv-1");
		expect(result).toContain("child-1");
	});

	it("rejects an empty task", async () => {
		const { startChildSession, runtime } = spawningRuntime();
		const h = makeHarness({ runtime, config: { agent: "a" } });
		await subagentPlugin.setup(h.ctx);
		expect(await toolOf(h, "subagent")({ task: "   " }, toolCtx)).toContain("required");
		expect(startChildSession).not.toHaveBeenCalled();
	});

	it("needs to know which agent a fresh child runs; a fork runs the caller's", async () => {
		const { startChildSession, runtime } = spawningRuntime();
		const h = makeHarness({ runtime });
		await subagentPlugin.setup(h.ctx);

		expect(await toolOf(h, "subagent")({ task: "x" }, toolCtx)).toContain("needs an 'agent'");
		expect(startChildSession).not.toHaveBeenCalled();

		const forked = await toolOf(h, "subagent")({ task: "x", context: "fork" }, toolCtx);
		expect(forked).toContain("child-1");
		const arg = startChildSession.mock.calls[0][0];
		expect(arg.agent).toBeUndefined();
		expect(arg.context).toBe("fork");
	});

	it("reports a refused start instead of claiming one", async () => {
		const startChildSession = vi.fn().mockRejectedValue(new Error("limit reached"));
		const h = makeHarness({
			runtime: { startChildSession } as unknown as RuntimeControl,
			config: { agent: "a" },
		});
		await subagentPlugin.setup(h.ctx);
		expect(await toolOf(h, "subagent")({ task: "x" }, toolCtx)).toBe(
			"Failed to start subagent: limit reached",
		);
	});

	it("every tool says so when the host has no parel.runtime", async () => {
		const h = makeHarness({ config: { agent: "a" } });
		await subagentPlugin.setup(h.ctx);
		const calls: Record<string, Record<string, unknown>> = {
			subagent: { task: "x" },
			subagent_status: { invocation_id: "inv-1" },
			subagent_cancel: { invocation_id: "inv-1" },
			subagent_signal: { invocation_id: "inv-1", message: "m" },
		};
		expect([...h.tools.keys()].sort()).toEqual(Object.keys(calls).sort());
		for (const [name, params] of Object.entries(calls)) {
			expect(await toolOf(h, name)(params, toolCtx)).toContain("parel.runtime");
		}
	});

	it("renders its own results at intake and leaves other callbacks alone", async () => {
		const h = makeHarness({});
		await subagentPlugin.setup(h.ctx);
		expect(h.normalizers.map((n) => n.types)).toEqual([["async_callback"]]);
		const normalize = (payload: unknown) =>
			h.normalizers[0].handler("async_callback", payload, {} as NormalizeContext);

		const messages = (await normalize({
			callbackKind: "subagent_result",
			childSessionId: "child-1",
			status: "completed",
			summary: "found 3 things",
		})) as Message[];
		expect(messages).toEqual([
			{
				role: "user",
				parts: [
					{
						type: "text",
						text: '<subagent_notification session="child-1" status="completed">\nfound 3 things\n</subagent_notification>',
						visibility: "chat",
					},
				],
			},
		]);
		expect(await normalize({ callbackKind: "approval_result" })).toBeNull();
		// No step hook: a result never surfaces inside a turn that is already running.
		expect(h.hooks).toEqual([]);
	});

	it("subagent_status: reports child state via runtime.getChild", async () => {
		const getChild = vi.fn().mockResolvedValue({ status: "running", childSessionId: "child-9" });
		const runtime = { getChild } as unknown as RuntimeControl;
		const h = makeHarness({ runtime });
		await subagentPlugin.setup(h.ctx);

		const result = await toolOf(h, "subagent_status")({ invocation_id: "inv-9" }, toolCtx);
		expect(getChild).toHaveBeenCalledWith("inv-9");
		expect(result).toContain("status=running");
		expect(result).toContain("session=child-9");
	});

	it("subagent_cancel / subagent_signal: call runtime and ack", async () => {
		const cancelChild = vi.fn().mockResolvedValue(undefined);
		const signalChild = vi.fn().mockResolvedValue(undefined);
		const runtime = { cancelChild, signalChild } as unknown as RuntimeControl;
		const h = makeHarness({ runtime });
		await subagentPlugin.setup(h.ctx);

		expect(await toolOf(h, "subagent_cancel")({ invocation_id: "inv-1" }, toolCtx)).toContain(
			"Cancelled",
		);
		expect(cancelChild).toHaveBeenCalledWith("inv-1");

		const signal = await toolOf(h, "subagent_signal")(
			{ invocation_id: "inv-1", message: "focus on X" },
			toolCtx,
		);
		expect(signal).toContain("Signalled");
		expect(signalChild).toHaveBeenCalledWith("inv-1", "focus on X");
	});

	it("subagent_signal requires a message", async () => {
		const runtime = { signalChild: vi.fn() } as unknown as RuntimeControl;
		const h = makeHarness({ runtime });
		await subagentPlugin.setup(h.ctx);
		const result = await toolOf(h, "subagent_signal")({ invocation_id: "inv-1" }, toolCtx);
		expect(result).toContain("required");
	});
});
