import { definePlugin, type ToolOutput } from "@parel/plugin-sdk";
import { WORKSPACE_CAPABILITY, type WorkspaceCapability } from "@parel/workspace";
import { detectBinaryText, formatBinaryRefusal } from "./binary-guard.js";
import {
	base64RawBytes,
	detectActualMediaType,
	isValidBase64,
	parseImageDimensions,
} from "./image-header.js";
import {
	createSemaphore,
	HARD_MAX_IMAGE_DIMENSION_PX,
	MAX_CONCURRENT_RESIZES,
	MAX_INLINE_IMAGE_BYTES,
	MAX_RESIZE_INPUT_BYTES,
	type OptionalSandboxCapability,
	SOFT_MAX_IMAGE_DIMENSION_PX,
	tryResizeImageInSandbox,
} from "./image-resize.js";

export interface FilesystemFileStat {
	path?: string;
	type?: string;
	size?: number;
	mtimeMs?: number;
}

export interface FilesystemCapability {
	readFile(
		path: string,
		opts?: { encoding?: "utf8" | "base64"; limit?: number; maxChars?: number },
	): Promise<string>;
	writeFile(path: string, content: string): Promise<void>;
	exists?(path: string): Promise<boolean>;
	stat?(path: string): Promise<FilesystemFileStat>;
	listDir(path: string): Promise<string[]>;
}

interface FilesystemToolsConfig {
	maxReadBytes?: number;
}

interface ReadFileParams {
	path?: unknown;
	startLine?: unknown;
	endLine?: unknown;
	maxBytes?: unknown;
}

interface WriteFileParams {
	path?: unknown;
	content?: unknown;
}

interface ListDirParams {
	path?: unknown;
}

const DEFAULT_MAX_READ_BYTES = 64 * 1024;
const MAX_LINE_SLICE_FILE_BYTES = 4 * 1024 * 1024; // 4 MiB
const PAREL_SANDBOX_CAPABILITY = "parel.sandbox";

const NATIVE_IMAGE_MEDIA_TYPES: Record<string, string> = {
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	gif: "image/gif",
	webp: "image/webp",
};

const TRANSCODABLE_IMAGE_MEDIA_TYPES: Record<string, string> = {
	heic: "image/heic",
	heif: "image/heif",
	bmp: "image/bmp",
	tiff: "image/tiff",
	tif: "image/tiff",
};

function fileExtension(relative: string): string {
	const basename = relative.split("/").pop() ?? "";
	const dot = basename.lastIndexOf(".");
	return dot > 0 ? basename.slice(dot + 1).toLowerCase() : "";
}

function byteLength(text: string): number {
	let bytes = 0;
	for (const char of text) {
		const codePoint = char.codePointAt(0) ?? 0;
		if (codePoint <= 0x7f) bytes += 1;
		else if (codePoint <= 0x7ff) bytes += 2;
		else if (codePoint <= 0xffff) bytes += 3;
		else bytes += 4;
	}
	return bytes;
}

function truncateUtf8(text: string, maxBytes: number): string {
	if (maxBytes <= 0) return "";
	let used = 0;
	let result = "";
	for (const char of text) {
		const charBytes = byteLength(char);
		if (used + charBytes > maxBytes) break;
		result += char;
		used += charBytes;
	}
	return result;
}

function boundedPreview(content: string, maxBytes: number, suffix: string): string {
	const suffixBytes = byteLength(suffix);
	if (suffixBytes >= maxBytes) return truncateUtf8(suffix, maxBytes);
	return `${truncateUtf8(content, maxBytes - suffixBytes)}${suffix}`;
}

function relativePath(input: unknown, fallback = "."): string {
	const raw = typeof input === "string" && input.trim() ? input.trim() : fallback;
	if (raw.startsWith("/")) throw new Error("path must be workspace-relative");
	const parts: string[] = [];
	for (const part of raw.split("/")) {
		if (!part || part === ".") continue;
		if (part === "..") {
			if (parts.length === 0) throw new Error("path must stay inside the workspace");
			parts.pop();
			continue;
		}
		parts.push(part);
	}
	return parts.join("/") || ".";
}

function workspacePath(root: string, relative: string): string {
	const normalizedRoot = root.replace(/\/+$/, "");
	return relative === "." ? normalizedRoot : `${normalizedRoot}/${relative}`;
}

function numericParam(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : undefined;
}

function sliceLines(content: string, startLine?: number, endLine?: number): string {
	if (!startLine && !endLine) return content;
	const lines = content.split(/\r?\n/);
	const start = Math.max(1, startLine ?? 1);
	const end = Math.min(lines.length, endLine ?? lines.length);
	if (end < start) return "";
	return lines.slice(start - 1, end).join("\n");
}

