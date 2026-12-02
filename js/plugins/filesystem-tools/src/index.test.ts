import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { PluginContext, ToolDefinition, ToolHandler, ToolOutput } from "@parel/plugin-sdk";
import { WORKSPACE_CAPABILITY, type WorkspaceCapability } from "@parel/workspace";
import { describe, expect, it } from "vitest";
import { detectBinaryText } from "./binary-guard.js";
import { parseImageDimensions } from "./image-header.js";
import {
	buildSandboxResizeCommand,
	createSemaphore,
	type OptionalSandboxCapability,
} from "./image-resize.js";
import type { FilesystemCapability, FilesystemFileStat } from "./index.js";
import filesystemToolsPlugin from "./index.js";

const execFileAsync = promisify(execFile);

function toBase64(bytes: number[] | Uint8Array): string {
	const arr = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
	let bin = "";
	for (let i = 0; i < arr.length; i += 4096) {
		bin += String.fromCharCode(...arr.subarray(i, i + 4096));
	}
	return btoa(bin);
}

function makePngBase64(width: number, height: number, extraBytes = 0): string {
	const bytes = new Uint8Array(24 + extraBytes);
	bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
	bytes.set([0x00, 0x00, 0x00, 0x0d], 8);
	bytes.set([0x49, 0x48, 0x44, 0x52], 12);
	const view = new DataView(bytes.buffer);
	view.setUint32(16, width >>> 0, false);
	view.setUint32(20, height >>> 0, false);
	return toBase64(bytes);
}

function makeJpegWithExifThumbnailBase64(width: number, height: number, iccPadding = 0): string {
	const seg = (marker: number, payload: number[] | Uint8Array): number[] => {
		const len = payload.length + 2;
		return [0xff, marker, (len >> 8) & 0xff, len & 0xff, ...payload];
	};
	const sof = (w: number, h: number) => [
		8,
		(h >> 8) & 0xff,
		h & 0xff,
		(w >> 8) & 0xff,
		w & 0xff,
		3,
	];
	const thumb = [0xff, 0xd8, ...seg(0xc0, sof(160, 120)), 0xff, 0xd9];
	const bytes: number[] = [0xff, 0xd8, ...seg(0xe1, [0x45, 0x78, 0x69, 0x66, 0, 0, ...thumb])];
	for (let rem = iccPadding; rem > 0; rem -= 50_000) {
		const chunk = new Uint8Array(Math.min(50_000, rem)).fill(0x41);
		bytes.push(...seg(0xe2, chunk));
	}
	bytes.push(...seg(0xc2, sof(width, height)), 0xff, 0xd9);
	return toBase64(bytes);
}

interface Harness {
	ctx: PluginContext;
	tools: Map<string, { def: ToolDefinition; handler: ToolHandler }>;
	files: Map<string, string>;
	readCalls: Array<{
		path: string;
		opts?: { encoding?: "utf8" | "base64"; limit?: number; maxChars?: number };
	}>;
}

