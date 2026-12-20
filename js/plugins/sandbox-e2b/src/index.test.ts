import { SandboxNotFoundError } from "@e2b/code-interpreter";
import { PAREL_SANDBOX_CAPABILITY, type SandboxCapability } from "@parel/capability-sandbox";
import {
	LifecycleEvent,
	type LifecycleEventType,
	type PluginContext,
	type ToolDefinition,
	type ToolHandler,
} from "@parel/plugin-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SandboxPortsCapability, SandboxProcessCapability } from "./index.js";
import sandboxE2bPlugin from "./index.js";

const sandboxMock = vi.hoisted(() => ({
	create: vi.fn(),
	connect: vi.fn(),
	kill: vi.fn(),
}));

const FakeCommandExitError = vi.hoisted(
	() =>
		class FakeCommandExitError extends Error {
			exitCode: number;
			stdout: string;
			stderr: string;
			constructor(result: { exitCode: number; stdout: string; stderr: string }) {
				super(`exit status ${result.exitCode}`);
				this.exitCode = result.exitCode;
				this.stdout = result.stdout;
				this.stderr = result.stderr;
			}
		},
);

const FakeSandboxNotFoundError = vi.hoisted(
	() =>
		class FakeSandboxNotFoundError extends Error {
			constructor(message: string) {
				super(message);
				this.name = "SandboxNotFoundError";
			}
		},
);

vi.mock("@e2b/code-interpreter", () => ({
	Sandbox: {
		create: sandboxMock.create,
		connect: sandboxMock.connect,
		kill: sandboxMock.kill,
	},
	CommandExitError: FakeCommandExitError,
	SandboxNotFoundError: FakeSandboxNotFoundError,
}));

// Every reconnect sets the sandbox's idle timer to the configured timeout.
const CONNECT_OPTS = { apiKey: "test-key", timeoutMs: 300_000 };

interface Harness {
	ctx: PluginContext;
	provided: Map<string, unknown>;
	hooks: Map<LifecycleEventType, (hookCtx?: unknown) => Promise<void>>;
	tools: Map<string, ToolHandler>;
	store: Map<string, unknown>;
}

// In-memory InstanceStore with real cas() semantics. One of these shared by two
// harnesses simulates two sessions of the same agent instance.
function makeInstanceStore() {
	const rows = new Map<string, { value: unknown; version: number }>();
	return {
		rows,
		async get<T>(key: string) {
			const row = rows.get(key);
			return row ? { value: row.value as T, version: row.version } : null;
		},
		async set<T>(key: string, value: T) {
			rows.set(key, { value, version: (rows.get(key)?.version ?? 0) + 1 });
		},
		async delete(key: string) {
			rows.delete(key);
		},
		async list(prefix?: string) {
			return [...rows.keys()].filter((key) => !prefix || key.startsWith(prefix));
		},
		async cas<T>(key: string, expectedVersion: number | null, value: T) {
			const current = rows.get(key)?.version ?? null;
			if (current !== expectedVersion) return false;
			rows.set(key, { value, version: (current ?? 0) + 1 });
			return true;
		},
		async casDelete(key: string, expectedVersion: number) {
			const current = rows.get(key)?.version ?? null;
			if (current !== expectedVersion) return false;
			rows.delete(key);
			return true;
		},
	};
}

function makeHarness(
	config: Record<string, unknown> = { apiKey: "test-key" },
	instanceStore?: ReturnType<typeof makeInstanceStore>,
): Harness {
	const provided = new Map<string, unknown>();
	const hooks = new Map<LifecycleEventType, (hookCtx?: unknown) => Promise<void>>();
	const tools = new Map<string, ToolHandler>();
	const store = new Map<string, unknown>();
	const ctx = {
		config,
		store: {
			async get<T>(key: string) {
				return (store.get(key) as T | undefined) ?? null;
			},
			async set<T>(key: string, value: T) {
				store.set(key, value);
			},
			async delete(key: string) {
				store.delete(key);
			},
			async list(prefix?: string) {
				return [...store.keys()].filter((key) => !prefix || key.startsWith(prefix));
			},
		},
		instanceStore,
		instance: instanceStore ? { key: "main", ephemeral: false } : undefined,
		inputs: {} as PluginContext["inputs"],
		model: {} as PluginContext["model"],
		log: { debug() {}, info() {}, warn() {}, error() {} },
		require() {
			throw new Error("no required capabilities");
		},
		provide(name: string, implementation: unknown) {
			provided.set(name, implementation);
		},
		hook(event: LifecycleEventType, handler: (hookCtx?: unknown) => Promise<void>) {
			hooks.set(event, handler);
		},
		tool(def: ToolDefinition, handler: ToolHandler) {
			tools.set(def.name, handler);
		},
		interrupt() {},
	} as unknown as PluginContext;
	return { ctx, provided, hooks, tools, store };
}

function makeSandbox() {
	const commandRun = vi.fn();
	const commandList = vi.fn().mockResolvedValue([{ pid: 42 }]);
	const commandKill = vi.fn().mockResolvedValue(true);
	// Mirrors the real e2b SDK: default text read; {format:"bytes"} → Uint8Array.
	const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
	const filesRead = vi.fn().mockImplementation((_path: string, opts?: { format?: string }) => {
		if (opts?.format === "bytes") return Promise.resolve(PNG_BYTES);
		return Promise.resolve("file contents");
	});
	const filesWrite = vi.fn().mockResolvedValue(undefined);
	const filesList = vi.fn().mockResolvedValue([{ name: "a.txt" }, { name: "b.txt" }]);
	return {
		sandboxId: "sbx_1",
		files: {
			read: filesRead,
			write: filesWrite,
			list: filesList,
		},
		commands: {
			run: commandRun,
			list: commandList,
			kill: commandKill,
		},
		getHost: vi.fn((port: number) => `${port}.sandbox.example`),
		kill: vi.fn().mockResolvedValue(undefined),
		// Instance connect: how keepAliveFor lengthens the sandbox's timer.
		connect: vi.fn().mockResolvedValue(undefined),
	};
}

const toolCtx = { session: { id: "s" }, log: {}, store: {} } as never;

