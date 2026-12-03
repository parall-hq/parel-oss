import { describe, expect, it, vi } from "vitest";
import {
	createSandboxCapabilityViews,
	type SandboxCapability,
	type SandboxViewStore,
} from "./index.js";

function memoryStore(): SandboxViewStore {
	const map = new Map<string, unknown>();
	return {
		async get<T = unknown>(key: string) {
			return (map.get(key) as T | undefined) ?? null;
		},
		async set(key: string, value: unknown) {
			map.set(key, value);
		},
		async delete(key: string) {
			map.delete(key);
		},
		async list(prefix: string) {
			return [...map.keys()].filter((k) => k.startsWith(prefix));
		},
	};
}

describe("createSandboxCapabilityViews filesystem stat passthrough", () => {
	it("exposes stat and prefers stat over readFile in exists when provider implements stat", async () => {
		const readFile = vi.fn(async () => "content");
		const stat = vi.fn(async (path: string) => ({
			path,
			type: "file" as const,
			size: 1234,
		}));
		const capability: SandboxCapability = {
			provider: "test",
			fs: {
				readFile,
				async writeFile() {},
				async listDir() {
					return [];
				},
				stat,
			},
		};

		const views = createSandboxCapabilityViews(capability, memoryStore());
		expect(typeof views.filesystem.stat).toBe("function");
		await expect(views.filesystem.stat?.("/a.txt")).resolves.toEqual({
			path: "/a.txt",
			type: "file",
			size: 1234,
		});
		await expect(views.filesystem.exists("/a.txt")).resolves.toBe(true);
		expect(readFile).not.toHaveBeenCalled();

		await views.filesystem.readFile("/a.txt", { limit: 65536 });
		expect(readFile).toHaveBeenCalledWith("/a.txt", { limit: 65536 });
	});

	it("omits stat on the view when the provider does not implement it", () => {
		const capability: SandboxCapability = {
			provider: "legacy",
			fs: {
				async readFile() {
					return "ok";
				},
				async writeFile() {},
				async listDir() {
					return [];
				},
			},
		};
		const views = createSandboxCapabilityViews(capability, memoryStore());
		expect(views.filesystem.stat).toBeUndefined();
	});
});