function makeHarness(opts: {
	root?: string;
	files?: Record<string, string>;
	stats?: Record<string, FilesystemFileStat>;
	config?: Record<string, unknown>;
	sandbox?: OptionalSandboxCapability;
	honorLimit?: boolean;
}) {
	const root = opts.root ?? "/workspace/repo";
	const files = new Map(Object.entries(opts.files ?? {}));
	const stats = opts.stats ? new Map(Object.entries(opts.stats)) : undefined;
	const tools = new Map<string, { def: ToolDefinition; handler: ToolHandler }>();
	const readCalls: Harness["readCalls"] = [];

	const workspace: WorkspaceCapability = {
		async current() {
			return {
				id: "ws_1",
				identity: {},
				metadata: { root },
				root,
			};
		},
		async materialize() {
			return { root };
		},
		async root() {
			return root;
		},
		async export() {
			throw new Error("not implemented");
		},
		async metadata() {
			return { root };
		},
	};

	const filesystem: FilesystemCapability = {
		async readFile(path, readOpts) {
			readCalls.push({ path, opts: readOpts });
			const value = files.get(path);
			if (value === undefined) throw new Error(`missing file: ${path}`);
			if (opts.honorLimit && readOpts?.limit && readOpts.encoding !== "base64") {
				return value.slice(0, readOpts.limit);
			}
			return value;
		},
		async writeFile(path, content) {
			files.set(path, content);
		},
		...(stats
			? {
					async stat(path: string) {
						const found = stats.get(path);
						if (!found) throw new Error(`missing stat: ${path}`);
						return found;
					},
				}
			: {}),
		async listDir(path) {
			const prefix = path.endsWith("/") ? path : `${path}/`;
			const entries = new Set<string>();
			for (const file of files.keys()) {
				if (!file.startsWith(prefix)) continue;
				const rest = file.slice(prefix.length);
				const [entry] = rest.split("/");
				if (entry) entries.add(entry);
			}
			return [...entries].sort();
		},
	};

	const ctx = {
		config: opts.config ?? {},
		store: {} as PluginContext["store"],
		inputs: {} as PluginContext["inputs"],
		model: {} as PluginContext["model"],
		log: { debug() {}, info() {}, warn() {}, error() {} },
		require<T>(name: string): T {
			if (name === WORKSPACE_CAPABILITY) return workspace as T;
			if (name === "filesystem") return filesystem as T;
			if (name === "parel.sandbox" && opts.sandbox) return opts.sandbox as T;
			throw new Error(`capability not provided: ${name}`);
		},
		tool(def: ToolDefinition, handler: ToolHandler) {
			tools.set(def.name, { def, handler });
		},
		provide() {},
		hook() {},
		interrupt() {},
	} as unknown as PluginContext;

	return { ctx, tools, files, readCalls } satisfies Harness;
}

