import type { ReasoningConfig } from "./session.js";
export interface AgentConfig {
	version: string;
	agent?: AgentIdentity;
	model: ModelConfig;
	plugins: PluginDeclaration[];
	runtime: RuntimeConfig;
}

export interface AgentIdentity {
	name: string;
}

export interface ModelConfig {
	provider: string;
	model: string;
	config?: Record<string, unknown>;
}

export type PluginDeclaration = string | PluginWithConfig | PluginFullForm;

export interface PluginWithConfig {
	[pluginName: string]: Record<string, unknown>;
}

export interface PluginFullForm {
	plugin: string;
	/**
	 * Optional semver range. A runtime may resolve this to an exact version +
	 * integrity at deploy time and freeze it; omitted means "latest at resolution
	 * time". Purely declarative here — `@parel/core` does not resolve it.
	 */
	version?: string;
	/**
	 * Optional deploy-time source. `path` sources are consumed by the CLI, packed
	 * into immutable artifacts, and frozen by the hosted runtime. Runtime sessions
	 * never load from this local path directly.
	 */
	source?: PluginSource;
	config?: Record<string, unknown>;
}

export type PluginSource = { type: "path"; path: string };

export interface RuntimeConfig {
	maxTurns?: number;
	maxSteps?: number;
	/**
	 * Instance-level spend ceiling in USD: once the total cost across ALL
	 * sessions of an agent instance reaches this, new turns are refused until
	 * the budget is raised. Enforced with one-turn lag (cost accrues at turn
	 * finalize). See protocol/agent-config.md.
	 */
	instanceBudgetUsd?: number;
	maxParallelToolCalls?: number;
	toolResultMaxBytes?: number;
	/** Per-tool execution timeout in milliseconds (minimum 1000). */
	toolTimeoutMs?: number;
	durability?: "event-sourced" | "ephemeral";
	/** @deprecated Ignored by the runtime; remove it from configs. */
	checkpointInterval?: number;
	reasoning?: ReasoningConfig;
	/**
	 * How sessions relate to the agent's deployments after creation: "live"
	 * (default) adopts the active deployment's config and frozen plugin lock at
	 * turn boundaries; "pinned" keeps the creation-time snapshot for the
	 * session's whole life. See protocol/agent-config.md.
	 */
	deploymentTracking?: "live" | "pinned";
}

export interface ResolvedPlugin {
	packageName: string;
	config: Record<string, unknown>;
}
