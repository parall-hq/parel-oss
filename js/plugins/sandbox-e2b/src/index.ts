import {
	CommandExitError,
	type CommandResult,
	Sandbox,
	SandboxNotFoundError,
} from "@e2b/code-interpreter";
import {
	PAREL_SANDBOX_CAPABILITY,
	renderCommandText,
	renderCommandToolOutput,
	type SandboxCapability,
	type SandboxCommand,
	type SandboxExecOptions,
	type SandboxProcessResult,
	type SandboxShellOptions,
} from "@parel/capability-sandbox";
import {
	definePlugin,
	type InvocationContext,
	LifecycleEvent,
	type ParelPlugin,
	type SessionState,
	type ToolHandlerReturn,
} from "@parel/plugin-sdk";
// Single source of truth for this plugin's static manifest (the secrets it needs).
// Shipped at the package root (see package.json `files`) so the host can read it from
// a CDN (jsDelivr) at deploy time — without loading the plugin — to drive credential
// UIs. Imported here so the same declaration also drives runtime validation.
import manifest from "../parel.plugin.json" with { type: "json" };

const STORE_KEY = "e2b_sandbox_id";
const PROCESS_STORE_PREFIX = "e2b_process:";
const PORT_STORE_PREFIX = "e2b_port:";
const RECONNECT_RETRY_DELAYS_MS = [250, 1_000] as const;
// Slack kept on top of a foreground command's time limit when lengthening the
// sandbox's lifetime to cover it (see keepAliveFor).
const LIFETIME_MARGIN_MS = 30_000;

function wait(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * E2B's own answer that the sandbox does not exist (connect got a 404: it was
 * reclaimed after its timeout, or deleted). Only this replaces a sandbox —
 * timeouts, network errors and 5xx never do (an outage once looked like "gone"
 * and replacing it wiped the user's files). Checked by name too, in case a
 * second copy of the SDK class ends up in the bundle; a generic error whose
 * message merely says "not found" does not count.
 */
function isSandboxGone(err: unknown): boolean {
	return (
		err instanceof SandboxNotFoundError ||
		(err instanceof Error && err.name === "SandboxNotFoundError")
	);
}

// Dot-separated DNS labels, the last one starting with a letter (so an IP address
// does not pass: the SDK prefixes the value with `api.` and `<port>-<sandboxId>.`).
const DOMAIN_PATTERN =
	/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

/**
 * `config.domain`: which E2B-compatible service to talk to. Blank means not set,
 * like every other optional setting. Anything else that is not a bare domain name
 * throws instead of falling back to E2B's own service, which would send the API
 * key and the sandbox's files to the wrong place.
 */
function parseDomain(value: unknown): string | undefined {
	if (value === undefined || value === null) return undefined;
	if (typeof value === "string") {
		const domain = value.trim();
		if (!domain) return undefined;
		if (DOMAIN_PATTERN.test(domain)) return domain;
	}
	throw new Error(
		`Invalid config.domain for @parel/sandbox-e2b: expected a bare domain name such as "sandbox.example.com" (no protocol, path or port), got ${JSON.stringify(value)}`,
	);
}

/**
 * Flatten a per-turn invocation context into string env vars for a single command
 * execution. The platform only delivers structured context; turning it into env
 * (string-only) is this plugin's job. Non-string values are JSON-stringified; an
 * explicit `null` is a clear (empty string), so every key the turn provides overrides
 * the cold-start `config.env` rather than falling back to its static value.
 * Design: docs/invocation-context.md §6.
 */
function invocationEnv(invocation?: InvocationContext): Record<string, string> | undefined {
	if (!invocation) return undefined;
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(invocation.context)) {
		if (value === undefined) continue; // absent key → inherit cold-start env
		env[key] = value === null ? "" : typeof value === "string" ? value : JSON.stringify(value);
	}
	return Object.keys(env).length > 0 ? env : undefined;
}

type ProcessStatus = "running" | "stopped" | "completed" | "unknown";

export interface SandboxProcessHandle {
	id: string;
	pid: number;
	command: string;
	cwd?: string;
	stdoutPath: string;
	stderrPath: string;
	/** Durable exit marker written by the wrapper on completion; list() reads it for the real status. */
	exitCodePath?: string;
	startedAt: string;
	status: ProcessStatus;
}

export interface SandboxProcessTail {
	stdout: string;
	stderr: string;
	stdoutPath: string;
	stderrPath: string;
}

export interface SandboxProcessCapability {
	start(
		command: string,
		opts?: { cwd?: string; envs?: Record<string, string>; timeoutMs?: number },
	): Promise<SandboxProcessHandle>;
	list(): Promise<SandboxProcessHandle[]>;
	tail(processId: string, opts?: { maxBytes?: number }): Promise<SandboxProcessTail>;
	stop(processId: string): Promise<{ stopped: boolean; process: SandboxProcessHandle }>;
}

export interface SandboxPortHandle {
	id: string;
	port: number;
	host: string;
	url: string;
	protocol: string;
	createdAt: string;
}

export interface SandboxPortsCapability {
	expose(port: number, opts?: { protocol?: "http" | "https" }): Promise<SandboxPortHandle>;
	list(): Promise<SandboxPortHandle[]>;
	revoke(port: number): Promise<boolean>;
}

function storeKey(prefix: string, id: string): string {
	return `${prefix}${id}`;
}

function createId(prefix: string): string {
	return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function shellQuote(value: string): string {
	return `'${value.replace(/'/g, "'\\''")}'`;
}

function positiveInt(value: unknown, fallback: number, max: number): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
	const rounded = Math.floor(value);
	if (rounded < 1) return 1;
	if (rounded > max) return max;
	return rounded;
}

function processLogDir(processId: string): string {
	return `/tmp/parel/processes/${processId}`;
}

/**
 * Detached launch shape: the command runs in a subshell with file-redirected
 * output. With `exitCodePath` the wrapper ALSO persists the command's own exit
 * status and exits with it — two requirements, one function:
 *
 * - The durable exit anchor must exist from t=0 (a foreground stream's output
 *   has no home once its connection dies; redirection cannot be added later).
 * - `bash`, not `sh`: the sandbox's default shell is bash (E2B base templates
 *   are Debian, where /bin/sh is dash) — a tool named "bash" must keep bashisms
 *   ([[ ]], arrays, <<<, source) working.
 * - The wrapper must `exit $rc`: with a bare `echo $? > exit_code` as the last
 *   command, the wrapper's exit status is always 0 and `handle.wait()` would
 *   report every command as successful — the file is written for durability,
 *   but the awaited handle must also tell the truth.
 */
function backgroundCommand(
	command: string,
	stdoutPath: string,
	stderrPath: string,
	exitCodePath?: string,
): string {
	const dir = stdoutPath.slice(0, stdoutPath.lastIndexOf("/"));
	const script =
		`(${command}) > ${shellQuote(stdoutPath)} 2> ${shellQuote(stderrPath)}` +
		(exitCodePath ? `; rc=$?; echo $rc > ${shellQuote(exitCodePath)}; exit $rc` : "");
	return `mkdir -p ${shellQuote(dir)} && bash -lc ${shellQuote(script)}`;
}

function portUrl(host: string, protocol: "http" | "https"): string {
	if (host.startsWith("http://") || host.startsWith("https://")) return host;
	return `${protocol}://${host}`;
}