describe("@parel/filesystem-tools", () => {
	it("reads workspace-relative files with refs and optional line ranges", async () => {
		const h = makeHarness({
			files: { "/workspace/repo/src/app.ts": "one\ntwo\nthree\nfour" },
		});
		await filesystemToolsPlugin.setup(h.ctx);

		const read = h.tools.get("workspace_read_file");
		expect(read).toBeDefined();
		const result = await read?.handler(
			{ path: "src/app.ts", startLine: 2, endLine: 3 },
			{} as never,
		);

		expect(result).toMatchObject({
			content: "two\nthree",
			fullContentRef: { type: "workspace_path", path: "src/app.ts" },
			refs: [{ type: "workspace_path", path: "src/app.ts" }],
		});
		expect(read?.def.scheduling?.defaultMode).toBe("parallel");
	});

	it("truncates large reads, clamps maxBytes, and preserves true disk size when stat is available", async () => {
		const h = makeHarness({
			config: { maxReadBytes: 80 },
			files: { "/workspace/repo/large.txt": "x".repeat(500) },
		});
		await filesystemToolsPlugin.setup(h.ctx);

		// Model requests 10_000_000 bytes; must be clamped to configured cap (80).
		const result = await h.tools
			.get("workspace_read_file")
			?.handler({ path: "large.txt", maxBytes: 10_000_000 }, {} as never);

		expect(result).toMatchObject({
			truncated: true,
			originalByteLength: 500,
			fullContentRef: { type: "workspace_path", path: "large.txt" },
		});
		expect(h.readCalls[0]?.opts).toEqual({ limit: 81 });
		const content = typeof result === "string" ? result : (result?.content ?? "");
		expect(new TextEncoder().encode(content).byteLength).toBeLessThanOrEqual(80);
	});

	it("guards >4 MiB line-range reads with stat instead of reading the whole file", async () => {
		const h = makeHarness({
			files: { "/workspace/repo/huge.log": "line1\nline2" },
			stats: {
				"/workspace/repo/huge.log": {
					path: "/workspace/repo/huge.log",
					type: "file",
					size: 6 * 1024 * 1024,
				},
			},
		});
		await filesystemToolsPlugin.setup(h.ctx);

		const res = (await h.tools
			.get("workspace_read_file")
			?.handler({ path: "huge.log", startLine: 100, endLine: 120 }, {} as never)) as ToolOutput;
		expect(res.isError).toBe(true);
		expect(res.content).toContain("sed -n");
		expect(h.readCalls).toHaveLength(0);
	});

	it("refuses binary files and high-ratio non-UTF-8 text while allowing normal UTF-8 and low-ratio Latin-1", async () => {
		const h = makeHarness({
			files: {
				"/workspace/repo/doc.pdf": "%PDF-1.4\n1 0 obj <<>> endobj",
				"/workspace/repo/app.elf": "\x7fELF\x02\x01\x01\x00binary",
				"/workspace/repo/no_ext_png": "\uFFFDPNG\r\n\x1a\n\x00\x00\x00\rIHDR",
				"/workspace/repo/legacy.csv": `${"\uFFFD".repeat(50)}abc`,
				"/workspace/repo/french.txt":
					"Caf\uFFFD cr\uFFFDme and croissant with plenty of normal ASCII text around it.",
				"/workspace/repo/gif-doc.md": "GIF89a is an old image format described in plain markdown.",
			},
			stats: {
				"/workspace/repo/doc.pdf": { size: 102400 },
			},
		});
		await filesystemToolsPlugin.setup(h.ctx);
		const read = (path: string) =>
			h.tools.get("workspace_read_file")?.handler({ path }, {} as never) as Promise<ToolOutput>;

		const pdf = await read("doc.pdf");
		expect(pdf.isError).toBe(true);
		expect(pdf.content).toContain("application/pdf");
		expect(pdf.content).toContain("102400 bytes");
		expect(pdf.content).toContain("pdftotext");

		const elf = await read("app.elf");
		expect(elf.isError).toBe(true);
		expect(elf.content).toContain("application/x-elf");

		const noExtPng = await read("no_ext_png");
		expect(noExtPng.isError).toBe(true);
		expect(noExtPng.content).toContain("image/png");
		expect(noExtPng.content).toContain(".png");

		const legacy = await read("legacy.csv");
		expect(legacy.isError).toBe(true);
		expect(legacy.content).toContain("non-UTF-8");
		expect(legacy.content).toContain("file -i");
		expect(legacy.content).toContain("iconv");

		// Low replacement ratio (<10%, no NUL, no C0) passes through as readable text.
		const french = await read("french.txt");
		expect(french.isError).toBeUndefined();
		expect(french.content).toContain("croissant");

		// Markdown mentioning "GIF89a" must not be falsely flagged as a GIF binary.
		const gifDoc = await read("gif-doc.md");
		expect(gifDoc.isError).toBeUndefined();
		expect(gifDoc.content).toContain("GIF89a");
	});

	it("separates soft 1568px optimize threshold from hard 8000px/1MiB fail-closed threshold when no sandbox is present", async () => {
		const smallPng = makePngBase64(800, 600);
		const hdScreenshot = makePngBase64(1920, 1080); // >1568px, <=8000px, <=1 MiB
		const highResSmall = makePngBase64(9000, 9000); // >8000px, <=1 MiB
		const pdfAsPng = toBase64(Array.from("%PDF-1.4\n", (c) => c.charCodeAt(0)));
		const heicBytes = makePngBase64(100, 100);

		const h = makeHarness({
			files: {
				"/workspace/repo/small.png": smallPng,
				"/workspace/repo/hd.png": hdScreenshot,
				"/workspace/repo/highres.png": highResSmall,
				"/workspace/repo/fake.png": pdfAsPng,
				"/workspace/repo/photo.heic": heicBytes,
				"/workspace/repo/giant.png": smallPng,
			},
			stats: {
				"/workspace/repo/small.png": { size: 24 },
				"/workspace/repo/hd.png": { size: 24 },
				"/workspace/repo/highres.png": { size: 24 },
				"/workspace/repo/fake.png": { size: 9 },
				"/workspace/repo/photo.heic": { size: 24 },
				"/workspace/repo/giant.png": { size: 60 * 1024 * 1024 },
			},
		});
		await filesystemToolsPlugin.setup(h.ctx);
		const read = (path: string) =>
			h.tools.get("workspace_read_file")?.handler({ path }, {} as never) as Promise<ToolOutput>;

		// Fast path <= 1568px
		const rSmall = await read("small.png");
		expect(rSmall.isError).toBeUndefined();
		expect(rSmall.media?.[0]).toMatchObject({ mediaType: "image/png", width: 800, height: 600 });

		// 1920x1080 <= 1 MiB passes through without regression when resize tools are absent
		const rHd = await read("hd.png");
		expect(rHd.isError).toBeUndefined();
		expect(rHd.media?.[0]).toMatchObject({ mediaType: "image/png", width: 1920, height: 1080 });

		// 9000x9000 fails closed with real dimensions
		const rHighRes = await read("highres.png");
		expect(rHighRes.isError).toBe(true);
		expect(rHighRes.content).toContain("9000x9000");
		expect(rHighRes.content).toContain("8000px");

		// Fake .png holding PDF reports actual format rather than blaming base64 support
		const rFake = await read("fake.png");
		expect(rFake.isError).toBe(true);
		expect(rFake.content).toContain("application/pdf");
		expect(rFake.content).not.toContain("may not support base64");

		// HEIC without sandbox converter fails closed cleanly
		const rHeic = await read("photo.heic");
		expect(rHeic.isError).toBe(true);
		expect(rHeic.content).toContain("image/heic");

		// >50 MiB rejected via stat before reading or resizing
		const rGiant = await read("giant.png");
		expect(rGiant.isError).toBe(true);
		expect(rGiant.content).toContain("maximum input limit");
	});

	it("auto-resizes oversized images via optional parel.sandbox using temp file + bounded base64 read and cleans up", async () => {
		const resizedPng = makePngBase64(1568, 1568);
		const removed: string[] = [];
		const shellCalls: string[] = [];
		const sandbox: OptionalSandboxCapability = {
			fs: {
				async remove(path) {
					removed.push(path);
				},
			},
			process: {
				async shell(command) {
					shellCalls.push(command);
					return {
						exitCode: 0,
						stderr: "",
						stdout: JSON.stringify({
							ok: true,
							tmpDir: "/tmp/parel-img-abc123",
							outPath: "/tmp/parel-img-abc123/out.png",
							mediaType: "image/png",
							origWidth: 9000,
							origHeight: 9000,
							origBytes: 105028,
							width: 1568,
							height: 1568,
							bytes: 24,
						}),
					};
				},
			},
		};

		const h = makeHarness({
			files: {
				"/workspace/repo/big.png": makePngBase64(9000, 9000),
				"/tmp/parel-img-abc123/out.png": resizedPng,
			},
			stats: {
				"/workspace/repo/big.png": { size: 105028 },
			},
			sandbox,
		});
		await filesystemToolsPlugin.setup(h.ctx);

		const res = (await h.tools
			.get("workspace_read_file")
			?.handler({ path: "big.png" }, {} as never)) as ToolOutput;

		expect(res.isError).toBeUndefined();
		expect(res.content).toContain("original 9000x9000 (105028 bytes), resized to 1568x1568");
		expect(res.media?.[0]).toMatchObject({
			mediaType: "image/png",
			data: resizedPng,
			width: 1568,
			height: 1568,
		});
		expect(shellCalls).toHaveLength(1);
		expect(removed).toEqual(["/tmp/parel-img-abc123"]);
	});

	it("parses JPEG with embedded EXIF thumbnail and >64 KiB ICC profile accurately", () => {
		const jpeg = makeJpegWithExifThumbnailBase64(3200, 2400, 120_000);
		expect(parseImageDimensions("image/jpeg", jpeg)).toEqual({ width: 3200, height: 2400 });
	});

	it("detects binary NUL bytes appearing after the first 8 KiB head", () => {
		const textHeadThenBinary = `${"a".repeat(9000)}\x00binary-tail`;
		expect(detectBinaryText(textHeadThenBinary)?.kind).toBe("binary");
	});

	it("bounds concurrent resize jobs via semaphore", async () => {
		const runWithSlot = createSemaphore(2);
		let active = 0;
		let peak = 0;
		await Promise.all(
			Array.from({ length: 6 }, () =>
				runWithSlot(async () => {
					active++;
					peak = Math.max(peak, active);
					await new Promise((r) => setTimeout(r, 10));
					active--;
				}),
			),
		);
		expect(peak).toBeLessThanOrEqual(2);
	});

	it("runs the sandbox resize command end-to-end when Pillow or ImageMagick is locally installed", async () => {
		const workDir = mkdtempSync(join(tmpdir(), "parel-ft-ws-"));
		const outsideDir = mkdtempSync(join(tmpdir(), "parel-ft-out-"));
		try {
			// Always verify workspace containment rejects paths outside workspaceRoot.
			const outsideFile = join(outsideDir, "secret.png");
			writeFileSync(outsideFile, "not allowed");
			const escapeCmd = buildSandboxResizeCommand(workDir, outsideFile);
			const escapeRes = await execFileAsync("sh", ["-c", escapeCmd]);
			const escapeJson = JSON.parse(escapeRes.stdout.trim());
			expect(escapeJson.ok).toBe(false);
			expect(["failed", "no_tool"]).toContain(escapeJson.reason);

			// If Pillow is installed on this host, exercise real resizing on a 4000x3000 RGBA image
			// with a macOS-style colon filename.
			const hasPil = await execFileAsync("python3", ["-c", "import PIL"])
				.then(() => true)
				.catch(() => false);
			if (!hasPil) return;

			const colonFile = join(workDir, "Screenshot 10:30:00.png");
			await execFileAsync("python3", [
				"-c",
				"from PIL import Image; import sys; Image.new('RGBA', (4000, 3000), (20, 120, 220, 128)).save(sys.argv[1])",
				colonFile,
			]);

			const resizeCmd = buildSandboxResizeCommand(workDir, colonFile);
			const resizeRes = await execFileAsync("sh", ["-c", resizeCmd]);
			const out = JSON.parse(resizeRes.stdout.trim()) as {
				ok: boolean;
				tmpDir: string;
				outPath: string;
				mediaType: string;
				origWidth: number;
				origHeight: number;
				width: number;
				height: number;
				bytes: number;
			};
			expect(out.ok).toBe(true);
			expect(out.origWidth).toBe(4000);
			expect(out.origHeight).toBe(3000);
			expect(out.width).toBeLessThanOrEqual(1568);
			expect(out.height).toBeLessThanOrEqual(1568);
			expect(out.bytes).toBeLessThanOrEqual(1_048_576);
			expect(existsSync(out.outPath)).toBe(true);

			const b64 = readFileSync(out.outPath).toString("base64");
			expect(parseImageDimensions(out.mediaType, b64)).toEqual({
				width: out.width,
				height: out.height,
			});
			rmSync(out.tmpDir, { recursive: true, force: true });
		} finally {
			rmSync(workDir, { recursive: true, force: true });
			rmSync(outsideDir, { recursive: true, force: true });
		}
	});

	it("lists and writes inside the workspace", async () => {
		const h = makeHarness({
			files: { "/workspace/repo/src/app.ts": "hello" },
		});
		await filesystemToolsPlugin.setup(h.ctx);

		const list = await h.tools.get("workspace_list_dir")?.handler({ path: "src" }, {} as never);
		expect(JSON.parse(String(list))).toEqual({ path: "src", entries: ["app.ts"] });

		const write = await h.tools
			.get("workspace_write_file")
			?.handler({ path: "src/new.ts", content: "new content" }, {} as never);
		expect(write).toBe("Wrote 11 bytes to src/new.ts.");
		expect(h.files.get("/workspace/repo/src/new.ts")).toBe("new content");
	});

	it("rejects absolute or escaping paths", async () => {
		const h = makeHarness({
			files: { "/workspace/repo/src/app.ts": "hello" },
		});
		await filesystemToolsPlugin.setup(h.ctx);

		await expect(
			h.tools.get("workspace_read_file")?.handler({ path: "/etc/passwd" }, {} as never),
		).rejects.toThrow("workspace-relative");
		await expect(
			h.tools.get("workspace_read_file")?.handler({ path: "../secret.txt" }, {} as never),
		).rejects.toThrow("inside the workspace");
	});
});
