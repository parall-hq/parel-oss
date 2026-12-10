import type {
	InputQueue,
	Message,
	ModelCallParams,
	ModelResponse,
	SessionState,
	SessionStore,
	ToolCall,
	ToolDefinition,
	ToolHandler,
	ToolRegistrationOptions,
	ToolResult,
} from "./session.js";

export const LifecycleEvent = {
	SessionStart: "session:start",
	SessionResume: "session:resume",
	SessionSuspend: "session:suspend",
	SessionEnd: "session:end",
	SessionStop: "session:stop",

	TurnStart: "turn:start",
	TurnEnd: "turn:end",

	StepStart: "step:start",
	ContextBuild: "context:build",
	ModelBefore: "model:before",
	ModelAfter: "model:after",
	ToolBefore: "tool:before",
	ToolAfter: "tool:after",
	StepEnd: "step:end",

	Checkpoint: "checkpoint",
	Error: "error",
} as const;

export type LifecycleEventType = (typeof LifecycleEvent)[keyof typeof LifecycleEvent];

export const HookPriority = {
	Early: 0,
	Security: 10,
	Normal: 100,
	Late: 200,
	Logging: 250,
} as const;

// --- Hook Tool Operations (dynamic registration in hooks) ---

export interface HookToolOps {
	register(
		definition: ToolDefinition,
		handler: ToolHandler,
		options?: ToolRegistrationOptions,
	): void;
	unregister(name: string): void;
}

// --- Event Map: per-event context and mutation types ---

// biome-ignore lint/complexity/noBannedTypes: empty ctx for events with no extra data
type EmptyCtx = {};

export interface HookEventMap {
	"session:start": { ctx: EmptyCtx; mut: never };
	"session:resume": { ctx: EmptyCtx; mut: never };
	"session:suspend": { ctx: EmptyCtx; mut: never };
	"session:end": { ctx: EmptyCtx; mut: never };
	/**
	 * Someone asked the session to stop everything it is doing. The host has
	 * already cut off the turn in flight; a plugin stops the work it started
	 * outside that turn's call stack (background processes, promoted commands).
	 * The session lives on and keeps its context — this is not `session:end`.
	 * Best-effort and time-bounded: the host may dispatch it on a different
	 * plugin runtime than the one that started the work, so find that work
	 * through durable records (store / instance store), never in-memory handles.
	 */
	"session:stop": { ctx: { reason: string }; mut: never };
	"turn:start": { ctx: EmptyCtx; mut: never };
	"turn:end": { ctx: EmptyCtx; mut: never };
	"step:start": { ctx: EmptyCtx; mut: never };
	"context:build": {
		ctx: {
			system: string;
			/**
			 * The context being built: the step's RECENT history (the host's window —
			 * by default the newest 8 MiB of the transcript), not the whole
			 * transcript, plus whatever earlier hooks of this event set.
			 *
			 * @deprecated Read history through `hookCtx.transcript.read(range)`
			 * (unranged = the whole path). Hosts record which plugins still read this
			 * field; returning `mutations.messages` to shape the model's context is
			 * unchanged.
			 */
			messages: Message[];
		};
		mut: { system?: string; messages?: Message[] };
	};
	"model:before": {
		ctx: { modelParams: ModelCallParams };
		mut: { modelParams?: ModelCallParams };
	};
	"model:after": {
		ctx: { modelResponse: ModelResponse };
		mut: never;
	};
	"tool:before": {
		ctx: { toolCall: ToolCall };
		mut: { toolCall?: ToolCall };
	};
	"tool:after": {
		ctx: { toolCall: ToolCall; toolResult: ToolResult };
		mut: { toolResult?: ToolResult };
	};
	"step:end": { ctx: EmptyCtx; mut: never };
	checkpoint: { ctx: EmptyCtx; mut: never };
	error: { ctx: { error: Error }; mut: never };
}

// --- Typed HookContext ---

/** Inclusive path-coordinate range for a transcript read; every field optional. */
export interface TranscriptReadRange {
	fromSeq?: number;
	toSeq?: number;
	limit?: number;
	/** Read from seq 1 even when `workingFromSeq` is > 1. */
	full?: boolean;
}