function isSizeLimitError(error: unknown): boolean {
	const msg = error instanceof Error ? error.message : String(error);
	return /exceed|too large|size limit|byte limit/i.test(msg);
}

export default definePlugin({
	name: "@parel/filesystem-tools",
	version: "0.1.0",
	provides: { tools: true },
	requires: { capabilities: [WORKSPACE_CAPABILITY, "filesystem"] },

	async setup(ctx) {
		const config = (ctx.config ?? {}) as FilesystemToolsConfig;
		const workspace = ctx.require<WorkspaceCapability>(WORKSPACE_CAPABILITY);
		const filesystem = ctx.require<FilesystemCapability>("filesystem");
		const runWithResizeSlot = createSemaphore(MAX_CONCURRENT_RESIZES);

		const configuredMaxReadBytes =
			typeof config.maxReadBytes === "number" &&
			Number.isFinite(config.maxReadBytes) &&
			config.maxReadBytes > 0
				? Math.floor(config.maxReadBytes)
				: DEFAULT_MAX_READ_BYTES;

		function optionalSandbox(): OptionalSandboxCapability | undefined {
			try {
				return ctx.require<OptionalSandboxCapability>(PAREL_SANDBOX_CAPABILITY);
			} catch {
				return undefined;
			}
		}

		async function safeStat(path: string): Promise<FilesystemFileStat | undefined> {
			if (!filesystem.stat) return undefined;
			try {
				return await filesystem.stat(path);
			} catch {
				return undefined;
			}
		}

		async function resolvePath(input: unknown, fallback = ".") {
			const root = await workspace.root();
			const relative = relativePath(input, fallback);
			return { root, relative, absolute: workspacePath(root, relative) };
		}

		function imageResult(
			relative: string,
			mediaType: string,
			data: string,
			width: number,
			height: number,
			bytes: number,
			resizedFrom?: { width: number; height: number; bytes: number },
		): ToolOutput {
			const content = resizedFrom
				? `[image: ${mediaType}, original ${resizedFrom.width}x${resizedFrom.height} (${resizedFrom.bytes} bytes), resized to ${width}x${height} (${bytes} bytes) — attached]`
				: `[image: ${mediaType}, ${width}x${height}, ${bytes} bytes — attached]`;
			return {
				content,
				media: [{ data, mediaType, width, height }],
				refs: [{ type: "workspace_path", path: relative, mediaType }],
			};
		}

		async function handleImageRead(
			root: string,
			relative: string,
			absolute: string,
			ext: string,
			nativeMediaType: string | undefined,
			transcodableMediaType: string | undefined,
		): Promise<ToolOutput> {
			const stat = await safeStat(absolute);
			if (stat?.size !== undefined && stat.size > MAX_RESIZE_INPUT_BYTES) {
				return {
					content: `Error: image '${relative}' is ${stat.size} bytes, exceeding the ${MAX_RESIZE_INPUT_BYTES}-byte maximum input limit. Resize or crop it in bash before reading.`,
					isError: true,
				};
			}

			const attemptResize = () =>
				tryResizeImageInSandbox({
					sandbox: optionalSandbox(),
					filesystem,
					workspaceRoot: root,
					absolutePath: absolute,
					runWithSlot: runWithResizeSlot,
				});

			// Non-native image formats (HEIC/BMP/TIFF) or files known via stat to exceed 1 MiB
			// go straight to optional sandbox resize/transcode without loading raw bytes into Worker RAM.
			if (
				transcodableMediaType ||
				(stat?.size !== undefined && stat.size > MAX_INLINE_IMAGE_BYTES)
			) {
				const resized = await attemptResize();
				if (resized.ok) {
					return imageResult(
						relative,
						resized.mediaType,
						resized.data,
						resized.width,
						resized.height,
						resized.bytes,
						{ width: resized.origWidth, height: resized.origHeight, bytes: resized.origBytes },
					);
				}
				const detail = resized.detail ? ` (${resized.detail})` : "";
				if (transcodableMediaType) {
					const sizeLabel = stat?.size !== undefined ? `, ${stat.size} bytes` : "";
					return {
						content: `Error: '${relative}' (${transcodableMediaType}${sizeLabel}) is not a natively supported inline image format (png/jpg/gif/webp), and automatic sandbox conversion was unavailable${detail}. Convert it to PNG/JPEG in bash before reading.`,
						isError: true,
					};
				}
				return {
					content: `Error: image '${relative}' is ${stat?.size} bytes, exceeding the ${MAX_INLINE_IMAGE_BYTES}-byte inline media limit, and automatic sandbox resizing was unavailable${detail}. Resize it in bash (<= ${SOFT_MAX_IMAGE_DIMENSION_PX}px and <= 1 MiB) before reading.`,
					isError: true,
				};
			}

			if (!nativeMediaType) {
				return { content: `Error: unsupported image extension '.${ext}'`, isError: true };
			}

			let data: string;
			try {
				data = await filesystem.readFile(absolute, {
					encoding: "base64",
					limit: MAX_INLINE_IMAGE_BYTES,
				});
			} catch (error) {
				if (isSizeLimitError(error)) {
					const resized = await attemptResize();
					if (resized.ok) {
						return imageResult(
							relative,
							resized.mediaType,
							resized.data,
							resized.width,
							resized.height,
							resized.bytes,
							{ width: resized.origWidth, height: resized.origHeight, bytes: resized.origBytes },
						);
					}
					const detail = resized.detail ? ` (${resized.detail})` : "";
					return {
						content: `Error: image '${relative}' exceeds the ${MAX_INLINE_IMAGE_BYTES}-byte inline media limit, and automatic sandbox resizing was unavailable${detail}. Resize it in bash (<= ${SOFT_MAX_IMAGE_DIMENSION_PX}px and <= 1 MiB) before reading.`,
						isError: true,
					};
				}
				throw error;
			}

			if (!isValidBase64(data)) {
				return {
					content:
						"Error: could not read the file as binary — the sandbox provider may not support base64 reads",
					isError: true,
				};
			}

			const rawBytes = base64RawBytes(data);
			const dims = parseImageDimensions(nativeMediaType, data);
			if (!dims) {
				const actual = detectActualMediaType(data);
				if (actual && actual !== nativeMediaType) {
					return {
						content: `Error: '${relative}' has extension '.${ext}' (${nativeMediaType}), but its content is ${actual}. Rename it or inspect it with an appropriate tool.`,
						isError: true,
					};
				}
				return {
					content: `Error: '${relative}' is not a valid ${nativeMediaType} image (header could not be parsed).`,
					isError: true,
				};
			}

			// Fast path: within both byte budget and soft dimension target.
			if (
				rawBytes <= MAX_INLINE_IMAGE_BYTES &&
				dims.width <= SOFT_MAX_IMAGE_DIMENSION_PX &&
				dims.height <= SOFT_MAX_IMAGE_DIMENSION_PX
			) {
				return imageResult(relative, nativeMediaType, data, dims.width, dims.height, rawBytes);
			}

			// Soft optimization target exceeded (>1568px or >1 MiB): try sandbox auto-resize first.
			const resized = await attemptResize();
			if (resized.ok) {
				return imageResult(
					relative,
					resized.mediaType,
					resized.data,
					resized.width,
					resized.height,
					resized.bytes,
					{ width: resized.origWidth, height: resized.origHeight, bytes: resized.origBytes },
				);
			}

			// Decoupled soft vs hard threshold: when no resize tool is available, keep standard
			// screenshots (e.g. 1920x1080 / Retina <= 1 MiB & <= 8000px) working via pass-through.
			if (
				rawBytes <= MAX_INLINE_IMAGE_BYTES &&
				dims.width <= HARD_MAX_IMAGE_DIMENSION_PX &&
				dims.height <= HARD_MAX_IMAGE_DIMENSION_PX
			) {
				return imageResult(relative, nativeMediaType, data, dims.width, dims.height, rawBytes);
			}

			const detail = resized.detail ? ` (${resized.detail})` : "";
			if (rawBytes > MAX_INLINE_IMAGE_BYTES) {
				return {
					content: `Error: image '${relative}' (${dims.width}x${dims.height}, ${rawBytes} bytes) exceeds the ${MAX_INLINE_IMAGE_BYTES}-byte inline media limit, and automatic resizing was unavailable${detail}. Resize it in bash (<= ${SOFT_MAX_IMAGE_DIMENSION_PX}px and <= 1 MiB) before reading.`,
					isError: true,
				};
			}
			return {
				content: `Error: image '${relative}' (${dims.width}x${dims.height}, ${rawBytes} bytes) exceeds the ${HARD_MAX_IMAGE_DIMENSION_PX}px dimension limit, and automatic resizing was unavailable${detail}. Resize it in bash (<= ${SOFT_MAX_IMAGE_DIMENSION_PX}px) before reading.`,
				isError: true,
			};
		}

		ctx.tool(
			{
				name: "workspace_read_file",
				description:
					"Read a file using a workspace-relative path. Text files return their contents (binary files are refused with CLI hints); image files (png/jpg/gif/webp) are attached so you can see them.",
				parameters: {
					type: "object",
					properties: {
						path: { type: "string", description: "Workspace-relative file path." },
						startLine: { type: "number", description: "Optional 1-based start line." },
						endLine: { type: "number", description: "Optional inclusive end line." },
						maxBytes: { type: "number", description: "Optional max bytes returned to the model." },
					},
					required: ["path"],
				},
				scheduling: { defaultMode: "parallel" },
			},
			async (params: ReadFileParams): Promise<ToolOutput> => {
				const { root, relative, absolute } = await resolvePath(params.path);
				const ext = fileExtension(relative);
				const nativeMediaType = NATIVE_IMAGE_MEDIA_TYPES[ext];
				const transcodableMediaType = TRANSCODABLE_IMAGE_MEDIA_TYPES[ext];
				if (nativeMediaType || transcodableMediaType) {
					return handleImageRead(
						root,
						relative,
						absolute,
						ext,
						nativeMediaType,
						transcodableMediaType,
					);
				}

				const startLine = numericParam(params.startLine);
				const endLine = numericParam(params.endLine);
				const hasLineRange = startLine !== undefined || endLine !== undefined;
				const requestedMax = numericParam(params.maxBytes);
				const maxBytes =
					requestedMax === undefined
						? configuredMaxReadBytes
						: Math.max(1, Math.min(requestedMax, configuredMaxReadBytes));

				let knownStat: FilesystemFileStat | undefined;
				if (hasLineRange) {
					knownStat = await safeStat(absolute);
					if (knownStat?.size !== undefined && knownStat.size > MAX_LINE_SLICE_FILE_BYTES) {
						return {
							content: `Error: '${relative}' is ${knownStat.size} bytes, exceeding the ${MAX_LINE_SLICE_FILE_BYTES}-byte limit for line-range reads in workspace_read_file. Use bash (e.g. \`sed -n '${startLine ?? 1},${endLine ?? "$"}p'\` or \`rg -n\`) instead.`,
							isError: true,
						};
					}
				}

				// Request 4 extra raw bytes (one full UTF-8 code point margin) so a streaming
				// provider that drops an incomplete trailing multibyte sequence still leaves
				// > maxBytes whenever the file genuinely exceeds maxBytes.
				const raw = hasLineRange
					? await filesystem.readFile(absolute)
					: await filesystem.readFile(absolute, { limit: maxBytes + 4 });

				const binary = detectBinaryText(raw);
				if (binary) {
					const stat = knownStat ?? (await safeStat(absolute));
					return {
						content: formatBinaryRefusal(relative, binary, stat?.size),
						isError: true,
					};
				}

				const sliced = sliceLines(raw, startLine, endLine);
				const slicedBytes = byteLength(sliced);
				if (slicedBytes <= maxBytes) {
					return {
						content: sliced,
						refs: [{ type: "workspace_path", path: relative, mediaType: "text/plain" }],
						fullContentRef: { type: "workspace_path", path: relative, mediaType: "text/plain" },
					};
				}

				const stat = !hasLineRange ? (knownStat ?? (await safeStat(absolute))) : knownStat;
				const originalByteLength =
					!hasLineRange && stat?.size !== undefined
						? Math.max(slicedBytes, stat.size)
						: slicedBytes;
				return {
					content: boundedPreview(
						sliced,
						maxBytes,
						`\n\n[truncated: file content is ${originalByteLength} bytes; use a smaller range]`,
					),
					refs: [{ type: "workspace_path", path: relative, mediaType: "text/plain" }],
					fullContentRef: { type: "workspace_path", path: relative, mediaType: "text/plain" },
					truncated: true,
					originalByteLength,
				};
			},
			{ scheduling: { defaultMode: "parallel" }, isConcurrencySafe: () => true },
		);

		ctx.tool(
			{
				name: "workspace_list_dir",
				description: "List entries in a workspace-relative directory.",
				parameters: {
					type: "object",
					properties: {
						path: { type: "string", description: "Workspace-relative directory path." },
					},
				},
				scheduling: { defaultMode: "parallel" },
			},
			async (params: ListDirParams): Promise<string> => {
				const { relative, absolute } = await resolvePath(params.path, ".");
				const entries = await filesystem.listDir(absolute);
				return JSON.stringify({ path: relative, entries }, null, 2);
			},
			{ scheduling: { defaultMode: "parallel" }, isConcurrencySafe: () => true },
		);

		ctx.tool(
			{
				name: "workspace_write_file",
				description: "Write a UTF-8 text file using a workspace-relative path.",
				parameters: {
					type: "object",
					properties: {
						path: { type: "string", description: "Workspace-relative file path." },
						content: { type: "string", description: "File content to write." },
					},
					required: ["path", "content"],
				},
				scheduling: { defaultMode: "exclusive" },
			},
			async (params: WriteFileParams): Promise<string> => {
				if (typeof params.content !== "string") return "Error: content must be a string.";
				const { relative, absolute } = await resolvePath(params.path);
				await filesystem.writeFile(absolute, params.content);
				return `Wrote ${byteLength(params.content)} bytes to ${relative}.`;
			},
		);
	},
});