describe("@parel/sandbox-e2b", () => {
	beforeEach(() => {
		sandboxMock.create.mockReset();
		sandboxMock.connect.mockReset();
		sandboxMock.kill.mockReset();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("creates a real sandbox on session:start using config", async () => {
		const sandbox = makeSandbox();
		sandboxMock.create.mockResolvedValue(sandbox);
		const h = makeHarness({ apiKey: "test-key", template: "base", timeout: 60_000 });
		await sandboxE2bPlugin.setup(h.ctx);
		await h.hooks.get(LifecycleEvent.SessionStart)?.();
		expect(sandboxMock.create).toHaveBeenCalledWith("base", {
			timeoutMs: 60_000,
			apiKey: "test-key",
			envs: {},
			metadata: {},
		});
	});

	it("tags a new sandbox with the session's agent and org in E2B metadata", async () => {
		sandboxMock.create.mockResolvedValue(makeSandbox());
		const h = makeHarness();
		await sandboxE2bPlugin.setup(h.ctx);
		await h.hooks.get(LifecycleEvent.SessionStart)?.({
			session: { id: "ssn_1", agentId: "agt_1", orgId: "org_1" },
		});
		expect(sandboxMock.create).toHaveBeenCalledWith(
			"base",
			expect.objectContaining({
				metadata: { parelOrgId: "org_1", parelAgentId: "agt_1", parelSessionId: "ssn_1" },
			}),
		);
	});

	it("tags a sandbox first created by a tool call from the tool's session", async () => {
		const sandbox = makeSandbox();
		sandbox.commands.run.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
		sandboxMock.create.mockResolvedValue(sandbox);
		const h = makeHarness();
		await sandboxE2bPlugin.setup(h.ctx);
		await h.tools.get("bash")?.({ command: "true" }, {
			...toolCtx,
			session: { id: "ssn_2", agentId: "agt_2", orgId: "org_2" },
		} as never);
		expect(sandboxMock.create).toHaveBeenCalledWith(
			"base",
			expect.objectContaining({
				metadata: { parelOrgId: "org_2", parelAgentId: "agt_2", parelSessionId: "ssn_2" },
			}),
		);
	});

	it("injects config.env into the sandbox at cold-start", async () => {
		const sandbox = makeSandbox();
		sandboxMock.create.mockResolvedValue(sandbox);
		const h = makeHarness({ apiKey: "test-key", env: { FOO: "bar", TOKEN: "abc" } });
		await sandboxE2bPlugin.setup(h.ctx);
		await h.hooks.get(LifecycleEvent.SessionStart)?.();
		expect(sandboxMock.create).toHaveBeenCalledWith(
			"base",
			expect.objectContaining({ envs: { FOO: "bar", TOKEN: "abc" } }),
		);
	});

	it("keeps legacy bash and file tools", async () => {
		const sandbox = makeSandbox();
		sandbox.commands.run.mockResolvedValue({ exitCode: 0, stdout: "hello\n", stderr: "" });
		sandboxMock.create.mockResolvedValue(sandbox);
		const h = makeHarness();
		await sandboxE2bPlugin.setup(h.ctx);
		await h.hooks.get(LifecycleEvent.SessionStart)?.();

		expect(await h.tools.get("bash")?.({ command: "echo hi" }, toolCtx)).toEqual({
			content: "hello\n",
			isError: false,
		});
		expect(sandbox.commands.run).toHaveBeenCalledWith("echo hi", { timeoutMs: 120_000 });

		await h.tools.get("file_write")?.({ path: "/tmp/x", content: "data" }, toolCtx);
		expect(sandbox.files.write).toHaveBeenCalledWith("/tmp/x", "data");

		expect(await h.tools.get("file_read")?.({ path: "/tmp/x" }, toolCtx)).toBe("file contents");
		expect(sandbox.files.read).toHaveBeenCalledWith("/tmp/x");
	});

	it("injects per-turn invocation context as per-command env on bash", async () => {
		const sandbox = makeSandbox();
		sandbox.commands.run.mockResolvedValue({ exitCode: 0, stdout: "ok\n", stderr: "" });
		sandboxMock.create.mockResolvedValue(sandbox);
		const h = makeHarness();
		await sandboxE2bPlugin.setup(h.ctx);
		await h.hooks.get(LifecycleEvent.SessionStart)?.();

		const ctxWithInvocation = {
			...toolCtx,
			invocationContext: {
				inputId: "in_1",
				turnId: "t_1",
				// non-string value must be JSON-stringified into the env
				context: { PRLL_CHAT_ID: "chat_9", PRLL_SEQ: 7 },
			},
		} as never;
		expect(
			await h.tools.get("bash")?.({ command: "parall messages send hi" }, ctxWithInvocation),
		).toEqual({ content: "ok\n", isError: false });
		expect(sandbox.commands.run).toHaveBeenCalledWith("parall messages send hi", {
			timeoutMs: 120_000,
			envs: { PRLL_CHAT_ID: "chat_9", PRLL_SEQ: "7" },
		});
	});

	it("merges cold-start config.env under per-turn invocation env on bash", async () => {
		const sandbox = makeSandbox();
		sandbox.commands.run.mockResolvedValue({ exitCode: 0, stdout: "ok\n", stderr: "" });
		sandboxMock.create.mockResolvedValue(sandbox);
		const h = makeHarness({
			apiKey: "test-key",
			env: { BASE_TOKEN: "static", PRLL_CHAT_ID: "old" },
		});
		await sandboxE2bPlugin.setup(h.ctx);
		await h.hooks.get(LifecycleEvent.SessionStart)?.();

		const ctxWithInvocation = {
			...toolCtx,
			invocationContext: { inputId: "i", turnId: "t", context: { PRLL_CHAT_ID: "new" } },
		} as never;
		await h.tools.get("bash")?.({ command: "env" }, ctxWithInvocation);
		// Static config.env is preserved; the per-turn value wins on a key conflict.
		expect(sandbox.commands.run).toHaveBeenCalledWith("env", {
			timeoutMs: 120_000,
			envs: { BASE_TOKEN: "static", PRLL_CHAT_ID: "new" },
		});
	});

	it("treats an explicit null context value as a clear, not a fallback to config.env", async () => {
		const sandbox = makeSandbox();
		sandbox.commands.run.mockResolvedValue({ exitCode: 0, stdout: "ok\n", stderr: "" });
		sandboxMock.create.mockResolvedValue(sandbox);
		const h = makeHarness({ apiKey: "test-key", env: { PRLL_CHAT_ID: "static" } });
		await sandboxE2bPlugin.setup(h.ctx);
		await h.hooks.get(LifecycleEvent.SessionStart)?.();

		const ctxWithNull = {
			...toolCtx,
			invocationContext: { inputId: "i", turnId: "t", context: { PRLL_CHAT_ID: null } },
		} as never;
		await h.tools.get("bash")?.({ command: "env" }, ctxWithNull);
		// Explicit null clears the key (empty string) instead of leaking the static value.
		expect(sandbox.commands.run).toHaveBeenCalledWith("env", {
			timeoutMs: 120_000,
			envs: { PRLL_CHAT_ID: "" },
		});
	});

	it("declares it consumes invocation context in the static manifest", () => {
		expect(sandboxE2bPlugin.consumes?.invocationContext).toBe(true);
	});

	it("provides the standard parel.sandbox capability", async () => {
		const sandbox = makeSandbox();
		sandbox.commands.run.mockResolvedValue({ exitCode: 0, stdout: "hello\n", stderr: "" });
		sandboxMock.create.mockResolvedValue(sandbox);
		const h = makeHarness();
		await sandboxE2bPlugin.setup(h.ctx);
		await h.hooks.get(LifecycleEvent.SessionStart)?.();

		const capability = h.provided.get(PAREL_SANDBOX_CAPABILITY) as SandboxCapability;
		expect(capability.provider).toBe("e2b");
		expect(capability.id).toBe("sbx_1");

		const result = await capability.process?.exec(["echo", "hello world"]);
		expect(sandbox.commands.run).toHaveBeenCalledWith("echo 'hello world'", { timeoutMs: 120_000 });
		expect(result).toEqual({ stdout: "hello\n", stderr: "", exitCode: 0 });

		const entries = await capability.fs?.listDir("/tmp");
		expect(entries).toEqual([
			{ name: "a.txt", path: undefined, type: "unknown" },
			{ name: "b.txt", path: undefined, type: "unknown" },
		]);
	});

	it("legacy 'filesystem' view honors base64 reads (filesystem-tools image path)", async () => {
		// Regression: the hand-rolled legacy view used to drop the options
		// argument, silently returning mangled UTF-8 for base64 requests — the
		// exact combination filesystem-tools' workspace_read_file image branch
		// depends on (its magic-byte self-check then rejected every image).
		const sandbox = makeSandbox();
		sandboxMock.create.mockResolvedValue(sandbox);
		const h = makeHarness();
		await sandboxE2bPlugin.setup(h.ctx);
		await h.hooks.get(LifecycleEvent.SessionStart)?.();
		const filesystem = h.provided.get("filesystem") as {
			readFile(path: string, opts?: { encoding?: string; maxChars?: number }): Promise<string>;
		};
		const encoded = await filesystem.readFile("/workspace/square.png", { encoding: "base64" });
		// Decodes back to the exact bytes — magic-byte intact (the tool's
		// self-check equivalence condition).
		const decoded = Buffer.from(encoded, "base64");
		expect([...decoded.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
		expect(sandbox.files.read).toHaveBeenCalledWith("/workspace/square.png", {
			format: "bytes",
		});
		// Text reads stay on the default path.
		await expect(filesystem.readFile("/workspace/a.txt")).resolves.toBe("file contents");
	});

	it("provides process and ports capabilities backed by the E2B sandbox", async () => {
		const sandbox = makeSandbox();
		sandbox.commands.run.mockResolvedValueOnce({
			pid: 42,
			disconnect: vi.fn().mockResolvedValue(undefined),
		});
		sandboxMock.create.mockResolvedValue(sandbox);
		const h = makeHarness();
		await sandboxE2bPlugin.setup(h.ctx);
		await h.hooks.get(LifecycleEvent.SessionStart)?.();

		const processes = h.provided.get("process") as SandboxProcessCapability;
		const ports = h.provided.get("ports") as SandboxPortsCapability;
		expect(processes).toBeDefined();
		expect(ports).toBeDefined();

		const process = await processes.start("pnpm dev", { cwd: "/workspace/repo" });
		expect(process).toMatchObject({
			pid: 42,
			command: "pnpm dev",
			cwd: "/workspace/repo",
			status: "running",
		});
		expect(sandbox.commands.run).toHaveBeenCalledWith(
			expect.stringContaining("bash -lc"),
			expect.objectContaining({ background: true, cwd: "/workspace/repo" }),
		);

		sandbox.commands.run
			.mockResolvedValueOnce({ stdout: "ready\n", stderr: "", exitCode: 0 })
			.mockResolvedValueOnce({ stdout: "", stderr: "", exitCode: 0 });
		const tail = await processes.tail(process.id, { maxBytes: 100 });
		expect(tail).toMatchObject({
			stdout: "ready\n",
			stderrPath: process.stderrPath,
		});

		await expect(processes.stop(process.id)).resolves.toMatchObject({ stopped: true });
		expect(sandbox.commands.kill).toHaveBeenCalledWith(42);

		const port = await ports.expose(3000, { protocol: "http" });
		expect(port).toMatchObject({
			port: 3000,
			host: "3000.sandbox.example",
			url: "http://3000.sandbox.example",
		});
		await expect(ports.list()).resolves.toEqual([expect.objectContaining({ port: 3000 })]);
		await expect(ports.revoke(3000)).resolves.toBe(true);
	});

	it("reports a finished process as completed via its exit_code file", async () => {
		const sandbox = makeSandbox();
		sandbox.commands.run.mockResolvedValueOnce({
			pid: 42,
			disconnect: vi.fn().mockResolvedValue(undefined),
		});
		sandbox.commands.list.mockResolvedValue([]); // the pid is gone
		sandboxMock.create.mockResolvedValue(sandbox);
		const h = makeHarness();
		await sandboxE2bPlugin.setup(h.ctx);
		await h.hooks.get(LifecycleEvent.SessionStart)?.();

		const processes = h.provided.get("process") as SandboxProcessCapability;
		const process = await processes.start("pnpm dev");
		sandbox.files.read.mockImplementation((path: string) =>
			path.endsWith("exit_code") ? Promise.resolve("0") : Promise.resolve("file contents"),
		);

		const listed = await processes.list();
		expect(listed).toEqual([expect.objectContaining({ id: process.id, status: "completed" })]);
	});

	it("without an API key, session start and tools fail loudly with the real reason", async () => {
		const h = makeHarness({});
		await sandboxE2bPlugin.setup(h.ctx);
		await expect(h.hooks.get(LifecycleEvent.SessionStart)?.()).rejects.toThrow(
			"E2B API key not provided",
		);
		await expect(h.tools.get("bash")?.({ command: "echo hi" }, toolCtx)).rejects.toThrow(
			"E2B API key not provided",
		);
		expect(sandboxMock.create).not.toHaveBeenCalled();
	});

	it("destroys the sandbox on session:end", async () => {
		const sandbox = makeSandbox();
		sandboxMock.create.mockResolvedValue(sandbox);
		sandboxMock.kill.mockResolvedValue(true);
		const h = makeHarness();
		await sandboxE2bPlugin.setup(h.ctx);
		await h.hooks.get(LifecycleEvent.SessionStart)?.();
		await h.hooks.get(LifecycleEvent.SessionEnd)?.();
		expect(sandboxMock.kill).toHaveBeenCalledWith("sbx_1", { apiKey: "test-key" });
		expect(h.store.has("e2b_sandbox_id")).toBe(false);
	});

	it("session:end kills the stored sandbox even without a live handle", async () => {
		sandboxMock.kill.mockResolvedValue(true);
		const h = makeHarness();
		await sandboxE2bPlugin.setup(h.ctx);
		h.store.set("e2b_sandbox_id", "sbx_orphan");
		await h.hooks.get(LifecycleEvent.SessionEnd)?.();
		expect(sandboxMock.kill).toHaveBeenCalledWith("sbx_orphan", { apiKey: "test-key" });
		expect(h.store.has("e2b_sandbox_id")).toBe(false);
	});

	it("declares its apiKey secret requirement from the static manifest", () => {
		expect(sandboxE2bPlugin.requires?.secrets?.apiKey).toEqual({
			description: expect.stringContaining("E2B API key"),
			required: true,
		});
	});

	describe("non-zero exit (e2b SDK 2.x throws CommandExitError)", () => {
		it("bash tool reports a failing command as an error RESULT — not a crash, not a success", async () => {
			const sandbox = makeSandbox();
			sandbox.commands.run.mockRejectedValue(
				new FakeCommandExitError({
					exitCode: 1,
					stdout: "",
					stderr: "cat: /tmp/x: No such file or directory",
				}),
			);
			sandboxMock.create.mockResolvedValue(sandbox);
			const h = makeHarness();
			await sandboxE2bPlugin.setup(h.ctx);
			await h.hooks.get(LifecycleEvent.SessionStart)?.();

			expect(await h.tools.get("bash")?.({ command: "cat /tmp/x" }, toolCtx)).toEqual({
				content: "Exit code: 1\ncat: /tmp/x: No such file or directory",
				isError: true,
			});
		});

		// Staging repro matrix. The tool used to return a bare string, which the
		// runtime records with `isError ?? false` — so EVERY row below persisted as
		// `success`. The old `exitCode !== 0 && stderr` guard additionally threw the
		// exit code away when the command failed silently, and its stdout/stderr
		// branches were mutually exclusive, so one stream was always lost.
		it.each([
			{
				name: "exit 0 stays a success",
				result: { exitCode: 0, stdout: "", stderr: "" },
				expected: { content: "", isError: false },
			},
			{
				name: "exit 0 keeps stdout verbatim when stderr is empty",
				result: { exitCode: 0, stdout: "hello\n", stderr: "" },
				expected: { content: "hello\n", isError: false },
			},
			{
				// `parall messages send …; cd ~; sed …`: the send failed and wrote
				// its error to stderr, the trailing command exited 0. Rendering
				// stdout alone showed the model an empty success.
				name: "exit 0 still shows stderr from an earlier failing command in the line",
				result: { exitCode: 0, stdout: "", stderr: '{"error":"Chat ID required"}' },
				expected: { content: '{"error":"Chat ID required"}', isError: false },
			},
			{
				name: "exit 0 keeps BOTH stdout and stderr",
				result: { exitCode: 0, stdout: '{"id":"msg_1"}', stderr: "Sent prll://msg_1" },
				expected: { content: '{"id":"msg_1"}\nSent prll://msg_1', isError: false },
			},
			{
				name: "exit 7 with no output keeps its exit code",
				result: { exitCode: 7, stdout: "", stderr: "" },
				expected: { content: "Exit code: 7", isError: true },
			},
			{
				name: "command not found keeps exit 127 and stderr",
				result: { exitCode: 127, stdout: "", stderr: "bash: nope: command not found" },
				expected: { content: "Exit code: 127\nbash: nope: command not found", isError: true },
			},
			{
				name: "a failure keeps BOTH stdout and stderr",
				result: { exitCode: 9, stdout: "partial work", stderr: "failure" },
				expected: { content: "Exit code: 9\npartial work\nfailure", isError: true },
			},
		])("bash tool: $name", async ({ result, expected }) => {
			const sandbox = makeSandbox();
			// e2b 2.x resolves on a zero exit and throws CommandExitError otherwise.
			if (result.exitCode === 0) sandbox.commands.run.mockResolvedValue(result);
			else sandbox.commands.run.mockRejectedValue(new FakeCommandExitError(result));
			sandboxMock.create.mockResolvedValue(sandbox);
			const h = makeHarness();
			await sandboxE2bPlugin.setup(h.ctx);
			await h.hooks.get(LifecycleEvent.SessionStart)?.();

			expect(await h.tools.get("bash")?.({ command: "probe" }, toolCtx)).toEqual(expected);
		});

		it("exec capability keeps stdout-only text on success (plugins parse it)", async () => {
			const sandbox = makeSandbox();
			sandbox.commands.run.mockResolvedValue({
				exitCode: 0,
				stdout: "main\n",
				stderr: "warning: noise",
			});
			sandboxMock.create.mockResolvedValue(sandbox);
			const h = makeHarness();
			await sandboxE2bPlugin.setup(h.ctx);
			await h.hooks.get(LifecycleEvent.SessionStart)?.();

			const exec = h.provided.get("exec") as { run(cmd: string): Promise<string> };
			expect(await exec.run("git branch --show-current")).toBe("main\n");
		});

		it("sandbox capability exec surfaces exitCode/stderr as a result", async () => {
			const sandbox = makeSandbox();
			sandbox.commands.run.mockRejectedValue(
				new FakeCommandExitError({ exitCode: 2, stdout: "partial", stderr: "boom" }),
			);
			sandboxMock.create.mockResolvedValue(sandbox);
			const h = makeHarness();
			await sandboxE2bPlugin.setup(h.ctx);
			await h.hooks.get(LifecycleEvent.SessionStart)?.();

			const capability = h.provided.get(PAREL_SANDBOX_CAPABILITY) as SandboxCapability;
			const result = await capability.process?.exec(["cat", "/tmp/x"]);
			expect(result).toEqual({ stdout: "partial", stderr: "boom", exitCode: 2 });
		});

		it("non-exit errors (e.g. disconnect) still throw", async () => {
			const sandbox = makeSandbox();
			sandbox.commands.run.mockRejectedValue(new Error("sandbox disconnected"));
			sandboxMock.create.mockResolvedValue(sandbox);
			const h = makeHarness();
			await sandboxE2bPlugin.setup(h.ctx);
			await h.hooks.get(LifecycleEvent.SessionStart)?.();

			await expect(h.tools.get("bash")?.({ command: "true" }, toolCtx)).rejects.toThrow(
				"sandbox disconnected",
			);
		});
	});

	describe("persistence", () => {
		it("persistence: true requests pause-on-timeout with a filesystem-only snapshot", async () => {
			const sandbox = makeSandbox();
			sandboxMock.create.mockResolvedValue(sandbox);
			const h = makeHarness({ apiKey: "test-key", persistence: true });
			await sandboxE2bPlugin.setup(h.ctx);
			await h.hooks.get(LifecycleEvent.SessionStart)?.();

			expect(sandboxMock.create).toHaveBeenCalledWith("base", {
				timeoutMs: 300_000,
				apiKey: "test-key",
				envs: {},
				metadata: {},
				lifecycle: { onTimeout: { action: "pause", keepMemory: false } },
			});
		});

		it("keepMemory: true also snapshots memory", async () => {
			const sandbox = makeSandbox();
			sandboxMock.create.mockResolvedValue(sandbox);
			const h = makeHarness({ apiKey: "test-key", persistence: true, keepMemory: true });
			await sandboxE2bPlugin.setup(h.ctx);
			await h.hooks.get(LifecycleEvent.SessionStart)?.();

			expect(sandboxMock.create).toHaveBeenCalledWith(
				"base",
				expect.objectContaining({
					lifecycle: { onTimeout: { action: "pause", keepMemory: true } },
				}),
			);
		});

		it("default config still creates without a lifecycle option (kill-on-timeout)", async () => {
			const sandbox = makeSandbox();
			sandboxMock.create.mockResolvedValue(sandbox);
			const h = makeHarness();
			await sandboxE2bPlugin.setup(h.ctx);
			await h.hooks.get(LifecycleEvent.SessionStart)?.();

			const opts = sandboxMock.create.mock.calls[0][1] as Record<string, unknown>;
			expect("lifecycle" in opts).toBe(false);
		});

		it("session resume reconnects the stored sandbox id (paused sandboxes auto-resume)", async () => {
			const sandbox = makeSandbox();
			sandboxMock.connect.mockResolvedValue(sandbox);
			const h = makeHarness({ apiKey: "test-key", persistence: true });
			await sandboxE2bPlugin.setup(h.ctx);
			h.store.set("e2b_sandbox_id", "sbx_paused");

			await h.hooks.get(LifecycleEvent.SessionResume)?.();

			expect(sandboxMock.connect).toHaveBeenCalledWith("sbx_paused", CONNECT_OPTS);
			expect(sandboxMock.create).not.toHaveBeenCalled();
		});

		it("resume retries a transient reconnect failure before succeeding", async () => {
			vi.useFakeTimers();
			const sandbox = makeSandbox();
			sandboxMock.connect
				.mockRejectedValueOnce(new Error("network blip"))
				.mockResolvedValueOnce(sandbox);
			const h = makeHarness({ apiKey: "test-key", persistence: true });
			await sandboxE2bPlugin.setup(h.ctx);
			h.store.set("e2b_sandbox_id", "sbx_flaky");

			const resumed = h.hooks.get(LifecycleEvent.SessionResume)?.();
			await vi.runAllTimersAsync();
			await resumed;

			expect(sandboxMock.connect).toHaveBeenCalledTimes(2);
			// The filesystem was NOT reset: no fresh sandbox, no kill.
			expect(sandboxMock.create).not.toHaveBeenCalled();
			expect(sandboxMock.kill).not.toHaveBeenCalled();
		});
	});

	// The README's reconnect rule table, row by row — with and without
	// persistence, since a sandbox E2B no longer has cannot be recovered either way.
	describe("reconnect rules", () => {
		const NOTE = /^\[sandbox\] The previous sandbox \(sbx_gone\) no longer exists/;

		function okSandbox(id: string) {
			const s = makeSandbox();
			s.sandboxId = id;
			s.commands.run.mockResolvedValue({ exitCode: 0, stdout: "hi\n", stderr: "" });
			return s;
		}

		it("connected: uses it and sets its idle timer to the configured timeout", async () => {
			sandboxMock.connect.mockResolvedValue(okSandbox("sbx_live"));
			const h = makeHarness({ apiKey: "test-key", timeout: 3_600_000 });
			await sandboxE2bPlugin.setup(h.ctx);
			h.store.set("e2b_sandbox_id", "sbx_live");

			await h.hooks.get(LifecycleEvent.SessionResume)?.();

			expect(sandboxMock.connect).toHaveBeenCalledWith("sbx_live", {
				apiKey: "test-key",
				timeoutMs: 3_600_000,
			});
			expect(sandboxMock.create).not.toHaveBeenCalled();
			const capability = h.provided.get(PAREL_SANDBOX_CAPABILITY) as SandboxCapability;
			expect(capability.id).toBe("sbx_live");
		});

		it.each([
			false,
			true,
		])("gone (persistence: %s): replaces it, swaps the stored id, and tells the model once", async (persistence) => {
			sandboxMock.connect.mockRejectedValue(
				new SandboxNotFoundError("Paused sandbox sbx_gone not found"),
			);
			sandboxMock.create.mockResolvedValue(okSandbox("sbx_new"));
			const h = makeHarness({ apiKey: "test-key", persistence });
			await sandboxE2bPlugin.setup(h.ctx);
			h.store.set("e2b_sandbox_id", "sbx_gone");
			h.store.set("e2b_process:p1", { id: "p1", pid: 9, status: "running" });

			await h.hooks.get(LifecycleEvent.SessionResume)?.();

			// E2B's own "does not exist" is final: no retries, no kill.
			expect(sandboxMock.connect).toHaveBeenCalledTimes(1);
			expect(sandboxMock.create).toHaveBeenCalledTimes(1);
			expect(sandboxMock.kill).not.toHaveBeenCalled();
			expect(h.store.get("e2b_sandbox_id")).toBe("sbx_new");
			// The dead machine's process records are ghosts.
			expect(h.store.has("e2b_process:p1")).toBe(false);

			const first = (await h.tools.get("bash")?.({ command: "echo hi" }, toolCtx)) as {
				content: string;
				isError: boolean;
			};
			expect(first.isError).toBe(false);
			expect(first.content).toMatch(NOTE);
			expect(first.content).toContain("(sbx_new)");
			expect(first.content).toContain("from earlier turns are gone.\n\nhi\n");
			// Once only.
			expect(await h.tools.get("bash")?.({ command: "echo hi" }, toolCtx)).toEqual({
				content: "hi\n",
				isError: false,
			});
		});

		it("gone, recognized by the error's name when it is not the SDK class this plugin imports", async () => {
			const gone = new Error("Paused sandbox sbx_gone not found");
			gone.name = "SandboxNotFoundError";
			sandboxMock.connect.mockRejectedValue(gone);
			sandboxMock.create.mockResolvedValue(okSandbox("sbx_new"));
			const h = makeHarness();
			await sandboxE2bPlugin.setup(h.ctx);
			h.store.set("e2b_sandbox_id", "sbx_gone");

			await h.hooks.get(LifecycleEvent.SessionResume)?.();

			expect(sandboxMock.create).toHaveBeenCalledTimes(1);
			expect(h.store.get("e2b_sandbox_id")).toBe("sbx_new");
		});

		it.each([
			["network timeout", new Error("network timeout")],
			["a 5xx", new Error("500: internal error")],
			["a generic error that merely says not found", new Error("sandbox not found")],
		])("%s: retries, keeps the stored id, never creates or kills — and the step goes on", async (_label, error) => {
			vi.useFakeTimers();
			sandboxMock.connect.mockRejectedValue(error);
			const h = makeHarness();
			await sandboxE2bPlugin.setup(h.ctx);
			h.store.set("e2b_sandbox_id", "sbx_preserved");

			// SessionResume only logs: a step that never touches the sandbox must
			// not fail because E2B is having a bad minute.
			const resumed = h.hooks.get(LifecycleEvent.SessionResume)?.();
			await vi.runAllTimersAsync();
			await expect(resumed).resolves.toBeUndefined();
			expect(sandboxMock.connect).toHaveBeenCalledTimes(3);

			// The first call that needs the sandbox reports the error.
			const call = h.tools.get("bash")?.({ command: "ls" }, toolCtx);
			const rejection = expect(call).rejects.toThrow(
				"Failed to reconnect to E2B sandbox sbx_preserved after 3 attempts; it was not replaced or deleted, and its stored handle and filesystem were preserved",
			);
			await vi.runAllTimersAsync();
			await rejection;

			expect(sandboxMock.create).not.toHaveBeenCalled();
			expect(sandboxMock.kill).not.toHaveBeenCalled();
			expect(h.store.get("e2b_sandbox_id")).toBe("sbx_preserved");
		});

		it("a failed resume without an API key does not fail the step; the tool call names the reason", async () => {
			const h = makeHarness({});
			await sandboxE2bPlugin.setup(h.ctx);
			await expect(h.hooks.get(LifecycleEvent.SessionResume)?.()).resolves.toBeUndefined();
			await expect(h.tools.get("bash")?.({ command: "ls" }, toolCtx)).rejects.toThrow(
				"E2B API key not provided",
			);
		});
	});

	// The lifecycle hooks are the warm path; these cover the fallback when they
	// were skipped or misfired (e.g. a dispatch short-circuit) and the sandbox
	// field is still null when the first tool of the turn runs.
	describe("self-healing on the tool call path", () => {
		it("hooks never ran: the first tool call reconnects the stored sandbox", async () => {
			const sandbox = makeSandbox();
			sandbox.commands.run.mockResolvedValue({ exitCode: 0, stdout: "healed\n", stderr: "" });
			sandboxMock.connect.mockResolvedValue(sandbox);
			const h = makeHarness({ apiKey: "test-key", persistence: true });
			await sandboxE2bPlugin.setup(h.ctx);
			h.store.set("e2b_sandbox_id", "sbx_paused");

			expect(await h.tools.get("bash")?.({ command: "echo hi" }, toolCtx)).toEqual({
				content: "healed\n",
				isError: false,
			});
			expect(sandboxMock.connect).toHaveBeenCalledWith("sbx_paused", CONNECT_OPTS);
			expect(sandboxMock.create).not.toHaveBeenCalled();
		});

		it("hooks never ran and E2B no longer has the stored sandbox: the tool call replaces it and says so", async () => {
			sandboxMock.connect.mockRejectedValue(new SandboxNotFoundError("Sandbox sbx_dead not found"));
			const fresh = makeSandbox();
			fresh.sandboxId = "sbx_new";
			sandboxMock.create.mockResolvedValue(fresh);
			const h = makeHarness({ apiKey: "test-key", persistence: true });
			await sandboxE2bPlugin.setup(h.ctx);
			h.store.set("e2b_sandbox_id", "sbx_dead");

			const out = await h.tools.get("file_write")?.({ path: "/tmp/x", content: "data" }, toolCtx);
			expect(out).toMatch(/^\[sandbox\] The previous sandbox \(sbx_dead\) no longer exists/);
			expect(out).toMatch(/\n\nFile written successfully$/);
			expect(fresh.files.write).toHaveBeenCalledWith("/tmp/x", "data");
			expect(sandboxMock.kill).not.toHaveBeenCalled();
			expect(h.store.get("e2b_sandbox_id")).toBe("sbx_new");
		});

		it("the replacement note also rides on an error the tool throws", async () => {
			sandboxMock.connect.mockRejectedValue(new SandboxNotFoundError("Sandbox sbx_dead not found"));
			const fresh = makeSandbox();
			fresh.files.read.mockRejectedValue(new Error("file not found: /work/notes.md"));
			sandboxMock.create.mockResolvedValue(fresh);
			const h = makeHarness();
			await sandboxE2bPlugin.setup(h.ctx);
			h.store.set("e2b_sandbox_id", "sbx_dead");

			await expect(h.tools.get("file_read")?.({ path: "/work/notes.md" }, toolCtx)).rejects.toThrow(
				/^\[sandbox\] The previous sandbox \(sbx_dead\)[\s\S]*file not found/,
			);
		});

		it("hooks never ran and nothing is stored: a capability call creates the sandbox", async () => {
			const sandbox = makeSandbox();
			sandbox.commands.run.mockResolvedValue({ exitCode: 0, stdout: "made\n", stderr: "" });
			sandboxMock.create.mockResolvedValue(sandbox);
			const h = makeHarness();
			await sandboxE2bPlugin.setup(h.ctx);

			const capability = h.provided.get(PAREL_SANDBOX_CAPABILITY) as SandboxCapability;
			const result = await capability.process?.shell?.("echo hi");
			expect(result).toMatchObject({ stdout: "made\n", exitCode: 0 });
			expect(sandboxMock.create).toHaveBeenCalledTimes(1);
			expect(sandboxMock.connect).not.toHaveBeenCalled();
		});

		it("concurrent tool calls share one in-flight recovery (single-flight)", async () => {
			const sandbox = makeSandbox();
			sandbox.commands.run.mockResolvedValue({ exitCode: 0, stdout: "ok\n", stderr: "" });
			let release: (value: unknown) => void = () => {};
			sandboxMock.create.mockImplementation(
				() =>
					new Promise((resolve) => {
						release = resolve;
					}),
			);
			const h = makeHarness();
			await sandboxE2bPlugin.setup(h.ctx);

			const first = h.tools.get("bash")?.({ command: "echo one" }, toolCtx);
			const second = h.tools.get("file_read")?.({ path: "/tmp/x" }, toolCtx);
			// Let both calls reach the recovery path while creation is still pending.
			await new Promise((resolve) => setTimeout(resolve, 0));
			release(sandbox);

			expect(await first).toEqual({ content: "ok\n", isError: false });
			expect(await second).toBe("file contents");
			expect(sandboxMock.create).toHaveBeenCalledTimes(1);
		});

		it("a failed recovery is not cached: the next tool call retries and the error names the cause", async () => {
			const sandbox = makeSandbox();
			sandbox.commands.run.mockResolvedValue({ exitCode: 0, stdout: "ok\n", stderr: "" });
			sandboxMock.create.mockRejectedValueOnce(new Error("E2B 503")).mockResolvedValueOnce(sandbox);
			const h = makeHarness();
			await sandboxE2bPlugin.setup(h.ctx);

			await expect(h.tools.get("bash")?.({ command: "echo hi" }, toolCtx)).rejects.toThrow(
				"Failed to create E2B sandbox: E2B 503",
			);
			expect(await h.tools.get("bash")?.({ command: "echo hi" }, toolCtx)).toEqual({
				content: "ok\n",
				isError: false,
			});
			expect(sandboxMock.create).toHaveBeenCalledTimes(2);
		});

		it("a transiently failed resume clears the stale handle and preserves the stored id", async () => {
			vi.useFakeTimers();
			const preSuspend = makeSandbox();
			sandboxMock.create.mockResolvedValueOnce(preSuspend);
			const h = makeHarness({ apiKey: "test-key", persistence: true });
			await sandboxE2bPlugin.setup(h.ctx);
			await h.hooks.get(LifecycleEvent.SessionStart)?.();

			// Resume fails transiently: no replacement is attempted, and the step
			// is not failed for it.
			sandboxMock.connect.mockRejectedValue(new Error("region outage"));
			const resumed = h.hooks.get(LifecycleEvent.SessionResume)?.();
			await vi.runAllTimersAsync();
			await expect(resumed).resolves.toBeUndefined();
			expect(sandboxMock.create).toHaveBeenCalledTimes(1);
			expect(sandboxMock.kill).not.toHaveBeenCalled();
			expect(h.store.get("e2b_sandbox_id")).toBe("sbx_1");

			// E2B recovers: the next tool call must not keep returning the stale
			// pre-suspend handle — it re-runs the stored-id recovery instead.
			const recovered = makeSandbox();
			recovered.commands.run.mockResolvedValue({ exitCode: 0, stdout: "back\n", stderr: "" });
			sandboxMock.connect.mockReset();
			sandboxMock.connect.mockResolvedValue(recovered);
			expect(await h.tools.get("bash")?.({ command: "ls" }, toolCtx)).toEqual({
				content: "back\n",
				isError: false,
			});
			expect(sandboxMock.connect).toHaveBeenCalledWith("sbx_1", CONNECT_OPTS);
		});

		it("session end during an in-flight recovery settles it before teardown resolves", async () => {
			const sandbox = makeSandbox();
			let release: (value: unknown) => void = () => {};
			sandboxMock.create.mockImplementation(
				() =>
					new Promise((resolve) => {
						release = resolve;
					}),
			);
			sandboxMock.kill.mockResolvedValue(true);
			const h = makeHarness();
			await sandboxE2bPlugin.setup(h.ctx);

			const call = h.tools.get("bash")?.({ command: "echo hi" }, toolCtx);
			// Let the recovery reach the pending creation, then tear the session down.
			await new Promise((resolve) => setTimeout(resolve, 0));
			const ending = h.hooks.get(LifecycleEvent.SessionEnd)?.();
			// Teardown must wait for the pending recovery instead of racing it.
			await new Promise((resolve) => setTimeout(resolve, 0));
			release(sandbox);
			await ending;

			// By the time teardown resolved, the late sandbox was already reaped,
			// nothing was published, and no stored id survived.
			expect(sandboxMock.kill).toHaveBeenCalledWith("sbx_1", { apiKey: "test-key" });
			expect(h.store.has("e2b_sandbox_id")).toBe(false);
			await expect(call).rejects.toThrow("torn down during recovery");
			const capability = h.provided.get(PAREL_SANDBOX_CAPABILITY) as SandboxCapability;
			expect(await capability.lifecycle?.isRunning()).toBe(false);
		});
	});

	describe("instance mode (ctx.instanceStore present)", () => {
		it("adopts the instance's existing sandbox on session:start instead of creating", async () => {
			const istore = makeInstanceStore();
			await istore.set("e2b_sandbox_id", "sbx_shared");
			const shared = makeSandbox();
			shared.sandboxId = "sbx_shared";
			sandboxMock.connect.mockResolvedValue(shared);

			const h = makeHarness({ apiKey: "test-key" }, istore);
			await sandboxE2bPlugin.setup(h.ctx);
			await h.hooks.get(LifecycleEvent.SessionStart)?.();

			expect(sandboxMock.connect).toHaveBeenCalledWith("sbx_shared", CONNECT_OPTS);
			expect(sandboxMock.create).not.toHaveBeenCalled();
		});

		it("cold-start race: exactly one sibling wins, the loser reaps its orphan and adopts", async () => {
			const istore = makeInstanceStore();
			const sbA = makeSandbox();
			sbA.sandboxId = "sbx_a";
			const sbB = makeSandbox();
			sbB.sandboxId = "sbx_b";
			sandboxMock.create.mockResolvedValueOnce(sbA).mockResolvedValueOnce(sbB);
			// The loser re-reads and connects to the winner's sandbox.
			sandboxMock.connect.mockImplementation(async (id: string) => (id === "sbx_a" ? sbA : sbB));

			const hA = makeHarness({ apiKey: "test-key" }, istore);
			const hB = makeHarness({ apiKey: "test-key" }, istore);
			await sandboxE2bPlugin.setup(hA.ctx);
			await sandboxE2bPlugin.setup(hB.ctx);
			await Promise.all([
				hA.hooks.get(LifecycleEvent.SessionStart)?.(),
				hB.hooks.get(LifecycleEvent.SessionStart)?.(),
			]);

			// One authoritative handle; the losing creation was killed.
			const winner = (await istore.get<string>("e2b_sandbox_id"))?.value;
			expect(["sbx_a", "sbx_b"]).toContain(winner);
			const loser = winner === "sbx_a" ? "sbx_b" : "sbx_a";
			expect(sandboxMock.kill).toHaveBeenCalledWith(loser, { apiKey: "test-key" });
			expect(sandboxMock.kill).not.toHaveBeenCalledWith(winner, { apiKey: "test-key" });
		});

		it("session:end releases the local handle but never kills the shared sandbox", async () => {
			const istore = makeInstanceStore();
			await istore.set("e2b_sandbox_id", "sbx_shared");
			const shared = makeSandbox();
			shared.sandboxId = "sbx_shared";
			sandboxMock.connect.mockResolvedValue(shared);

			const h = makeHarness({ apiKey: "test-key" }, istore);
			await sandboxE2bPlugin.setup(h.ctx);
			await h.hooks.get(LifecycleEvent.SessionStart)?.();
			await h.hooks.get(LifecycleEvent.SessionEnd)?.();

			expect(sandboxMock.kill).not.toHaveBeenCalled();
			expect((await istore.get<string>("e2b_sandbox_id"))?.value).toBe("sbx_shared");
			const capability = h.provided.get(PAREL_SANDBOX_CAPABILITY) as SandboxCapability;
			expect(await capability.lifecycle?.isRunning()).toBe(false);
		});

		it("migrates a live legacy per-session sandbox into the instance store", async () => {
			const istore = makeInstanceStore();
			const legacy = makeSandbox();
			legacy.sandboxId = "sbx_legacy";
			sandboxMock.connect.mockResolvedValue(legacy);

			const h = makeHarness({ apiKey: "test-key" }, istore);
			h.store.set("e2b_sandbox_id", "sbx_legacy");
			await sandboxE2bPlugin.setup(h.ctx);
			await h.hooks.get(LifecycleEvent.SessionStart)?.();

			expect((await istore.get<string>("e2b_sandbox_id"))?.value).toBe("sbx_legacy");
			expect(h.store.has("e2b_sandbox_id")).toBe(false);
			expect(sandboxMock.create).not.toHaveBeenCalled();
			expect(sandboxMock.kill).not.toHaveBeenCalled();
		});

		it("migrates legacy process/port records along with a promoted sandbox", async () => {
			const istore = makeInstanceStore();
			const legacy = makeSandbox();
			legacy.sandboxId = "sbx_legacy";
			sandboxMock.connect.mockResolvedValue(legacy);

			const h = makeHarness({ apiKey: "test-key" }, istore);
			h.store.set("e2b_sandbox_id", "sbx_legacy");
			h.store.set("e2b_process:p1", { id: "p1", pid: 9, status: "running" });
			h.store.set("e2b_port:3000", { id: "3000", port: 3000 });
			await sandboxE2bPlugin.setup(h.ctx);
			await h.hooks.get(LifecycleEvent.SessionStart)?.();

			// The sandbox's running processes/ports must stay visible after the
			// upgrade — their records follow the sandbox into the instance store.
			expect(await istore.list("e2b_process:")).toEqual(["e2b_process:p1"]);
			expect(await istore.list("e2b_port:")).toEqual(["e2b_port:3000"]);
			expect(h.store.size).toBe(0);
		});

		it("drops ghost process/port records when the legacy sandbox is reaped", async () => {
			const istore = makeInstanceStore();
			await istore.set("e2b_sandbox_id", "sbx_shared");
			const shared = makeSandbox();
			shared.sandboxId = "sbx_shared";
			const legacy = makeSandbox();
			legacy.sandboxId = "sbx_legacy";
			sandboxMock.connect.mockImplementation(async (id: string) =>
				id === "sbx_shared" ? shared : legacy,
			);

			const h = makeHarness({ apiKey: "test-key" }, istore);
			h.store.set("e2b_sandbox_id", "sbx_legacy");
			h.store.set("e2b_process:p1", { id: "p1", pid: 9, status: "running" });
			await sandboxE2bPlugin.setup(h.ctx);
			await h.hooks.get(LifecycleEvent.SessionStart)?.();

			// The legacy sandbox was killed — its process records are ghosts and
			// must not pollute the shared instance's tables.
			expect(await istore.list("e2b_process:")).toEqual([]);
			expect(h.store.size).toBe(0);
		});

		it("reaps its legacy sandbox when a sibling's is already authoritative", async () => {
			const istore = makeInstanceStore();
			await istore.set("e2b_sandbox_id", "sbx_shared");
			const shared = makeSandbox();
			shared.sandboxId = "sbx_shared";
			const legacy = makeSandbox();
			legacy.sandboxId = "sbx_legacy";
			sandboxMock.connect.mockImplementation(async (id: string) =>
				id === "sbx_shared" ? shared : legacy,
			);

			const h = makeHarness({ apiKey: "test-key" }, istore);
			h.store.set("e2b_sandbox_id", "sbx_legacy");
			await sandboxE2bPlugin.setup(h.ctx);
			await h.hooks.get(LifecycleEvent.SessionStart)?.();

			// The shared sandbox wins; the legacy one is an orphan and must be
			// killed (a paused snapshot would otherwise be billed forever).
			expect(sandboxMock.kill).toHaveBeenCalledWith("sbx_legacy", { apiKey: "test-key" });
			expect((await istore.get<string>("e2b_sandbox_id"))?.value).toBe("sbx_shared");
			expect(h.store.has("e2b_sandbox_id")).toBe(false);
		});

		it("replaces a shared sandbox E2B no longer has and tags the new one with the instance", async () => {
			const istore = makeInstanceStore();
			await istore.set("e2b_sandbox_id", "sbx_dead");
			await istore.set("e2b_process:p1", { id: "p1", pid: 9, status: "running" });
			sandboxMock.connect.mockRejectedValue(new SandboxNotFoundError("Sandbox sbx_dead not found"));
			const fresh = makeSandbox();
			fresh.sandboxId = "sbx_new";
			fresh.commands.run.mockResolvedValue({ exitCode: 0, stdout: "hi\n", stderr: "" });
			sandboxMock.create.mockResolvedValue(fresh);

			const h = makeHarness({ apiKey: "test-key" }, istore);
			await sandboxE2bPlugin.setup(h.ctx);
			await h.hooks.get(LifecycleEvent.SessionStart)?.({
				session: { id: "ssn_1", agentId: "agt_1", orgId: "org_1" },
			});

			expect(sandboxMock.connect).toHaveBeenCalledTimes(1);
			expect(sandboxMock.kill).not.toHaveBeenCalled();
			expect((await istore.get<string>("e2b_sandbox_id"))?.value).toBe("sbx_new");
			expect(await istore.list("e2b_process:")).toEqual([]);
			expect(sandboxMock.create).toHaveBeenCalledWith(
				"base",
				expect.objectContaining({
					metadata: {
						parelOrgId: "org_1",
						parelAgentId: "agt_1",
						parelInstanceKey: "main",
						parelSessionId: "ssn_1",
					},
				}),
			);
			const out = (await h.tools.get("bash")?.({ command: "echo hi" }, toolCtx)) as {
				content: string;
			};
			expect(out.content).toMatch(
				/^\[sandbox\] The previous sandbox \(sbx_dead\) no longer exists/,
			);
		});

		it("a sibling's replacement wins the race: the loser reaps only its own fresh sandbox and adopts", async () => {
			const istore = makeInstanceStore();
			await istore.set("e2b_sandbox_id", "sbx_dead");
			const sibling = makeSandbox();
			sibling.sandboxId = "sbx_sibling";
			const mine = makeSandbox();
			mine.sandboxId = "sbx_mine";
			sandboxMock.connect.mockImplementation(async (id: string) => {
				if (id === "sbx_dead") throw new SandboxNotFoundError("Sandbox sbx_dead not found");
				return sibling;
			});
			// While we create our replacement, a sibling publishes its own.
			sandboxMock.create.mockImplementation(async () => {
				await istore.set("e2b_sandbox_id", "sbx_sibling");
				return mine;
			});
			sandboxMock.kill.mockResolvedValue(true);

			const h = makeHarness({ apiKey: "test-key" }, istore);
			await sandboxE2bPlugin.setup(h.ctx);
			await h.hooks.get(LifecycleEvent.SessionStart)?.();

			expect(sandboxMock.kill).toHaveBeenCalledTimes(1);
			expect(sandboxMock.kill).toHaveBeenCalledWith("sbx_mine", { apiKey: "test-key" });
			expect((await istore.get<string>("e2b_sandbox_id"))?.value).toBe("sbx_sibling");
			const capability = h.provided.get(PAREL_SANDBOX_CAPABILITY) as SandboxCapability;
			expect(capability.id).toBe("sbx_sibling");
		});

		it("a transient reconnect failure on resume does not fail the step and keeps the shared id", async () => {
			vi.useFakeTimers();
			const istore = makeInstanceStore();
			await istore.set("e2b_sandbox_id", "sbx_preserved");
			sandboxMock.connect.mockRejectedValue(new Error("E2B 503"));

			const h = makeHarness({ apiKey: "test-key" }, istore);
			await sandboxE2bPlugin.setup(h.ctx);
			const resumed = h.hooks.get(LifecycleEvent.SessionResume)?.();
			await vi.runAllTimersAsync();
			await expect(resumed).resolves.toBeUndefined();

			expect(sandboxMock.create).not.toHaveBeenCalled();
			expect(sandboxMock.kill).not.toHaveBeenCalled();
			expect((await istore.get<string>("e2b_sandbox_id"))?.value).toBe("sbx_preserved");
		});

		it("keeps the shared sandbox authoritative when reconnect fails transiently", async () => {
			vi.useFakeTimers();
			const istore = makeInstanceStore();
			await istore.set("e2b_sandbox_id", "sbx_preserved");
			sandboxMock.connect.mockRejectedValue(new Error("E2B 503"));

			const h = makeHarness({ apiKey: "test-key" }, istore);
			await sandboxE2bPlugin.setup(h.ctx);
			const started = h.hooks.get(LifecycleEvent.SessionStart)?.();
			const rejection = expect(started).rejects.toThrow(
				"stored handle and filesystem were preserved",
			);
			await vi.runAllTimersAsync();
			await rejection;

			expect(sandboxMock.connect).toHaveBeenCalledTimes(3);
			expect(sandboxMock.create).not.toHaveBeenCalled();
			expect(sandboxMock.kill).not.toHaveBeenCalled();
			expect((await istore.get<string>("e2b_sandbox_id"))?.value).toBe("sbx_preserved");
		});

		it("explicit lifecycle.stop kills the instance sandbox and clears the handle", async () => {
			const istore = makeInstanceStore();
			await istore.set("e2b_sandbox_id", "sbx_shared");
			const shared = makeSandbox();
			shared.sandboxId = "sbx_shared";
			sandboxMock.connect.mockResolvedValue(shared);
			sandboxMock.kill.mockResolvedValue(true);

			const h = makeHarness({ apiKey: "test-key" }, istore);
			await sandboxE2bPlugin.setup(h.ctx);
			await h.hooks.get(LifecycleEvent.SessionStart)?.();
			const capability = h.provided.get(PAREL_SANDBOX_CAPABILITY) as SandboxCapability;
			await capability.lifecycle?.stop();

			expect(sandboxMock.kill).toHaveBeenCalledWith("sbx_shared", { apiKey: "test-key" });
			expect(await istore.get("e2b_sandbox_id")).toBeNull();
		});

		it("drops a cached handle when a sibling replaced the shared sandbox", async () => {
			const istore = makeInstanceStore();
			await istore.set("e2b_sandbox_id", "sbx_old");
			const oldSb = makeSandbox();
			oldSb.sandboxId = "sbx_old";
			const newSb = makeSandbox();
			newSb.sandboxId = "sbx_new";
			newSb.files.read.mockResolvedValue("from new sandbox");
			sandboxMock.connect.mockImplementation(async (id: string) =>
				id === "sbx_old" ? oldSb : newSb,
			);

			const h = makeHarness({ apiKey: "test-key" }, istore);
			await sandboxE2bPlugin.setup(h.ctx);
			await h.hooks.get(LifecycleEvent.SessionStart)?.(); // caches sbx_old

			// A sibling replaces the shared sandbox behind our back.
			await istore.set("e2b_sandbox_id", "sbx_new");

			// The next tool call must notice the stale handle and re-acquire.
			expect(await h.tools.get("file_read")?.({ path: "/x" }, toolCtx)).toBe("from new sandbox");
			expect(sandboxMock.connect).toHaveBeenCalledWith("sbx_new", CONNECT_OPTS);
		});

		it("concurrent tool calls survive a sibling's replacement without TypeError", async () => {
			const istore = makeInstanceStore();
			await istore.set("e2b_sandbox_id", "sbx_old");
			const oldSb = makeSandbox();
			oldSb.sandboxId = "sbx_old";
			const newSb = makeSandbox();
			newSb.sandboxId = "sbx_new";
			newSb.files.read.mockResolvedValue("from new sandbox");
			sandboxMock.connect.mockImplementation(async (id: string) =>
				id === "sbx_old" ? oldSb : newSb,
			);

			const h = makeHarness({ apiKey: "test-key" }, istore);
			await sandboxE2bPlugin.setup(h.ctx);
			await h.hooks.get(LifecycleEvent.SessionStart)?.(); // caches sbx_old
			await istore.set("e2b_sandbox_id", "sbx_new"); // sibling swaps

			// Both calls enter the staleness check together; the first nulls the
			// shared slot — the second must not crash on it (captured local).
			const [a, b] = await Promise.all([
				h.tools.get("file_read")?.({ path: "/a" }, toolCtx),
				h.tools.get("file_read")?.({ path: "/b" }, toolCtx),
			]);
			expect(a).toBe("from new sandbox");
			expect(b).toBe("from new sandbox");
		});

		it("does not adopt a sandbox superseded during the reconnect window", async () => {
			const istore = makeInstanceStore();
			await istore.set("e2b_sandbox_id", "sbx_old");
			const oldSb = makeSandbox();
			oldSb.sandboxId = "sbx_old";
			const newSb = makeSandbox();
			newSb.sandboxId = "sbx_new";
			// While we reconnect to sbx_old, a sibling swaps the handle to
			// sbx_new — the old sandbox still answers connect() successfully.
			sandboxMock.connect.mockImplementation(async (id: string) => {
				if (id === "sbx_old") {
					await istore.set("e2b_sandbox_id", "sbx_new");
					return oldSb;
				}
				return newSb;
			});

			const h = makeHarness({ apiKey: "test-key" }, istore);
			await sandboxE2bPlugin.setup(h.ctx);
			await h.hooks.get(LifecycleEvent.SessionStart)?.();

			// The acquire must have retried and landed on the authoritative one.
			const capability = h.provided.get(PAREL_SANDBOX_CAPABILITY) as SandboxCapability;
			expect(capability.id).toBe("sbx_new");
		});

		it("skips the kill when lifecycle.stop loses the retire race", async () => {
			const istore = makeInstanceStore();
			await istore.set("e2b_sandbox_id", "sbx_shared");
			const shared = makeSandbox();
			shared.sandboxId = "sbx_shared";
			sandboxMock.connect.mockResolvedValue(shared);

			// Sabotage casDelete to simulate a sibling swapping mid-stop.
			istore.casDelete = async () => false;

			const h = makeHarness({ apiKey: "test-key" }, istore);
			await sandboxE2bPlugin.setup(h.ctx);
			await h.hooks.get(LifecycleEvent.SessionStart)?.();
			const capability = h.provided.get(PAREL_SANDBOX_CAPABILITY) as SandboxCapability;
			await capability.lifecycle?.stop();

			expect(sandboxMock.kill).not.toHaveBeenCalled();
			expect((await istore.get<string>("e2b_sandbox_id"))?.value).toBe("sbx_shared");
		});

		it("destroys the sandbox on session:end for an ephemeral instance", async () => {
			const istore = makeInstanceStore();
			const sandbox = makeSandbox();
			sandbox.sandboxId = "sbx_eph";
			sandboxMock.create.mockResolvedValue(sandbox);
			sandboxMock.kill.mockResolvedValue(true);

			const h = makeHarness({ apiKey: "test-key" }, istore);
			(h.ctx as { instance?: { key: string | null; ephemeral: boolean } }).instance = {
				key: null,
				ephemeral: true,
			};
			await sandboxE2bPlugin.setup(h.ctx);
			await h.hooks.get(LifecycleEvent.SessionStart)?.();
			await h.hooks.get(LifecycleEvent.SessionEnd)?.();

			// Ephemeral instance dies with the session: nothing could ever stop
			// this sandbox later, so SessionEnd must kill it.
			expect(sandboxMock.kill).toHaveBeenCalledWith("sbx_eph", { apiKey: "test-key" });
		});

		it("clears ghost process/port records when the instance sandbox is destroyed", async () => {
			const istore = makeInstanceStore();
			await istore.set("e2b_sandbox_id", "sbx_shared");
			await istore.set("e2b_process:p1", { id: "p1", pid: 9, status: "running" });
			await istore.set("e2b_port:3000", { id: "3000", port: 3000 });
			const shared = makeSandbox();
			shared.sandboxId = "sbx_shared";
			sandboxMock.connect.mockResolvedValue(shared);
			sandboxMock.kill.mockResolvedValue(true);

			const h = makeHarness({ apiKey: "test-key" }, istore);
			await sandboxE2bPlugin.setup(h.ctx);
			await h.hooks.get(LifecycleEvent.SessionStart)?.();
			const capability = h.provided.get(PAREL_SANDBOX_CAPABILITY) as SandboxCapability;
			await capability.lifecycle?.stop();

			// The killed sandbox's processes/ports are ghosts — a sibling's
			// list/tail against them would target a dead machine.
			expect(await istore.list("e2b_process:")).toEqual([]);
			expect(await istore.list("e2b_port:")).toEqual([]);
		});

		it("stores process records in the instance store so siblings see them", async () => {
			const istore = makeInstanceStore();
			const sandbox = makeSandbox();
			sandbox.sandboxId = "sbx_shared";
			sandboxMock.create.mockResolvedValue(sandbox);
			sandbox.commands.run.mockResolvedValue({ pid: 7, disconnect: async () => {} });

			const h = makeHarness({ apiKey: "test-key" }, istore);
			await sandboxE2bPlugin.setup(h.ctx);
			const processes = h.provided.get("process") as SandboxProcessCapability;
			await processes.start("sleep 1000");

			const keys = await istore.list("e2b_process:");
			expect(keys).toHaveLength(1);
			expect(h.store.size).toBe(0);
		});
	});
});

describe("config.env as the per-command base (resume safety)", () => {
	// E2B cold-start envs are injected only at CREATE; a persistent sandbox
	// resumed from a pause has a fresh process environment. Every command
	// surface must therefore carry config.env explicitly.

	it("bash carries config.env even without an invocation context", async () => {
		const sandbox = makeSandbox();
		sandbox.commands.run.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
		sandboxMock.create.mockResolvedValue(sandbox);
		const h = makeHarness({
			apiKey: "test-key",
			env: { BASE_TOKEN: "static", API_ROOT: "https://x" },
		});
		await sandboxE2bPlugin.setup(h.ctx);
		await h.hooks.get(LifecycleEvent.SessionStart)?.();

		await h.tools.get("bash")?.({ command: "env" }, toolCtx);

		expect(sandbox.commands.run).toHaveBeenCalledWith("env", {
			timeoutMs: 120_000,
			envs: { BASE_TOKEN: "static", API_ROOT: "https://x" },
		});
	});

	it("bash without config.env and without context stays env-less (no behavior change)", async () => {
		const sandbox = makeSandbox();
		sandbox.commands.run.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
		sandboxMock.create.mockResolvedValue(sandbox);
		const h = makeHarness();
		await sandboxE2bPlugin.setup(h.ctx);
		await h.hooks.get(LifecycleEvent.SessionStart)?.();

		await h.tools.get("bash")?.({ command: "env" }, toolCtx);

		expect(sandbox.commands.run).toHaveBeenCalledWith("env", { timeoutMs: 120_000 });
	});

	it("exec-capability shell commands carry the config.env base", async () => {
		const sandbox = makeSandbox();
		sandbox.commands.run.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
		sandboxMock.create.mockResolvedValue(sandbox);
		const h = makeHarness({ apiKey: "test-key", env: { BASE_TOKEN: "static" } });
		await sandboxE2bPlugin.setup(h.ctx);
		await h.hooks.get(LifecycleEvent.SessionStart)?.();

		const exec = h.provided.get("exec") as {
			run(cmd: string): Promise<string>;
		};
		await exec.run("echo hi");

		expect(sandbox.commands.run).toHaveBeenCalledWith("echo hi", {
			timeoutMs: 120_000,
			envs: { BASE_TOKEN: "static" },
		});
	});

	it("background processes merge config.env under caller envs", async () => {
		const sandbox = makeSandbox();
		sandbox.commands.run.mockResolvedValue({
			pid: 42,
			disconnect: vi.fn().mockResolvedValue(undefined),
		});
		sandboxMock.create.mockResolvedValue(sandbox);
		const h = makeHarness({ apiKey: "test-key", env: { BASE_TOKEN: "static", SHARED: "base" } });
		await sandboxE2bPlugin.setup(h.ctx);
		await h.hooks.get(LifecycleEvent.SessionStart)?.();

		const processes = h.provided.get("process") as SandboxProcessCapability;
		await processes.start("sleep 100", { envs: { SHARED: "override" } });

		expect(sandbox.commands.run).toHaveBeenCalledWith(
			expect.stringContaining("sleep 100"),
			expect.objectContaining({
				background: true,
				envs: { BASE_TOKEN: "static", SHARED: "override" },
			}),
		);
	});
});

describe("foreground command timeout (2026-07-21 hang)", () => {
	async function timeoutHarness(config: Record<string, unknown>) {
		const sandbox = makeSandbox();
		sandboxMock.create.mockResolvedValue(sandbox);
		const h = makeHarness({ apiKey: "test-key", ...config });
		await sandboxE2bPlugin.setup(h.ctx);
		await h.hooks.get(LifecycleEvent.SessionStart)?.();
		return { sandbox, h };
	}

	it("bash returns a 124 result instead of hanging when the transport dies silently", async () => {
		vi.useFakeTimers();
		try {
			const { sandbox, h } = await timeoutHarness({ commandTimeout: 1_000 });
			// The incident shape: commands.run never settles (half-open connection —
			// the SDK's own in-band timeout cannot fire either).
			sandbox.commands.run.mockReturnValue(new Promise(() => {}));
			const pending = h.tools.get("bash")?.({ command: "parall messages send hi" }, toolCtx);
			await vi.advanceTimersByTimeAsync(1_000 + 5_000 + 1);
			// A timeout is a failed command, so it carries isError like any other
			// non-zero exit — still a RESULT the agent can adapt to, not a crash.
			await expect(pending).resolves.toEqual({
				content: expect.stringMatching(/^Exit code: 124\ncommand timed out after 1000ms/),
				isError: true,
			});
		} finally {
			vi.useRealTimers();
		}
	});

	it("exec-capability shell returns exit code 124 on a hung command", async () => {
		vi.useFakeTimers();
		try {
			const { sandbox, h } = await timeoutHarness({ commandTimeout: 1_000 });
			sandbox.commands.run.mockReturnValue(new Promise(() => {}));
			const cap = h.provided.get(PAREL_SANDBOX_CAPABILITY) as SandboxCapability;
			const pending = cap.process?.exec(["sleep", "999"]);
			await vi.advanceTimersByTimeAsync(1_000 + 5_000 + 1);
			const result = await pending;
			expect(result?.exitCode).toBe(124);
			expect(result?.stderr).toMatch(/timed out after 1000ms/);
		} finally {
			vi.useRealTimers();
		}
	});

	it("passes the SDK timeoutMs on foreground runs and honors per-call override", async () => {
		const { sandbox, h } = await timeoutHarness({ commandTimeout: 9_000 });
		sandbox.commands.run.mockResolvedValue({ exitCode: 0, stdout: "ok", stderr: "" });
		await h.tools.get("bash")?.({ command: "true" }, toolCtx);
		expect(sandbox.commands.run).toHaveBeenCalledWith("true", { timeoutMs: 9_000 });

		const cap = h.provided.get(PAREL_SANDBOX_CAPABILITY) as SandboxCapability;
		await cap.process?.exec(["true"], { timeoutMs: 3_000 });
		expect(sandbox.commands.run).toHaveBeenLastCalledWith(expect.any(String), {
			timeoutMs: 3_000,
		});
	});

	it("the SDK's own command-deadline TimeoutError also surfaces as a 124 result", async () => {
		const { sandbox, h } = await timeoutHarness({ commandTimeout: 1_000 });
		const sdkTimeout = new Error(
			"deadline: This error is likely due to exceeding 'timeoutMs' \u2014 the total time a long running request can be active.",
		);
		sdkTimeout.name = "TimeoutError";
		sandbox.commands.run.mockRejectedValue(sdkTimeout);
		const out = await h.tools.get("bash")?.({ command: "sleep 999" }, toolCtx);
		expect(out).toEqual({
			content: expect.stringMatching(/^Exit code: 124\n/),
			isError: true,
		});
	});

	it("non-command SDK TimeoutErrors (sandbox killed/TTL) rethrow instead of masking as 124", async () => {
		const { sandbox, h } = await timeoutHarness({ commandTimeout: 1_000 });
		const sandboxDead = new Error(
			"unavailable: The sandbox was killed or reached its end of life while the request was in flight.",
		);
		sandboxDead.name = "TimeoutError";
		sandbox.commands.run.mockRejectedValue(sandboxDead);
		await expect(h.tools.get("bash")?.({ command: "true" }, toolCtx)).rejects.toThrow(
			/killed or reached its end of life/,
		);
	});
});

// Sync→async promotion (config promoteAfterMs > 0): bash launches detached with
// file-redirected output from t=0; the sync window is handle.wait() raced
// against the threshold. Fast commands return as before; a command that
// outlives the window is promoted to a background process the model can follow
// up on via the process tools. See the runtime repo's
// docs/durable-turn-execution.md §5.4.
describe("bash sync→async promotion", () => {
	function makePromotionHarness(promoteAfterMs: number) {
		const sandbox = makeSandbox();
		sandboxMock.create.mockResolvedValue(sandbox);
		const h = makeHarness({ apiKey: "test-key", timeout: 300_000, promoteAfterMs });
		return { sandbox, h };
	}

	it("returns the file-backed result when the command finishes inside the window", async () => {
		const { sandbox, h } = makePromotionHarness(5_000);
		const disconnect = vi.fn().mockResolvedValue(undefined);
		sandbox.commands.run.mockResolvedValue({
			pid: 42,
			wait: () => Promise.resolve({ exitCode: 0, stdout: "", stderr: "" }),
			disconnect,
		});
		sandbox.files.read.mockImplementation((path: string) =>
			Promise.resolve(path.endsWith("stdout.log") ? "hello out" : ""),
		);
		await sandboxE2bPlugin.setup(h.ctx);

		const result = (await h.tools.get("bash")?.({ command: "echo hello" }, toolCtx)) as {
			content: string;
			isError: boolean;
		};

		expect(result).toEqual({ content: "hello out", isError: false });
		// Launched detached with the durable exit marker from t=0, an explicit
		// timeout ceiling (the SDK default of 60s would kill the command), bash
		// (not sh/dash), and a wrapper that exits with the command's own status
		// (a bare `echo $?` as the last command would always exit 0).
		const [command, opts] = sandbox.commands.run.mock.calls[0];
		expect(command).toContain("exit_code");
		expect(command).toContain("bash -lc");
		expect(command).toContain("exit $rc");
		expect(opts).toMatchObject({ background: true, timeoutMs: 300_000 });
		// No promotion: nothing registered for the process tools.
		expect([...h.store.keys()].filter((key) => key.startsWith("e2b_process:"))).toHaveLength(0);
	});

	it("reports a non-zero exit from the exit_code file as an error", async () => {
		const { sandbox, h } = makePromotionHarness(5_000);
		// The wrapper exits with the command's own status now; even with a stale
		// wait() payload (exitCode 0) the exit_code FILE — the design's durable
		// anchor — must win, so `npm test` failing can never render as success.
		sandbox.commands.run.mockResolvedValue({
			pid: 42,
			wait: () => Promise.resolve({ exitCode: 0, stdout: "", stderr: "" }),
			disconnect: vi.fn().mockResolvedValue(undefined),
		});
		sandbox.files.read.mockImplementation((path: string) => {
			if (path.endsWith("stdout.log")) return Promise.resolve("boom-out");
			if (path.endsWith("stderr.log")) return Promise.resolve("boom-err");
			if (path.endsWith("exit_code")) return Promise.resolve("3");
			return Promise.resolve("");
		});
		await sandboxE2bPlugin.setup(h.ctx);

		const result = (await h.tools.get("bash")?.({ command: "false" }, toolCtx)) as {
			content: string;
			isError: boolean;
		};

		expect(result.isError).toBe(true);
		expect(result.content).toContain("Exit code: 3");
		expect(result.content).toContain("boom-out");
		expect(result.content).toContain("boom-err");
	});

	it("promotes a command that outlives the window and registers it for the process tools", async () => {
		const { sandbox, h } = makePromotionHarness(30);
		const disconnect = vi.fn().mockResolvedValue(undefined);
		sandbox.commands.run.mockImplementation((command: string) => {
			if (command.startsWith("tail ")) {
				return Promise.resolve({
					exitCode: 0,
					stdout: command.includes("stderr.log") ? "partial stderr" : "partial output",
					stderr: "",
				});
			}
			return Promise.resolve({
				pid: 77,
				wait: () => new Promise(() => {}), // never resolves inside the window
				disconnect,
			});
		});
		await sandboxE2bPlugin.setup(h.ctx);

		const result = (await h.tools.get("bash")?.({ command: "sleep 400" }, toolCtx)) as {
			content: string;
			isError: boolean;
		};

		expect(result.isError).toBe(false);
		expect(result.content).toContain("promoted to a background process");
		expect(result.content).toContain("Output so far (tail):\npartial output");
		expect(result.content).toContain("Stderr so far (tail):\npartial stderr");
		const processKeys = [...h.store.keys()].filter((key) => key.startsWith("e2b_process:"));
		expect(processKeys).toHaveLength(1);
		const record = h.store.get(processKeys[0]) as { pid: number; command: string; status: string };
		expect(record).toMatchObject({ pid: 77, command: "sleep 400", status: "running" });
		expect(result.content).toContain(processKeys[0].slice("e2b_process:".length));
		expect(disconnect).toHaveBeenCalledOnce();
	});

	it("registers the process record at launch and removes it when the command finishes in-window", async () => {
		const { sandbox, h } = makePromotionHarness(5_000);
		let resolveWait: (value: { exitCode: number; stdout: string; stderr: string }) => void =
			() => {};
		sandbox.commands.run.mockImplementation((command: string) => {
			if (command.startsWith("tail ")) {
				return Promise.resolve({ exitCode: 0, stdout: "", stderr: "" });
			}
			return Promise.resolve({
				pid: 79,
				wait: () =>
					new Promise((resolve) => {
						resolveWait = resolve;
					}),
				disconnect: vi.fn().mockResolvedValue(undefined),
			});
		});
		sandbox.files.read.mockImplementation((path: string) =>
			Promise.resolve(path.endsWith("stdout.log") ? "early out" : ""),
		);
		await sandboxE2bPlugin.setup(h.ctx);

		const pending = h.tools.get("bash")?.({ command: "long job" }, toolCtx) as Promise<{
			content: string;
			isError: boolean;
		}>;
		// The record must exist BEFORE the sync window closes — this is what lets
		// the model find a still-running command after an isolate death mid-window.
		await vi.waitFor(() => {
			expect([...h.store.keys()].filter((key) => key.startsWith("e2b_process:"))).toHaveLength(1);
		});

		resolveWait({ exitCode: 0, stdout: "", stderr: "" });
		const result = await pending;

		expect(result).toEqual({ content: "early out", isError: false });
		// Completed in-window: the follow-up record is removed.
		expect([...h.store.keys()].filter((key) => key.startsWith("e2b_process:"))).toHaveLength(0);
	});

	it("reports an honest failure when the output files cannot be read", async () => {
		const { sandbox, h } = makePromotionHarness(5_000);
		sandbox.commands.run.mockResolvedValue({
			pid: 42,
			wait: () => Promise.resolve({ exitCode: 0, stdout: "", stderr: "" }),
			disconnect: vi.fn().mockResolvedValue(undefined),
		});
		sandbox.files.read.mockRejectedValue(new Error("files service down"));
		await sandboxE2bPlugin.setup(h.ctx);

		const result = (await h.tools.get("bash")?.({ command: "echo hello" }, toolCtx)) as {
			content: string;
			isError: boolean;
		};

		expect(result.isError).toBe(false);
		expect(result.content).toContain("could not be read");
	});

	it("treats a wait() transport failure as promotion, not as a tool error", async () => {
		const { sandbox, h } = makePromotionHarness(5_000);
		sandbox.commands.run.mockImplementation((command: string) => {
			if (command.startsWith("tail ")) {
				return Promise.resolve({ exitCode: 0, stdout: "", stderr: "" });
			}
			return Promise.resolve({
				pid: 78,
				wait: () => Promise.reject(new Error("stream torn down")),
				disconnect: vi.fn().mockResolvedValue(undefined),
			});
		});
		await sandboxE2bPlugin.setup(h.ctx);

		const result = (await h.tools.get("bash")?.({ command: "long job" }, toolCtx)) as {
			content: string;
			isError: boolean;
		};

		expect(result.isError).toBe(false);
		expect(result.content).toContain("promoted to a background process");
	});

	it("keeps the legacy foreground path when promotion is not configured", async () => {
		const sandbox = makeSandbox();
		sandboxMock.create.mockResolvedValue(sandbox);
		sandbox.commands.run.mockResolvedValue({ exitCode: 0, stdout: "fg out", stderr: "" });
		const h = makeHarness({ apiKey: "test-key" });
		await sandboxE2bPlugin.setup(h.ctx);

		const result = (await h.tools.get("bash")?.({ command: "echo hi" }, toolCtx)) as {
			content: string;
			isError: boolean;
		};

		expect(result).toEqual({ content: "fg out", isError: false });
		const [, opts] = sandbox.commands.run.mock.calls[0];
		expect(opts?.background).toBeUndefined();
	});
});

// config.sandboxId: a sandbox managed outside PAREL. The plugin only connects;
// it never creates a replacement, never stores a handle, and never kills it.
describe("config.sandboxId (externally managed sandbox)", () => {
	beforeEach(() => {
		sandboxMock.create.mockReset();
		sandboxMock.connect.mockReset();
		sandboxMock.kill.mockReset();
	});

	function externalSandbox() {
		const s = makeSandbox();
		s.sandboxId = "sbx_ext";
		s.commands.run.mockResolvedValue({ exitCode: 0, stdout: "ext\n", stderr: "" });
		return s;
	}

	it("connects to it, and stop or session end only lets go", async () => {
		sandboxMock.connect.mockResolvedValue(externalSandbox());
		const h = makeHarness({ apiKey: "test-key", sandboxId: "sbx_ext" });
		await sandboxE2bPlugin.setup(h.ctx);
		await h.hooks.get(LifecycleEvent.SessionStart)?.();
		expect(await h.tools.get("bash")?.({ command: "echo" }, toolCtx)).toEqual({
			content: "ext\n",
			isError: false,
		});
		await h.hooks.get(LifecycleEvent.SessionSuspend)?.();
		const capability = h.provided.get(PAREL_SANDBOX_CAPABILITY) as SandboxCapability;
		await capability.lifecycle?.stop();
		expect(await capability.lifecycle?.isRunning()).toBe(false);
		await h.hooks.get(LifecycleEvent.SessionEnd)?.();

		expect(sandboxMock.connect).toHaveBeenCalledWith("sbx_ext", CONNECT_OPTS);
		expect(sandboxMock.create).not.toHaveBeenCalled();
		expect(sandboxMock.kill).not.toHaveBeenCalled();
		expect(h.store.has("e2b_sandbox_id")).toBe(false);
	});

	it("does not exist: a clear error, never a replacement", async () => {
		sandboxMock.connect.mockRejectedValue(new SandboxNotFoundError("Sandbox sbx_ext not found"));
		const h = makeHarness({ apiKey: "test-key", sandboxId: "sbx_ext" });
		await sandboxE2bPlugin.setup(h.ctx);

		await expect(h.hooks.get(LifecycleEvent.SessionStart)?.()).rejects.toThrow(
			"E2B sandbox sbx_ext (config.sandboxId) does not exist. It is managed outside PAREL, so the plugin does not create a replacement",
		);
		await expect(h.tools.get("bash")?.({ command: "ls" }, toolCtx)).rejects.toThrow(
			"does not create a replacement",
		);
		expect(sandboxMock.create).not.toHaveBeenCalled();
		expect(sandboxMock.kill).not.toHaveBeenCalled();
	});

	it("instance mode: ignores and never touches the instance's own sandbox handle", async () => {
		const istore = makeInstanceStore();
		await istore.set("e2b_sandbox_id", "sbx_managed");
		sandboxMock.connect.mockResolvedValue(externalSandbox());
		const h = makeHarness({ apiKey: "test-key", sandboxId: "sbx_ext" }, istore);
		(h.ctx as { instance?: { key: string | null; ephemeral: boolean } }).instance = {
			key: null,
			ephemeral: true,
		};
		await sandboxE2bPlugin.setup(h.ctx);
		await h.hooks.get(LifecycleEvent.SessionStart)?.();
		const capability = h.provided.get(PAREL_SANDBOX_CAPABILITY) as SandboxCapability;
		expect(capability.id).toBe("sbx_ext");
		await capability.lifecycle?.stop();
		// Even an ephemeral instance's session end (which kills a managed
		// sandbox) only lets go of an external one.
		await h.hooks.get(LifecycleEvent.SessionEnd)?.();

		expect(sandboxMock.connect).toHaveBeenCalledTimes(1);
		expect(sandboxMock.connect).toHaveBeenCalledWith("sbx_ext", CONNECT_OPTS);
		expect(sandboxMock.create).not.toHaveBeenCalled();
		expect(sandboxMock.kill).not.toHaveBeenCalled();
		expect((await istore.get<string>("e2b_sandbox_id"))?.value).toBe("sbx_managed");
	});

	it("an unresolved var reference fails clearly before calling E2B", async () => {
		const h = makeHarness({ apiKey: "test-key", sandboxId: "${var:SANDBOX_ID}" });
		await sandboxE2bPlugin.setup(h.ctx);
		await expect(h.tools.get("bash")?.({ command: "ls" }, toolCtx)).rejects.toThrow(
			'unresolved reference "${var:SANDBOX_ID}"',
		);
		expect(sandboxMock.connect).not.toHaveBeenCalled();
		expect(sandboxMock.create).not.toHaveBeenCalled();
	});
});

// config.domain: another service that speaks the E2B API. Every SDK call has to
// carry it — one that doesn't would send the API key to E2B's own service.
describe("config.domain (E2B-compatible services)", () => {
	const DOMAIN = "sandbox.example.com";
	// Keys of other services need not look like `e2b_<hex>`, which the SDK would
	// otherwise reject before sending the request.
	const DOMAIN_CONNECTION = { apiKey: "test-key", domain: DOMAIN, validateApiKey: false };

	beforeEach(() => {
		sandboxMock.create.mockReset();
		sandboxMock.connect.mockReset();
		sandboxMock.kill.mockReset();
	});

	// Create on session start, reconnect on resume, kill on session end: one
	// session that reaches all three static SDK calls.
	async function runSession(config: Record<string, unknown>) {
		sandboxMock.create.mockResolvedValue(makeSandbox());
		sandboxMock.connect.mockResolvedValue(makeSandbox());
		sandboxMock.kill.mockResolvedValue(true);
		const h = makeHarness({ apiKey: "test-key", ...config });
		await sandboxE2bPlugin.setup(h.ctx);
		await h.hooks.get(LifecycleEvent.SessionStart)?.();
		await h.hooks.get(LifecycleEvent.SessionResume)?.();
		await h.hooks.get(LifecycleEvent.SessionEnd)?.();
	}

	// Exact option objects: an unset domain must add no key at all, not even
	// `domain: undefined`.
	it.each([
		["left out", {}],
		["null", { domain: null }],
		["empty", { domain: "" }],
		["only spaces", { domain: "  " }],
	])("%s: create, connect and kill get the same options as before", async (_case, config) => {
		await runSession(config);
		expect(sandboxMock.create.mock.calls).toStrictEqual([
			["base", { apiKey: "test-key", timeoutMs: 300_000, envs: {}, metadata: {} }],
		]);
		expect(sandboxMock.connect.mock.calls).toStrictEqual([["sbx_1", CONNECT_OPTS]]);
		expect(sandboxMock.kill.mock.calls).toStrictEqual([["sbx_1", { apiKey: "test-key" }]]);
	});

	it.each([
		DOMAIN,
		`  ${DOMAIN}\n`,
	])("%j: create, connect and kill all carry it", async (domain) => {
		await runSession({ domain });
		expect(sandboxMock.create.mock.calls).toStrictEqual([
			["base", { ...DOMAIN_CONNECTION, timeoutMs: 300_000, envs: {}, metadata: {} }],
		]);
		expect(sandboxMock.connect.mock.calls).toStrictEqual([
			["sbx_1", { ...DOMAIN_CONNECTION, timeoutMs: 300_000 }],
		]);
		expect(sandboxMock.kill.mock.calls).toStrictEqual([["sbx_1", DOMAIN_CONNECTION]]);
	});

	it("connects to an external sandboxId on that domain", async () => {
		sandboxMock.connect.mockResolvedValue(makeSandbox());
		const h = makeHarness({ apiKey: "test-key", domain: DOMAIN, sandboxId: "sbx_ext" });
		await sandboxE2bPlugin.setup(h.ctx);
		await h.hooks.get(LifecycleEvent.SessionStart)?.();
		expect(sandboxMock.connect.mock.calls).toStrictEqual([
			["sbx_ext", { ...DOMAIN_CONNECTION, timeoutMs: 300_000 }],
		]);
		expect(sandboxMock.create).not.toHaveBeenCalled();
	});

	it.each([
		"my-sandboxes.example.com",
		"cn-east-1.sandbox.example.com",
		"xn--fiqs8s.example",
		"Sandbox.Example.COM",
	])("accepts %s", async (domain) => {
		await expect(sandboxE2bPlugin.setup(makeHarness({ domain }).ctx)).resolves.not.toThrow();
	});

	it.each([
		["a protocol", "https://sandbox.example.com"],
		["a path", "sandbox.example.com/v1"],
		["a trailing slash", "sandbox.example.com/"],
		["a query", "sandbox.example.com?x=1"],
		["a port", "sandbox.example.com:8443"],
		["credentials", "user@sandbox.example.com"],
		["a space inside", "sandbox example.com"],
		["a single label", "localhost"],
		["an IP address", "10.0.0.1"],
		["an empty label", "sandbox..example.com"],
		["a trailing dot", "sandbox.example.com."],
		["a label edged with a hyphen", "-sandbox.example.com"],
		["a wildcard", "*.example.com"],
		["an unresolved reference", "${var:SANDBOX_DOMAIN}"],
		["a number", 42],
		["a boolean", false],
		["a list", ["sandbox.example.com"]],
		["an object", { host: "sandbox.example.com" }],
	])("rejects %s at setup instead of using E2B's own service", async (_case, domain) => {
		const h = makeHarness({ apiKey: "test-key", domain });
		await expect(sandboxE2bPlugin.setup(h.ctx)).rejects.toThrow(
			`Invalid config.domain for @parel/sandbox-e2b: expected a bare domain name such as "sandbox.example.com" (no protocol, path or port), got ${JSON.stringify(domain)}`,
		);
		// Nothing was registered, so nothing can reach the wrong service.
		expect(h.hooks.size + h.tools.size + h.provided.size).toBe(0);
	});
});

// `timeout` is idle time before reclaim. E2B's timer does not restart on use:
// reconnects set it to the configured timeout (see "reconnect rules"), and a
// foreground command that could outlive what is left lengthens it first.
describe("sandbox lifetime", () => {
	beforeEach(() => {
		sandboxMock.create.mockReset();
		sandboxMock.connect.mockReset();
		sandboxMock.kill.mockReset();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	async function started(config: Record<string, unknown> = {}) {
		const sandbox = makeSandbox();
		sandbox.commands.run.mockResolvedValue({ exitCode: 0, stdout: "ok", stderr: "" });
		sandboxMock.create.mockResolvedValue(sandbox);
		const h = makeHarness({ apiKey: "test-key", ...config });
		await sandboxE2bPlugin.setup(h.ctx);
		await h.hooks.get(LifecycleEvent.SessionStart)?.();
		return { sandbox, h };
	}

	it("a command longer than the remaining lifetime lengthens it before running", async () => {
		vi.useFakeTimers();
		const { sandbox, h } = await started({ timeout: 60_000, commandTimeout: 600_000 });
		await h.tools.get("bash")?.({ command: "make" }, toolCtx);

		// Needed: limit + host buffer (5s) + margin (30s); extended one more
		// margin past that, via lengthen-only connect, before the command runs.
		expect(sandbox.connect).toHaveBeenCalledWith({ timeoutMs: 665_000 });
		expect(sandbox.connect.mock.invocationCallOrder[0]).toBeLessThan(
			sandbox.commands.run.mock.invocationCallOrder[0],
		);
		// The spare margin covers a burst of commands without calling E2B again...
		vi.advanceTimersByTime(20_000);
		await h.tools.get("bash")?.({ command: "make" }, toolCtx);
		expect(sandbox.connect).toHaveBeenCalledTimes(1);
		// ...and once it is used up, the next command extends again.
		vi.advanceTimersByTime(20_000);
		await h.tools.get("bash")?.({ command: "make" }, toolCtx);
		expect(sandbox.connect).toHaveBeenCalledTimes(2);
	});

	it("no call while the lifetime covers the command; one once it runs low", async () => {
		vi.useFakeTimers();
		const { sandbox, h } = await started(); // timeout 300s, commandTimeout 120s
		await h.tools.get("bash")?.({ command: "ls" }, toolCtx);
		expect(sandbox.connect).not.toHaveBeenCalled();

		vi.advanceTimersByTime(200_000); // 100s left < 120s + 35s needed
		await h.tools.get("bash")?.({ command: "ls" }, toolCtx);
		expect(sandbox.connect).toHaveBeenCalledWith({ timeoutMs: 185_000 });
	});

	it("covers a per-call time limit on the sandbox capability", async () => {
		const { sandbox, h } = await started();
		const capability = h.provided.get(PAREL_SANDBOX_CAPABILITY) as SandboxCapability;
		await capability.process?.exec(["make"], { timeoutMs: 900_000 });
		expect(sandbox.connect).toHaveBeenCalledWith({ timeoutMs: 965_000 });
	});

	it("is best-effort: the command still runs when lengthening fails", async () => {
		const { sandbox, h } = await started({ commandTimeout: 600_000 });
		sandbox.connect.mockRejectedValue(new Error("E2B 503"));
		expect(await h.tools.get("bash")?.({ command: "make" }, toolCtx)).toEqual({
			content: "ok",
			isError: false,
		});
	});
});