function quoteShellArg(arg: string): string {
	if (/^[A-Za-z0-9_./:=@%+-]+$/.test(arg)) return arg;
	return `'${arg.replaceAll("'", "'\\''")}'`;
}

function commandToShell(command: SandboxCommand): string {
	return command.map(quoteShellArg).join(" ");
}

function applyShellOptions(
	command: string,
	opts?: SandboxExecOptions | SandboxShellOptions,
): string {
	const envPrefix = Object.entries(opts?.env ?? {})
		.map(([key, value]) => `${key}=${quoteShellArg(value)}`)
		.join(" ");
	const cwdPrefix = opts?.cwd ? `cd ${quoteShellArg(opts.cwd)} && ` : "";
	return `${cwdPrefix}${envPrefix ? `${envPrefix} ` : ""}${command}`;
}

function limitOutput(value: string, maxOutputChars?: number): string {
	if (!maxOutputChars || value.length <= maxOutputChars) return value;
	return value.slice(0, maxOutputChars);
}

/**
 * e2b SDK 2.x throws `CommandExitError` on any non-zero exit (1.x returned the
 * result), and the error message is an unhelpful "exit status N". Every
 * foreground caller here wants the 1.x contract back — a failing command is a
 * RESULT the agent should see (stderr, exit code), not a tool crash.
 * `CommandExitError` implements `CommandResult`, so the error object itself is
 * the result. Anything else (timeouts, disconnects) still throws.
 */
async function runToResult(run: Promise<CommandResult>): Promise<CommandResult> {
	try {
		return await run;
	} catch (err) {
		if (err instanceof CommandExitError) return err;
		throw err;
	}
}

/**
 * Read a completed command's output file. One retry (the command JUST finished —
 * a transient RPC/connectivity failure must not turn a successful run into a
 * silently-empty result); a persistent failure reports honestly instead.
 */
async function readOutputFile(
	files: { read(path: string): Promise<string> },
	path: string,
): Promise<string> {
	try {
		return await files.read(path);
	} catch {
		try {
			return await files.read(path);
		} catch (error) {
			return `[output file could not be read: ${path} — ${error instanceof Error ? error.message : String(error)}]`;
		}
	}
}

// Hard time budget for every FOREGROUND command (bash tool, exec/shell). Two
// layers: the SDK's own timeoutMs (the normal signal, enforced in-band), plus
// a host-side race with a small buffer — an in-band timeout never fires on a
// silently dead transport, which is how a ~200ms CLI call once hung a turn for
// 15 minutes until the platform watchdog stepped in (2026-07-21). Config
// `commandTimeout` sets the default; a per-call opts.timeoutMs overrides it.
const DEFAULT_COMMAND_TIMEOUT_MS = 120_000;
const HOST_TIMEOUT_BUFFER_MS = 5_000;
/** Exit code reported for a timed-out command (GNU `timeout` convention). */
const TIMEOUT_EXIT_CODE = 124;

class CommandTimeoutError extends Error {
	constructor(timeoutMs: number) {
		super(`command timed out after ${timeoutMs}ms (no response from the sandbox)`);
		this.name = "CommandTimeoutError";
	}
}

/**
 * Only a COMMAND deadline maps to the 124 result: our host-side race, or the
 * SDK's DeadlineExceeded (its message names `'timeoutMs'`). E2B reuses the
 * `TimeoutError` class for non-command failures too — requestTimeoutMs, the
 * sandbox TTL expiring, a killed sandbox — and converting those would report a
 * dead sandbox as a long-running command; they rethrow and surface as errors.
 */
function isCommandTimeout(err: unknown): boolean {
	if (err instanceof CommandTimeoutError) return true;
	return (
		err instanceof Error &&
		err.name === "TimeoutError" &&
		err.message.includes("exceeding 'timeoutMs'")
	);
}

async function runBounded(run: Promise<CommandResult>, timeoutMs: number): Promise<CommandResult> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			runToResult(run),
			new Promise<never>((_, reject) => {
				timer = setTimeout(
					() => reject(new CommandTimeoutError(timeoutMs)),
					timeoutMs + HOST_TIMEOUT_BUFFER_MS,
				);
			}),
		]);
	} finally {
		if (timer) clearTimeout(timer);
	}
}

/** A timeout is a RESULT the agent should see and adapt to, not a tool crash.
 *  Best-effort semantics: the command may still be running in the sandbox. */
function timeoutResult(timeoutMs: number): CommandResult {
	return {
		exitCode: TIMEOUT_EXIT_CODE,
		stdout: "",
		stderr: `command timed out after ${timeoutMs}ms; it may still be running in the sandbox`,
	} as CommandResult;
}

