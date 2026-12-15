import type { InvocationContext } from "@parel/core";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import {
	createSandboxCapabilityViews,
	type SandboxCapability,
	type SandboxProcessStartOptions,
	type SandboxProcessView,
	type SandboxViewStore,
} from "./index.js";

function memoryStore(): SandboxViewStore {
	const data = new Map<string, unknown>();
	return {
		async get<T>(key: string) {
			return data.get(key) as T | undefined;
		},
		async set(key, value) {
			data.set(key, value);
		},
		async delete(key) {
			data.delete(key);
		},
		async list(prefix) {
			return [...data.keys()].filter((key) => key.startsWith(prefix));
		},
	};
}

describe("process start options", () => {
	it("take the invocation context of the tool call that started the process", () => {
		expectTypeOf<SandboxProcessStartOptions["invocation"]>().toEqualTypeOf<
			InvocationContext | undefined
		>();
		expectTypeOf<Parameters<SandboxProcessView["start"]>[1]>().toEqualTypeOf<
			SandboxProcessStartOptions | undefined
		>();
	});

	it("leave the shared process view's launch unchanged when an invocation is passed", async () => {
		const shell = vi.fn(async () => ({ stdout: "4242\n", stderr: "", exitCode: 0 }));
		const capability: SandboxCapability = {
			provider: "test",
			process: { exec: vi.fn(), shell },
		};
		const views = createSandboxCapabilityViews(capability, memoryStore());

		const record = await views.process.start("pnpm dev", {
			cwd: "/workspace",
			invocation: { inputId: "in_1", turnId: "turn_1", context: { CHANNEL_ID: "c_1" } },
		});

		expect(record).toMatchObject({ pid: 4242, cwd: "/workspace", status: "running" });
		expect(shell).toHaveBeenCalledWith(expect.any(String), { cwd: "/workspace" });
	});
});