/** Outcome of updating a session's `workingFromSeq` working-set boundary. */
export interface WorkingFromResult {
	/** Path coordinate at which the mark was appended. */
	atSeq: number;
	/** Effective inclusive starting coordinate of the default working set. */
	workingFromSeq: number;
}

/**
 * Handle over the session's append-only transcript path, delivered on hook and
 * command contexts as `transcript`. The host owns the rows (and where they
 * live); history is strictly append-only and never deleted.
 *
 * `workingFromSeq` (default `1`) is the inclusive coordinate where the default
 * working set starts: nodes below it remain permanently in the transcript and
 * are still readable with `read({ full: true })` or an explicit `fromSeq`, but
 * are excluded from default step projection and unranged `read()`.
 *
 * `generation` moves only when the live tail was rewritten or `workingFromSeq`
 * changed (never on ordinary appends), so a caching plugin knows when to drop
 * its copy.
 */
export interface TranscriptReader {
	read(range?: TranscriptReadRange): Promise<Message[]>;
	readonly generation: number;
	/** Inclusive path coordinate where the default working set starts (default `1`). */
	readonly workingFromSeq?: number;
	/**
	 * Set the default working-set start coordinate (`1 <= fromSeq <= headSeq + 1`).
	 * Allowed only at turn boundaries (`turn:start`, `turn:end`) and slash
	 * commands; rejects coordinates landing on an orphaned `tool` message.
	 */
	setWorkingFromSeq?(fromSeq: number): Promise<WorkingFromResult>;
}

/**
 * Turn-scoped facts the host attaches to every hook context of a step: which
 * turn/step the hook runs in, which inputs the turn has consumed so far, and
 * which of them were absorbed at THIS step boundary (a message delivered into
 * the turn in flight). Observation only — it never changes dispatch. `step:start`
 * is therefore the hook that fires right after something was absorbed.
 */
export interface HookTurnInfo {
	turnId: string;
	/** The step this hook runs in (1 on turn:start). */
	stepNumber?: number;
	/** Input ids consumed by this turn so far (turn-start inputs, then absorbed ones), in consumption order. */
	inputIds: string[];
	/** Inputs absorbed at this step boundary; empty otherwise. */
	absorbed: { inputId: string; messageId: string }[];
}

interface HookContextBase {
	session: Readonly<SessionState>;
	store: SessionStore;
	inputs: InputQueue;
	tools: HookToolOps;
	/**
	 * Transcript read handle (see {@link TranscriptReader}). Present on hosts that
	 * serve the transcript reader; absent on older hosts — a lazy plugin must
	 * degrade honestly when it is missing.
	 */
	transcript?: TranscriptReader;
	/**
	 * Turn block (see {@link HookTurnInfo}). Present on hosts that attach it;
	 * absent on older hosts and outside a turn.
	 */
	turn?: HookTurnInfo;
	// NOTE: per-turn invocation context on hook contexts (for policy/channel plugins)
	// lands in P1, together with host-side per-hook gated delivery — not exposed here
	// until that path is wired. Design: docs/invocation-context.md §10.
}

export type HookContext<E extends LifecycleEventType> = { event: E } & HookContextBase &
	HookEventMap[E]["ctx"];

// --- Typed HookResult ---

type HookActionCommon =
	| { action: "continue" }
	| { action: "skip" }
	| { action: "block"; reason: string }
	| { action: "suspend"; reason: string }
	| { action: "stop"; reason: string };

export type HookResult<E extends LifecycleEventType> = HookEventMap[E]["mut"] extends never
	? HookActionCommon
	: HookActionCommon | { action: "continue"; mutations: HookEventMap[E]["mut"] };

// --- Typed HookHandler ---

export type HookHandler<E extends LifecycleEventType> = (
	ctx: HookContext<E>,
	// biome-ignore lint/suspicious/noConfusingVoidType: async hooks may intentionally return no result
) => Promise<HookResult<E> | void>;

export interface HookOptions {
	priority?: number;
}