export default definePlugin({
	name: "@parel/sandbox-e2b",

	provides: manifest.provides as ParelPlugin["provides"],
	requires: manifest.requires as ParelPlugin["requires"],
	execution: manifest.execution as ParelPlugin["execution"],
	consumes: manifest.consumes as ParelPlugin["consumes"],

	async setup(ctx) {
		const template = (ctx.config.template as string) ?? "base";
		// Idle time before E2B reclaims the sandbox (deletes it, or pauses it with
		// persistence). E2B's timer does not restart on use: every create and
		// reconnect sets it to at least `timeout` from now, and keepAliveFor
		// lengthens it to cover a long foreground command.
		const timeout = (ctx.config.timeout as number) ?? 300_000;
		// Per-command budget for foreground runs; `timeout` above is the sandbox's
		// idle lifetime, not a command timeout — the naming predates this.
		const commandTimeout = (ctx.config.commandTimeout as number) ?? DEFAULT_COMMAND_TIMEOUT_MS;
		// Sync→async promotion threshold for the bash tool (0 = disabled, keeping
		// the legacy foreground path and its exit-124 timeout semantics). When set,
		// bash commands launch DETACHED with file-redirected output from t=0; the
		// sync window is a push-style `handle.wait()` raced against this threshold.
		// Fast commands return exactly as before (~1 extra roundtrip); a command
		// that outlives the window keeps running in the sandbox and the tool
		// returns an honest handle the model can follow up on with the process
		// tools. Timeout stops being a failure and becomes a shape transition.
		// positiveInt: non-number → 0 (disabled, the legacy foreground path);
		// clamps to [1, 1h] so a misconfigured value can't force every command
		// into a wait-then-promote shape.
		const promoteAfterMs = positiveInt(ctx.config.promoteAfterMs, 0, 3_600_000);
		// Persistence: when enabled, the sandbox auto-PAUSES on timeout instead
		// of being killed — the filesystem survives across turns/sessions and
		// the existing reconnect path (`Sandbox.connect`) transparently resumes
		// it. Off by default: paused snapshots are retained by E2B indefinitely
		// (storage accrues until `kill()`), so opting in is a billing decision.
		const persistence = ctx.config.persistence === true;
		// keepMemory=false (default) stores a filesystem-only snapshot: resume
		// cold-boots from disk (processes/connections are NOT restored), which
		// is cheaper to store and the honest contract for per-turn execution.
		// Set true to snapshot memory too (warm resume, larger snapshot).
		const keepMemory = ctx.config.keepMemory === true;

		const apiKey = ctx.config.apiKey as string | undefined;
		const domain = parseDomain(ctx.config.domain);
		// Who to talk to and as whom: the one place this is assembled, spread into
		// every static SDK call. A connected Sandbox keeps these options, so its own
		// methods (connect, getHost, files, commands) reach the same service.
		// validateApiKey: the pinned e2b 2.32.0 rejects any key that is not
		// `e2b_<hex>` before sending a request (later releases dropped the check), but
		// other services issue keys in their own format.
		const connection = { apiKey, ...(domain ? { domain, validateApiKey: false } : {}) };
		// Sandbox-level env vars injected at cold-start, persistent across every
		// command in the sandbox (no per-command prefix needed) — lets the host
		// hand the in-sandbox process its credentials/config at boot time.
		const envs = (ctx.config.env as Record<string, string> | undefined) ?? {};
		// An explicitly configured sandboxId means the sandbox is managed outside
		// PAREL (e.g. `sandboxId: ${var:SANDBOX_ID}`, one per instance). The plugin
		// only connects to it: it never creates a replacement, never stores or
		// migrates a handle, and never kills it — stop and session end just let go.
		const externalId =
			typeof ctx.config.sandboxId === "string" && ctx.config.sandboxId.trim()
				? ctx.config.sandboxId.trim()
				: undefined;

		// Instance-scoped state (docs/agent-instance-model.md §4.3): when the host
		// provides ctx.instanceStore, the sandbox belongs to the AGENT INSTANCE —
		// every session of the instance shares one sandbox, a conversation reset
		// keeps it, and ending one session must not kill it. On hosts without
		// instance storage (istore === undefined) behavior stays exactly
		// per-session — explicit probing, no silent downgrade of the sharing
		// promise. Captured here; hooks/tools reach it by closure.
		const istore = ctx.instanceStore;
		// Process/port records live wherever the sandbox lives: they describe
		// state inside the shared machine, so sibling sessions must see them.
		const state = istore
			? {
					async get<T>(key: string): Promise<T | null> {
						return (await istore.get<T>(key))?.value ?? null;
					},
					set<T>(key: string, value: T): Promise<void> {
						return istore.set(key, value);
					},
					delete(key: string): Promise<void> {
						return istore.delete(key);
					},
					list(prefix?: string): Promise<string[]> {
						return istore.list(prefix);
					},
				}
			: ctx.store;
		let sandbox: Sandbox | null = null;
		let sandboxRecovery: Promise<Sandbox> | null = null;
		// Bumped on teardown so an in-flight recovery can tell its result is
		// stale and must not be published (or leak) after the session ended.
		let sandboxEpoch = 0;
		// Lower bound on when E2B reclaims the current sandbox: create and
		// reconnect set its timer to at least `timeout` from now, keepAliveFor to
		// at least a command's time limit. Lets keepAliveFor skip the API call
		// while enough time is left.
		let lifetime = { sandboxId: "", endsAt: 0 };
		// Set when this session replaced a sandbox E2B no longer has; prefixed
		// once to the next result of this plugin's own tools, so the model learns
		// that the files it worked with are gone instead of puzzling over them.
		let replacedNote: string | null = null;
		// The session this plugin runs in, for the E2B metadata written at
		// creation (a sandbox left behind can then be found by agent/instance in
		// E2B). setup() gets no session; hook and tool contexts do.
		let session: Readonly<SessionState> | undefined;

		function sandboxMetadata(): Record<string, string> {
			const tags: Record<string, string> = {};
			if (session?.orgId) tags.parelOrgId = session.orgId;
			if (session?.agentId) tags.parelAgentId = session.agentId;
			if (ctx.instance?.key) tags.parelInstanceKey = ctx.instance.key;
			if (session?.id) tags.parelSessionId = session.id;
			return tags;
		}

		function noteLifetime(s: Sandbox, ms: number): void {
			lifetime = { sandboxId: s.sandboxId, endsAt: Date.now() + ms };
		}

		async function createRawSandbox(): Promise<Sandbox> {
			if (!apiKey) {
				// A missing key is a deployment/config error: fail loudly and early.
				// Silently skipping creation here used to let the whole session run
				// with every sandbox tool broken, surfacing only as a generic
				// "not available" at tool-call time.
				throw new Error(
					'E2B API key not provided — set the "apiKey" secret for @parel/sandbox-e2b',
				);
			}
			let s: Sandbox;
			try {
				s = await Sandbox.create(template, {
					...connection,
					timeoutMs: timeout,
					envs,
					metadata: sandboxMetadata(),
					...(persistence
						? { lifecycle: { onTimeout: { action: "pause" as const, keepMemory } } }
						: {}),
				});
			} catch (err: unknown) {
				const msg = err instanceof Error ? err.message : "Unknown error";
				throw new Error(`Failed to create E2B sandbox: ${msg}`, { cause: err });
			}
			noteLifetime(s, timeout);
			ctx.log.info(
				`E2B sandbox created: ${s.sandboxId}${persistence ? " (persistent: pause-on-timeout)" : ""}`,
			);
			return s;
		}

		// Per-session mode only: create and publish to the session store.
		async function createSandbox(): Promise<Sandbox> {
			const s = await createRawSandbox();
			await ctx.store.set(STORE_KEY, s.sandboxId);
			return s;
		}

		// Reconnect by id (the rule table in the README):
		// - connected: use it. `timeoutMs` sets its timer to at least `timeout`
		//   from now — E2B only ever lengthens a running sandbox's timer.
		// - E2B says it does not exist (isSandboxGone): null. The caller decides
		//   between a replacement (managed) and an error (config.sandboxId).
		// - anything else (timeout, network, 5xx): retry briefly, then throw with
		//   the stored handle untouched — never a replacement, never a kill.
		// For a PAUSED sandbox (persistence mode) connect() transparently resumes
		// it — with keepMemory=false that's a cold boot from the filesystem
		// snapshot (a few seconds), with keepMemory=true a warm ~1s memory restore.
		async function reconnectSandbox(sandboxId: string): Promise<Sandbox | null> {
			const attempts = RECONNECT_RETRY_DELAYS_MS.length + 1;
			let lastError: unknown;
			for (let attempt = 1; attempt <= attempts; attempt++) {
				try {
					const s = await Sandbox.connect(sandboxId, { ...connection, timeoutMs: timeout });
					noteLifetime(s, timeout);
					ctx.log.info(`Reconnected to E2B sandbox: ${sandboxId}`);
					return s;
				} catch (err: unknown) {
					if (isSandboxGone(err)) {
						ctx.log.warn(`E2B sandbox ${sandboxId} no longer exists`);
						return null;
					}
					lastError = err;
					const name = err instanceof Error ? err.name || "Error" : "NonErrorThrown";
					const message = err instanceof Error ? err.message : String(err);
					ctx.log.warn(
						`Failed to reconnect to sandbox ${sandboxId} (attempt ${attempt}/${attempts}); preserving its stored handle: ${name}: ${message}`,
					);
					if (attempt < attempts) await wait(RECONNECT_RETRY_DELAYS_MS[attempt - 1]);
				}
			}
			const name = lastError instanceof Error ? lastError.name || "Error" : "NonErrorThrown";
			const message = lastError instanceof Error ? lastError.message : String(lastError);
			throw new Error(
				`Failed to reconnect to E2B sandbox ${sandboxId} after ${attempts} attempts; it was not replaced or deleted, and its stored handle and filesystem were preserved. Retry later. Last error: ${name}: ${message}`,
				{ cause: lastError },
			);
		}

		async function killSandboxById(sandboxId: string): Promise<boolean> {
			try {
				await Sandbox.kill(sandboxId, connection);
				return true;
			} catch (err: unknown) {
				const msg = err instanceof Error ? err.message : "Unknown error";
				ctx.log.warn(`Failed to kill E2B sandbox ${sandboxId}: ${msg}`);
				return false;
			}
		}

		// A sandbox E2B no longer has was just replaced and the new handle
		// published: its process/port records describe the dead machine, and the
		// model has to be told its files are gone.
		async function noteReplaced(goneId: string, fresh: Sandbox): Promise<void> {
			ctx.log.warn(`E2B sandbox ${goneId} no longer exists; replaced by ${fresh.sandboxId}`);
			await clearRecordsFor("sandbox no longer exists");
			replacedNote =
				`[sandbox] The previous sandbox (${goneId}) no longer exists — E2B reclaims a sandbox ` +
				`left unused longer than its timeout — so this runs in a new, empty one ` +
				`(${fresh.sandboxId}). Files, installed packages and running processes from earlier ` +
				`turns are gone.`;
		}

		// Process/port records belong to their sandbox. When the legacy sandbox
		// is promoted they must follow it into the instance store (its background
		// processes are still running — dropping the records would blind
		// list/tail/stop/revoke); when it is reaped or dead they are ghosts and
		// must be deleted instead.
		async function moveLegacyRecords(promote: boolean): Promise<void> {
			for (const prefix of [PROCESS_STORE_PREFIX, PORT_STORE_PREFIX]) {
				for (const key of await ctx.store.list(prefix)) {
					if (promote) {
						const record = await ctx.store.get(key);
						if (record !== null) await state.set(key, record);
					}
					await ctx.store.delete(key);
				}
			}
		}

		// One-time migration sweep for a pre-instance-mode session: a legacy
		// per-session handle either becomes the instance's authoritative sandbox
		// (files survive the upgrade), or — when a sibling's sandbox already
		// holds authority — it is an orphan that MUST be reaped: nothing else
		// ever references it, and a paused snapshot would be billed forever.
		// Runs before every acquire; a missing legacy key makes it free.
		async function migrateLegacyHandle(): Promise<void> {
			if (!istore) return;
			const legacy = await ctx.store.get<string>(STORE_KEY);
			if (!legacy) return;
			const authoritative = await istore.get<string>(STORE_KEY);
			if (!authoritative) {
				if (!(await reconnectSandbox(legacy))) {
					// E2B no longer has it: nothing to promote or reap. The acquire
					// that follows creates the instance's first sandbox.
					await ctx.store.delete(STORE_KEY);
					await moveLegacyRecords(false);
					return;
				}
				if (await istore.cas(STORE_KEY, null, legacy)) {
					await ctx.store.delete(STORE_KEY);
					await moveLegacyRecords(true);
					ctx.log.info(`E2B sandbox ${legacy} migrated to the instance store`);
					return;
				}
				// Lost the promotion race — fall through to the orphan check.
			}
			if ((await istore.get<string>(STORE_KEY))?.value !== legacy) {
				await killSandboxById(legacy);
				ctx.log.info(`E2B legacy sandbox ${legacy} reaped (instance already has a sandbox)`);
			}
			await ctx.store.delete(STORE_KEY);
			await moveLegacyRecords(false);
		}

		// Instance mode: acquire the ONE sandbox shared by every session of this
		// agent instance. The authoritative handle lives in the instance store;
		// all mutations go through cas() because sibling sessions' turns race
		// here during cold starts and replacements. A transient reconnect failure
		// is surfaced without changing the authoritative handle; a sandbox E2B no
		// longer has is replaced, published only over the exact version seen gone.
		// The loser of a race kills only the fresh sandbox it just created, then
		// adopts the winner's sandbox.
		async function acquireSharedSandbox(): Promise<Sandbox> {
			if (!istore) throw new Error("acquireSharedSandbox requires an instance store");
			await migrateLegacyHandle();
			for (let attempt = 0; attempt < 3; attempt++) {
				const entry = await istore.get<string>(STORE_KEY);
				if (entry) {
					const reconnected = await reconnectSandbox(entry.value);
					if (reconnected) {
						// The handle can change during a publication or an explicit stop.
						// Adopt it only while it remains authoritative.
						const current = await istore.get<string>(STORE_KEY);
						if (current?.value === entry.value) return reconnected;
						continue;
					}
					// E2B no longer has it: replace it below.
				}
				const fresh = await createRawSandbox();
				if (await istore.cas(STORE_KEY, entry?.version ?? null, fresh.sandboxId)) {
					if (entry) await noteReplaced(entry.value, fresh);
					return fresh;
				}
				// Lost the race — a sibling published first (a cold start, its own
				// replacement, or a stop); reap ours and re-read.
				await killSandboxById(fresh.sandboxId);
			}
			throw new Error("E2B sandbox acquisition kept losing instance-store races; giving up");
		}

		// Reconnect to the stored sandbox if there is one, else create fresh — also
		// when E2B no longer has the stored one. Shared by the SessionResume warm
		// path and the ensureSandbox fallback. Per-session mode only; instance
		// mode uses acquireSharedSandbox.
		async function acquireSandbox(): Promise<Sandbox> {
			const savedId = await ctx.store.get<string>(STORE_KEY);
			if (savedId) {
				const s = await reconnectSandbox(savedId);
				if (s) return s;
			}
			const fresh = await createSandbox();
			if (savedId) await noteReplaced(savedId, fresh);
			return fresh;
		}

		// config.sandboxId: connect to the externally managed sandbox and nothing
		// else — no stored handle, and never a replacement.
		async function connectExternal(sandboxId: string): Promise<Sandbox> {
			if (sandboxId.includes("${")) {
				// A var with no value stays in plugin config as literal text.
				throw new Error(
					`E2B config.sandboxId is the unresolved reference "${sandboxId}" — give that var a value for this instance`,
				);
			}
			const s = await reconnectSandbox(sandboxId);
			if (s) return s;
			throw new Error(
				`E2B sandbox ${sandboxId} (config.sandboxId) does not exist. It is managed outside PAREL, so the plugin does not create a replacement — point sandboxId at a live sandbox.`,
			);
		}

		// Mode dispatch: config.sandboxId only connects; instance mode shares one
		// sandbox per agent instance; per-session mode keeps the historical
		// one-sandbox-per-session behavior.
		function acquire(): Promise<Sandbox> {
			if (externalId) return connectExternal(externalId);
			return istore ? acquireSharedSandbox() : acquireSandbox();
		}

		// Make the sandbox outlive a foreground command: E2B's timer does not
		// restart on use, so a long command could be cut off by the sandbox being
		// reclaimed mid-run. Skipped while the known lifetime already covers it
		// (the common case — each step's reconnect just set it to `timeout`).
		// Uses connect({ timeoutMs }), not setTimeout(): on a running sandbox
		// connect only ever lengthens the timer, while setTimeout can also
		// shorten it and cut short a sibling session's longer extension of a
		// shared sandbox. Extends one margin past what is needed, so a burst of
		// commands does not call E2B for each one. Best-effort: on failure the
		// command runs anyway.
		async function keepAliveFor(s: Sandbox, commandMs: number): Promise<void> {
			const needMs = commandMs + HOST_TIMEOUT_BUFFER_MS + LIFETIME_MARGIN_MS;
			if (lifetime.sandboxId === s.sandboxId && lifetime.endsAt >= Date.now() + needMs) return;
			const extendMs = needMs + LIFETIME_MARGIN_MS;
			try {
				await s.connect({ timeoutMs: extendMs });
				noteLifetime(s, extendMs);
			} catch (err: unknown) {
				const msg = err instanceof Error ? err.message : String(err);
				ctx.log.warn(
					`Failed to extend E2B sandbox ${s.sandboxId} lifetime to ${extendMs}ms: ${msg}`,
				);
			}
		}

		// Prefix the one-time replacement note (see noteReplaced) to what one of
		// this plugin's own tools returns or throws. Taken after the call, so a
		// replacement made by this very call is included.
		async function withReplacedNote(run: Promise<ToolHandlerReturn>): Promise<ToolHandlerReturn> {
			const takeNote = () => {
				const note = replacedNote;
				replacedNote = null;
				return note;
			};
			try {
				const out = await run;
				const note = takeNote();
				if (!note) return out;
				return typeof out === "string"
					? `${note}\n\n${out}`
					: { ...out, content: `${note}\n\n${out.content}` };
			} catch (err: unknown) {
				const note = takeNote();
				if (!note) throw err;
				const msg = err instanceof Error ? err.message : String(err);
				throw new Error(`${note}\n\n${msg}`, { cause: err });
			}
		}

		// Tool/capability call path. Lifecycle hooks stay the warm path; this is
		// the fallback for when they were skipped or misfired, so the first tool
		// call self-heals instead of the whole turn failing on a dead sandbox.
		// Single-flight: concurrent tool calls await one shared recovery instead
		// of racing N sandbox creations. A failed recovery clears the slot so the
		// next call retries rather than caching the failure.
		async function ensureSandbox(): Promise<Sandbox> {
			// Capture the cached handle BEFORE any await: two concurrent tool
			// calls can enter this block together, and the first to notice a
			// stale handle nulls the shared `sandbox` — the second must compare
			// against its own captured reference, not re-read the mutated slot.
			const cached = sandbox;
			if (cached) {
				// Per-session and config.sandboxId modes never swap the handle behind
				// our back, so a cached handle is current.
				if (!istore || externalId) return cached;
				// Instance mode: a sibling or an explicit lifecycle action may have
				// published a different shared handle. A cached local handle would
				// silently split the instance's "one shared filesystem". One
				// instance-store read per tool call is cheap next to the sandbox
				// operation itself.
				const authoritative = await istore.get<string>(STORE_KEY);
				if (authoritative?.value === cached.sandboxId) return cached;
				if (sandbox === cached) sandbox = null; // stale — re-acquire below
			}
			if (!sandboxRecovery) {
				const epoch = sandboxEpoch;
				sandboxRecovery = acquire()
					.then(async (s) => {
						if (epoch !== sandboxEpoch) {
							// The session tore down while this recovery was in flight.
							if (istore || externalId) {
								// Instance mode: the acquired sandbox is (or just became)
								// the instance's shared sandbox — sibling sessions own it
								// too, so just drop our reference. Any orphan we created
								// and lost a race with was already reaped inside
								// acquireSharedSandbox. A config.sandboxId sandbox is not
								// ours to reap either.
								throw new Error("E2B sandbox recovery discarded: session torn down");
							}
							// Per-session mode: nothing else will ever clean it up —
							// reap it and stay torn down instead.
							await killSandboxById(s.sandboxId);
							await ctx.store.delete(STORE_KEY);
							throw new Error("E2B sandbox was torn down during recovery");
						}
						sandbox = s;
						return s;
					})
					.finally(() => {
						sandboxRecovery = null;
					});
			}
			return sandboxRecovery;
		}

		// Process/port records describe state inside a specific sandbox. When that
		// sandbox is killed or replaced, the records are ghosts — a sibling's
		// list/tail/stop against them would target the wrong machine.
		async function clearRecordsFor(reason: string): Promise<void> {
			let cleared = 0;
			for (const prefix of [PROCESS_STORE_PREFIX, PORT_STORE_PREFIX]) {
				for (const key of await state.list(prefix)) {
					await state.delete(key);
					cleared++;
				}
			}
			if (cleared > 0) ctx.log.info(`E2B cleared ${cleared} process/port records (${reason})`);
		}

		// Drop this session's reference to the shared sandbox WITHOUT killing it:
		// in instance mode the sandbox belongs to the agent instance, and sibling
		// sessions (or the next conversation) keep using it; a config.sandboxId
		// sandbox is managed outside PAREL. E2B's own idle timeout /
		// pause-on-timeout governs its lifetime from here.
		async function releaseSandbox(): Promise<void> {
			sandboxEpoch++;
			if (sandboxRecovery) {
				await sandboxRecovery.catch(() => {});
			}
			sandbox = null;
		}

		// Explicit destruction (per-session SessionEnd, or the lifecycle.stop
		// capability). In instance mode this kills the INSTANCE's sandbox — only
		// reachable via an explicit stop request, never from a session merely
		// ending.
		async function destroySandbox(): Promise<void> {
			sandboxEpoch++;
			// Settle any in-flight recovery before finishing: after the epoch bump
			// it reaps itself instead of publishing, and awaiting it here means
			// teardown is actually complete when this resolves — no orphan
			// continuation left behind to leak a late sandbox (host may dispose
			// the runtime) or delete a successor session's stored id.
			if (sandboxRecovery) {
				await sandboxRecovery.catch(() => {});
			}
			// Resolve the target from the live handle or the stored id — a session
			// can end while only the store knows the sandbox (hooks misfired), and
			// a paused snapshot would otherwise be retained (and billed) forever.
			if (istore) {
				sandbox = null;
				const entry = await istore.get<string>(STORE_KEY);
				if (entry) {
					// Retire the handle BEFORE killing, and only the exact version we
					// observed: a sibling may be swapping in a replacement right now,
					// and an unconditional delete would erase its fresh id without
					// killing that sandbox (a live orphan). casDelete makes the race
					// explicit — if we lose, the handle now points at a different
					// sandbox and this stop no longer owns the kill.
					const retired = (await istore.casDelete?.(STORE_KEY, entry.version)) ?? false;
					if (!retired && istore.casDelete) {
						ctx.log.warn("E2B stop skipped: the instance sandbox changed mid-stop");
						await ctx.store.delete(STORE_KEY);
						return;
					}
					if (!istore.casDelete) await istore.delete(STORE_KEY); // legacy host fallback
					if (await killSandboxById(entry.value)) {
						ctx.log.info(`E2B sandbox destroyed: ${entry.value}`);
					}
					// The killed sandbox's processes/ports are ghosts now.
					await clearRecordsFor("sandbox destroyed");
				}
				await ctx.store.delete(STORE_KEY);
				return;
			}
			const sandboxId = sandbox?.sandboxId ?? (await ctx.store.get<string>(STORE_KEY));
			sandbox = null;
			if (sandboxId && (await killSandboxById(sandboxId))) {
				ctx.log.info(`E2B sandbox destroyed: ${sandboxId}`);
			}
			await ctx.store.delete(STORE_KEY);
		}

		// --- Lifecycle hooks ---

		ctx.hook(LifecycleEvent.SessionStart, async (hookCtx) => {
			session ??= hookCtx?.session;
			// Instance mode: adopt the instance's existing sandbox instead of
			// unconditionally creating one — this is where sibling sessions start
			// sharing a machine. config.sandboxId: connect to it.
			sandbox = istore || externalId ? await acquire() : await createSandbox();
		});

		ctx.hook(LifecycleEvent.SessionEnd, async () => {
			// Instance mode: the conversation ends, the entity lives on — EXCEPT
			// for an ephemeral instance (try-run/replay), which dies with the
			// session: its store is discarded, so nothing could ever stop the
			// sandbox later, and a persistence-mode paused snapshot would be
			// billed indefinitely. A config.sandboxId sandbox is never ours to kill.
			if (externalId || (istore && !ctx.instance?.ephemeral)) await releaseSandbox();
			else await destroySandbox();
		});

		ctx.hook(LifecycleEvent.SessionSuspend, async () => {
			// Instance mode: the authoritative handle is already in the instance
			// store (written at creation/adoption) — nothing to save. config.sandboxId
			// is never stored: a stored id would be killed on session end if the
			// option were later removed.
			if (!istore && !externalId && sandbox) {
				await ctx.store.set(STORE_KEY, sandbox.sandboxId);
				ctx.log.info(`Sandbox ID saved for resume: ${sandbox.sandboxId}`);
			}
		});

		ctx.hook(LifecycleEvent.SessionResume, async (hookCtx) => {
			session ??= hookCtx?.session;
			// Reconnect unconditionally: a stale in-memory handle may point at a
			// sandbox that has since paused, and connect() is what resumes it (and
			// sets its idle timer back to `timeout`). Clear the handle first — if
			// the resume fails, a lingering stale handle would satisfy
			// ensureSandbox forever and block the self-healing retry. A failure
			// must not fail the step either: the step may not need the sandbox at
			// all, and the first call that does retries and reports the error.
			sandbox = null;
			try {
				sandbox = await acquire();
			} catch (err: unknown) {
				const msg = err instanceof Error ? err.message : String(err);
				ctx.log.warn(
					`E2B sandbox not reconnected on resume; the next sandbox call retries: ${msg}`,
				);
			}
		});

		// --- Capabilities ---

		// NOTE: hand-rolled legacy views (every other sandbox provider derives
		// these via createSandboxCapabilityViews) — any option added to the view
		// contract must be mirrored here or it is silently dropped, which is
		// exactly how the base64 image-read path broke. Migration to the shared
		// helper is tracked as a follow-up.
		const filesystem = {
			async readFile(
				path: string,
				opts?: { encoding?: "utf8" | "base64"; maxChars?: number },
			): Promise<string> {
				const s = await ensureSandbox();
				if (opts?.encoding === "base64") {
					// Binary-safe read: bytes → base64 (maxChars bounds the encoded string).
					const bytes = await s.files.read(path, { format: "bytes" });
					const encoded = Buffer.from(bytes).toString("base64");
					return opts?.maxChars && encoded.length > opts.maxChars
						? encoded.slice(0, opts.maxChars)
						: encoded;
				}
				const content = await s.files.read(path);
				return opts?.maxChars && content.length > opts.maxChars
					? content.slice(0, opts.maxChars)
					: content;
			},
			async writeFile(path: string, content: string): Promise<void> {
				const s = await ensureSandbox();
				await s.files.write(path, content);
			},
			async exists(path: string): Promise<boolean> {
				// ensureSandbox stays outside the try: an unavailable sandbox is an
				// error worth surfacing, only a failed read means "does not exist".
				const s = await ensureSandbox();
				try {
					await s.files.read(path);
					return true;
				} catch {
					return false;
				}
			},
			async listDir(path: string): Promise<string[]> {
				const s = await ensureSandbox();
				const entries = await s.files.list(path);
				return entries.map((e: { name: string }) => e.name);
			},
		};

		// Per-turn invocation context only reaches the sandbox through the local `bash`
		// tool (which passes `toolCtx.invocationContext` below). Plugins that consume the
		// provided `exec` capability via `ctx.require("exec")` (e.g. @parel/shell-tools,
		// @parel/process-tools) call `run(command)` without it, so their commands do not
		// get per-turn env in P0. Threading invocation through the capability route needs
		// per-turn delivery into the warm runtime plus each consumer forwarding it — a
		// follow-up (P1). Design: docs/invocation-context.md §6.
		/**
		 * Run one foreground command and hand back the RAW result. Rendering is the
		 * caller's job precisely because the two callers need different things: the
		 * `exec` capability's contract is a string, while the `bash` TOOL must report
		 * a non-zero exit as a real error status — a tool handler that returns a bare
		 * string is recorded with `isError ?? false`, i.e. success, no matter how the
		 * command actually ended.
		 */
		async function runExecCommand(
			command: string,
			invocation?: InvocationContext,
		): Promise<CommandResult> {
			const s = await ensureSandbox();
			const turnEnv = invocationEnv(invocation);
			// `config.env` is the BASE environment of every command, not just a
			// cold-start artifact: E2B injects cold-start envs only when the sandbox
			// is CREATED, and a persistent sandbox resumed from a pause comes back
			// with a fresh process environment — a command relying on the
			// sandbox-level envs alone silently loses them after any resume. Merge
			// the base under the per-turn values unconditionally; the per-turn
			// invocation context wins on key conflicts. (Regression guard: turns
			// without an invocation context previously ran with NO env at all on a
			// resumed sandbox.)
			const commandEnv =
				Object.keys(envs).length > 0 || turnEnv ? { ...envs, ...(turnEnv ?? {}) } : undefined;
			await keepAliveFor(s, commandTimeout);
			try {
				return await runBounded(
					s.commands.run(command, {
						timeoutMs: commandTimeout,
						...(commandEnv ? { envs: commandEnv } : {}),
					}),
					commandTimeout,
				);
			} catch (err) {
				if (!isCommandTimeout(err)) throw err;
				return timeoutResult(commandTimeout);
			}
		}

		const exec = {
			async run(command: string, invocation?: InvocationContext): Promise<string> {
				return renderCommandText(await runExecCommand(command, invocation));
			},
		};

		async function runShell(
			command: string,
			opts?: SandboxExecOptions | SandboxShellOptions,
		): Promise<SandboxProcessResult> {
			const s = await ensureSandbox();
			const timeoutMs =
				typeof opts?.timeoutMs === "number" && opts.timeoutMs > 0 ? opts.timeoutMs : commandTimeout;
			// Same resume caveat as the bash tool: carry `config.env` as the
			// per-command base. The caller's opts.env rides the shell prefix built by
			// applyShellOptions, which naturally overrides the process environment.
			await keepAliveFor(s, timeoutMs);
			let result: CommandResult;
			try {
				result = await runBounded(
					s.commands.run(applyShellOptions(command, opts), {
						timeoutMs,
						...(Object.keys(envs).length > 0 ? { envs } : {}),
					}),
					timeoutMs,
				);
			} catch (err) {
				if (!isCommandTimeout(err)) throw err;
				result = timeoutResult(timeoutMs);
			}
			return {
				stdout: limitOutput(result.stdout, opts?.maxOutputChars),
				stderr: limitOutput(result.stderr, opts?.maxOutputChars),
				exitCode: result.exitCode,
			};
		}

		// Sync→async promotion for the bash tool (config `promoteAfterMs` > 0).
		// The durable exit anchor (files + exit_code) exists from launch, so the
		// awaiting connection is disposable: the command's result never depends on
		// this isolate staying alive. See the runtime repo's
		// docs/durable-turn-execution.md §5.4 for the design.
		async function runPromotableBash(
			command: string,
			invocation?: InvocationContext,
		): Promise<{ content: string; isError: boolean }> {
			const s = await ensureSandbox();
			const turnEnv = invocationEnv(invocation);
			// Same resume caveat as the foreground bash path: carry config.env as the
			// per-command base; the per-turn invocation env wins on conflicts.
			const commandEnv =
				Object.keys(envs).length > 0 || turnEnv ? { ...envs, ...(turnEnv ?? {}) } : undefined;
			const id = createId("proc");
			const dir = processLogDir(id);
			const stdoutPath = `${dir}/stdout.log`;
			const stderrPath = `${dir}/stderr.log`;
			// The sync window is a foreground wait like any other command.
			await keepAliveFor(s, promoteAfterMs);
			const handle = await s.commands.run(
				backgroundCommand(command, stdoutPath, stderrPath, `${dir}/exit_code`),
				{
					background: true,
					...(commandEnv ? { envs: commandEnv } : {}),
					// Explicit ceiling: the SDK's default timeoutMs (60s) would kill the
					// command mid-promotion. `timeout` is the honest bound: a sandbox
					// left unused that long pauses/dies anyway.
					timeoutMs: Math.max(timeout, promoteAfterMs),
				},
			);

			// Register the SAME record shape processes.start writes, at LAUNCH —
			// not at promotion. If this isolate dies inside the sync window the
			// command keeps running in the sandbox, and the record is the only
			// thing that lets the model (told "interrupted, outcome unknown" by the
			// runtime's resume reader) find it via processes.list.
			const record: SandboxProcessHandle = {
				id,
				pid: handle.pid,
				command,
				stdoutPath,
				stderrPath,
				exitCodePath: `${dir}/exit_code`,
				startedAt: new Date().toISOString(),
				status: "running",
			};
			// Best-effort: a store failure must not fail a command that will finish
			// in the window anyway; the promotion path re-attempts the write.
			await state.set(storeKey(PROCESS_STORE_PREFIX, id), record).catch((err: unknown) => {
				const msg = err instanceof Error ? err.message : "Unknown error";
				ctx.log.warn(`Failed to register promotable command ${id} at launch: ${msg}`);
			});

			// Sync window: push-style wait raced against the promotion threshold —
			// no polling; fast commands resolve on the server's exit notification.
			let raced: CommandResult | undefined;
			let timer: ReturnType<typeof setTimeout> | undefined;
			try {
				raced = await Promise.race([
					runToResult(handle.wait()),
					new Promise<undefined>((resolve) => {
						timer = setTimeout(() => resolve(undefined), promoteAfterMs);
					}),
				]);
			} catch {
				// wait() transport failure with the command already detached: treat as
				// promotion — the process keeps running, the files stay authoritative.
				raced = undefined;
			} finally {
				if (timer) clearTimeout(timer);
			}

			if (raced !== undefined) {
				// Completed inside the window: the tool returned the full result, so
				// the follow-up record is noise — remove it to keep processes.list
				// clean. Output lives in the files (the stream stayed empty by
				// construction); a read failure must be REPORTED, not silently
				// rendered as an empty success. The exit_code FILE is the design's
				// durable anchor and the authoritative exit status (the wrapper also
				// exits with the real code, so either source agrees).
				await state.delete(storeKey(PROCESS_STORE_PREFIX, id)).catch(() => {});
				const [stdout, stderr, exitCodeText] = await Promise.all([
					readOutputFile(s.files, stdoutPath),
					readOutputFile(s.files, stderrPath),
					s.files.read(`${dir}/exit_code`).catch(() => ""),
				]);
				const fileExitCode = /^\d+$/.test(exitCodeText.trim())
					? Number(exitCodeText.trim())
					: undefined;
				return renderCommandToolOutput({
					stdout,
					stderr,
					exitCode: fileExitCode ?? raced.exitCode,
				});
			}

			// Threshold crossed: promote. The record written at launch is the
			// handle the model's existing process tools (@parel/process-tools)
			// list/tail/stop this command with. Re-attempt the write in case the
			// launch-time one failed; the message below still names the id and the
			// output dir, so the model can always find the files directly.
			await state.set(storeKey(PROCESS_STORE_PREFIX, id), record).catch((err: unknown) => {
				const msg = err instanceof Error ? err.message : "Unknown error";
				ctx.log.warn(`Failed to register promoted command ${id}: ${msg}`);
			});
			await handle.disconnect().catch((err: unknown) => {
				const msg = err instanceof Error ? err.message : "Unknown error";
				ctx.log.warn(`Failed to disconnect from promoted command ${id}: ${msg}`);
			});
			const [tail, tailErr] = await Promise.all([
				s.commands
					.run(`tail -c 2048 ${shellQuote(stdoutPath)} 2>/dev/null || true`)
					.then((result) => result.stdout)
					.catch(() => ""),
				s.commands
					.run(`tail -c 2048 ${shellQuote(stderrPath)} 2>/dev/null || true`)
					.then((result) => result.stdout)
					.catch(() => ""),
			]);
			const seconds = Math.round(promoteAfterMs / 1000);
			// Config `timeout` is the HARD cap: the SDK kills the command at that
			// age, and a sandbox left unused that long pauses/dies. Say so — "it
			// keeps running" without the bound would be a lie.
			const lifetimeSeconds = Math.round(timeout / 1000);
			return {
				content:
					`Command still running after ${seconds}s — promoted to a background process (processId: ${id}). ` +
					`It keeps running in the sandbox for at most ~${lifetimeSeconds}s (config timeout), and only ` +
					`while the sandbox stays in use — a sandbox left unused that long is reclaimed (or paused, ` +
					`with persistence: the process stops unless keepMemory is enabled, but the output files ` +
					`written so far survive). ` +
					`Its exit code is written to ${dir}/exit_code on completion. ` +
					`Check on it with the process tools (tail/list) using processId ${id}.` +
					(tail.trim() ? `\nOutput so far (tail):\n${tail}` : "") +
					(tailErr.trim() ? `\nStderr so far (tail):\n${tailErr}` : ""),
				isError: false,
			};
		}

		const sandboxCapability: SandboxCapability = {
			get id() {
				return sandbox?.sandboxId;
			},
			provider: "e2b",
			supports: {
				fs: true,
				process: true,
				shell: true,
				spawn: false,
				ports: false,
				lifecycle: true,
				network: "enabled",
			},
			fs: {
				async readFile(path, opts) {
					const s = await ensureSandbox();
					if (opts?.encoding === "base64") {
						// Binary-safe read: bytes → base64 (maxChars bounds the encoded string).
						const bytes = await s.files.read(path, { format: "bytes" });
						const encoded = Buffer.from(bytes).toString("base64");
						if (opts?.maxChars && encoded.length > opts.maxChars)
							return encoded.slice(0, opts.maxChars);
						return encoded;
					}
					const content = await s.files.read(path);
					if (opts?.maxChars && content.length > opts.maxChars)
						return content.slice(0, opts.maxChars);
					return content;
				},
				async writeFile(path, content) {
					const s = await ensureSandbox();
					await s.files.write(path, content);
				},
				async exists(path) {
					return filesystem.exists(path);
				},
				async listDir(path) {
					const s = await ensureSandbox();
					const entries = await s.files.list(path);
					return entries.map((entry: { name: string; path?: string }) => ({
						name: entry.name,
						path: entry.path,
						type: "unknown" as const,
					}));
				},
			},
			process: {
				async exec(command, opts) {
					return runShell(commandToShell(command), opts);
				},
				async shell(command, opts) {
					return runShell(command, opts);
				},
			},
			lifecycle: {
				async isRunning() {
					// A pure status query: reports the current state and must not
					// side-effect a sandbox into existence like ensureSandbox would.
					return sandbox !== null;
				},
				async stop() {
					// A config.sandboxId sandbox is managed outside PAREL: only let go.
					if (externalId) await releaseSandbox();
					else await destroySandbox();
				},
			},
		};

		const processes: SandboxProcessCapability = {
			async start(command, opts = {}) {
				if (!command.trim()) throw new Error("command must be a non-empty string");
				const s = await ensureSandbox();
				const id = createId("proc");
				const dir = processLogDir(id);
				const stdoutPath = `${dir}/stdout.log`;
				const stderrPath = `${dir}/stderr.log`;
				// Background processes outlive turns and are the most exposed to the
				// resume caveat — always carry the config.env base under caller envs.
				const startEnvs = { ...envs, ...(opts.envs ?? {}) };
				const handle = await s.commands.run(
					backgroundCommand(command, stdoutPath, stderrPath, `${dir}/exit_code`),
					{
						background: true,
						...(opts.cwd ? { cwd: opts.cwd } : {}),
						...(Object.keys(startEnvs).length > 0 ? { envs: startEnvs } : {}),
						...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
					},
				);
				const record: SandboxProcessHandle = {
					id,
					pid: handle.pid,
					command,
					...(opts.cwd ? { cwd: opts.cwd } : {}),
					stdoutPath,
					stderrPath,
					exitCodePath: `${dir}/exit_code`,
					startedAt: new Date().toISOString(),
					status: "running",
				};
				await state.set(storeKey(PROCESS_STORE_PREFIX, id), record);
				await handle.disconnect().catch((err: unknown) => {
					const msg = err instanceof Error ? err.message : "Unknown error";
					ctx.log.warn(`Failed to disconnect from background command ${id}: ${msg}`);
				});
				return record;
			},
			async list() {
				const s = await ensureSandbox();
				const keys = await state.list(PROCESS_STORE_PREFIX);
				const records = (
					await Promise.all(keys.map((key) => state.get<SandboxProcessHandle>(key)))
				).filter((record): record is SandboxProcessHandle => Boolean(record));
				const runningPids = new Set((await s.commands.list()).map((process) => process.pid));
				return Promise.all(
					records.map(async (record) => {
						if (record.status === "stopped") return record;
						if (runningPids.has(record.pid)) return { ...record, status: "running" };
						// Not running: the durable exit marker (when the wrapper wrote
						// one) is the ground truth — "completed" beats a bare "unknown"
						// that makes the model poll a corpse.
						if (record.exitCodePath) {
							const exitCode = await s.files.read(record.exitCodePath).catch(() => null);
							if (exitCode !== null) return { ...record, status: "completed" };
						}
						return { ...record, status: "unknown" };
					}),
				);
			},
			async tail(processId, opts = {}) {
				const s = await ensureSandbox();
				const record = await state.get<SandboxProcessHandle>(
					storeKey(PROCESS_STORE_PREFIX, processId),
				);
				if (!record) throw new Error(`unknown process: ${processId}`);
				const maxBytes = positiveInt(opts.maxBytes, 32 * 1024, 1024 * 1024);
				const readTail = async (path: string) => {
					const result = await s.commands.run(
						`tail -c ${maxBytes} ${shellQuote(path)} 2>/dev/null || true`,
					);
					return result.stdout;
				};
				return {
					stdout: await readTail(record.stdoutPath),
					stderr: await readTail(record.stderrPath),
					stdoutPath: record.stdoutPath,
					stderrPath: record.stderrPath,
				};
			},
			async stop(processId) {
				const s = await ensureSandbox();
				const record = await state.get<SandboxProcessHandle>(
					storeKey(PROCESS_STORE_PREFIX, processId),
				);
				if (!record) throw new Error(`unknown process: ${processId}`);
				const stopped = await s.commands.kill(record.pid);
				const next: SandboxProcessHandle = { ...record, status: "stopped" };
				await state.set(storeKey(PROCESS_STORE_PREFIX, processId), next);
				return { stopped, process: next };
			},
		};

		const ports: SandboxPortsCapability = {
			async expose(port, opts = {}) {
				const normalizedPort = positiveInt(port, 0, 65_535);
				if (normalizedPort < 1 || normalizedPort > 65_535) {
					throw new Error("port must be between 1 and 65535");
				}
				const protocol = opts.protocol ?? "https";
				const s = await ensureSandbox();
				const host = s.getHost(normalizedPort);
				const handle: SandboxPortHandle = {
					id: String(normalizedPort),
					port: normalizedPort,
					host,
					protocol,
					url: portUrl(host, protocol),
					createdAt: new Date().toISOString(),
				};
				await state.set(storeKey(PORT_STORE_PREFIX, handle.id), handle);
				return handle;
			},
			async list() {
				const keys = await state.list(PORT_STORE_PREFIX);
				return (await Promise.all(keys.map((key) => state.get<SandboxPortHandle>(key)))).filter(
					(record): record is SandboxPortHandle => Boolean(record),
				);
			},
			async revoke(port) {
				const normalizedPort = positiveInt(port, 0, 65_535);
				const key = storeKey(PORT_STORE_PREFIX, String(normalizedPort));
				const existing = await state.get<SandboxPortHandle>(key);
				if (!existing) return false;
				await state.delete(key);
				return true;
			},
		};

		ctx.provide("filesystem", filesystem);
		ctx.provide("exec", exec);
		ctx.provide(PAREL_SANDBOX_CAPABILITY, sandboxCapability);
		ctx.provide("process", processes);
		ctx.provide("ports", ports);

		// --- Tools ---

		ctx.tool(
			{
				name: "bash",
				description:
					promoteAfterMs > 0
						? `Execute a bash command in the E2B cloud sandbox. A command still running after ` +
							`${Math.round(promoteAfterMs / 1000)}s is promoted to a background process — you get ` +
							`its processId and can follow up with the process tools (tail/list/stop).`
						: "Execute a bash command in the E2B cloud sandbox",
				parameters: {
					type: "object",
					properties: {
						command: { type: "string", description: "The command to run" },
					},
					required: ["command"],
				},
			},
			async (params, toolCtx) => {
				session ??= toolCtx.session;
				const command = params.command as string;
				return withReplacedNote(
					promoteAfterMs > 0
						? runPromotableBash(command, toolCtx.invocationContext)
						: runExecCommand(command, toolCtx.invocationContext).then(renderCommandToolOutput),
				);
			},
		);

		ctx.tool(
			{
				name: "file_read",
				description: "Read a file from the E2B cloud sandbox",
				parameters: {
					type: "object",
					properties: {
						path: { type: "string", description: "Absolute file path to read" },
					},
					required: ["path"],
				},
			},
			async (params, toolCtx) => {
				session ??= toolCtx.session;
				return withReplacedNote(filesystem.readFile(params.path as string));
			},
		);

		ctx.tool(
			{
				name: "file_write",
				description: "Write content to a file in the E2B cloud sandbox",
				parameters: {
					type: "object",
					properties: {
						path: { type: "string", description: "Absolute file path to write" },
						content: { type: "string", description: "Content to write" },
					},
					required: ["path", "content"],
				},
			},
			async (params, toolCtx) => {
				session ??= toolCtx.session;
				return withReplacedNote(
					filesystem
						.writeFile(params.path as string, params.content as string)
						.then(() => "File written successfully"),
				);
			},
		);
	},
});
