// Zero-dependency, platform-neutral image magic & pixel dimension parser for
// workspace_read_file. Uses pure base64 decoding (no atob/Buffer dependency).

export interface ImageDimensions {
	width: number;
	height: number;
}

const B64_LOOKUP = new Int16Array(128).fill(-1);
{
	const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
	for (let i = 0; i < alphabet.length; i++) {
		B64_LOOKUP[alphabet.charCodeAt(i)] = i;
	}
}

const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const FAST_JPEG_SCAN_BYTES = 64 * 1024;
const MAX_JPEG_SCAN_BYTES = 2 * 1024 * 1024;

export function isValidBase64(data: string): boolean {
	return data.length > 0 && data.length % 4 === 0 && BASE64_RE.test(data);
}

export function base64RawBytes(data: string): number {
	if (data.length === 0) return 0;
	const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
	return Math.floor((data.length * 3) / 4) - padding;
}

/** Decode at most `maxBytes` raw bytes from standard base64 without atob/Buffer. */
export function decodeBase64Prefix(data: string, maxBytes: number): Uint8Array | null {
	if (data.length < 4 || maxBytes <= 0) return null;
	const targetLen = Math.min(base64RawBytes(data), maxBytes);
	if (targetLen <= 0) return null;
	const out = new Uint8Array(targetLen);
	let outPos = 0;
	for (let i = 0; i + 3 < data.length && outPos < targetLen; i += 4) {
		const c0 = data.charCodeAt(i);
		const c1 = data.charCodeAt(i + 1);
		const c2 = data.charCodeAt(i + 2);
		const c3 = data.charCodeAt(i + 3);
		const n0 = c0 < 128 ? B64_LOOKUP[c0] : -1;
		const n1 = c1 < 128 ? B64_LOOKUP[c1] : -1;
		const n2 = c2 === 61 ? -2 : c2 < 128 ? B64_LOOKUP[c2] : -1;
		const n3 = c3 === 61 ? -2 : c3 < 128 ? B64_LOOKUP[c3] : -1;
		if (n0 < 0 || n1 < 0 || n2 === -1 || n3 === -1) return null;
		out[outPos++] = (n0 << 2) | (n1 >> 4);
		if (n2 >= 0 && outPos < targetLen) {
			out[outPos++] = ((n1 & 0x0f) << 4) | (n2 >> 2);
		}
		if (n2 >= 0 && n3 >= 0 && outPos < targetLen) {
			out[outPos++] = ((n2 & 0x03) << 6) | n3;
		}
	}
	return outPos === targetLen ? out : out.subarray(0, outPos);
}

function u16be(bytes: Uint8Array, offset: number): number {
	return (bytes[offset] << 8) | bytes[offset + 1];
}

function u16le(bytes: Uint8Array, offset: number): number {
	return bytes[offset] | (bytes[offset + 1] << 8);
}

function u32be(bytes: Uint8Array, offset: number): number {
	return (
		((bytes[offset] << 24) |
			(bytes[offset + 1] << 16) |
			(bytes[offset + 2] << 8) |
			bytes[offset + 3]) >>>
		0
	);
}

function matchesBytes(bytes: Uint8Array, offset: number, sig: readonly number[]): boolean {
	if (bytes.length < offset + sig.length) return false;
	for (let i = 0; i < sig.length; i++) {
		if (bytes[offset + i] !== sig[i]) return false;
	}
	return true;
}

/** Identify actual format from base64 magic bytes for clear mismatch diagnostics. */
export function detectActualMediaType(base64Data: string): string | null {
	const head = decodeBase64Prefix(base64Data, 32);
	if (!head || head.length < 4) return null;
	if (matchesBytes(head, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
	if (matchesBytes(head, 0, [0xff, 0xd8, 0xff])) return "image/jpeg";
	if (
		matchesBytes(head, 0, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) ||
		matchesBytes(head, 0, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])
	) {
		return "image/gif";
	}
	if (
		matchesBytes(head, 0, [0x52, 0x49, 0x46, 0x46]) &&
		matchesBytes(head, 8, [0x57, 0x45, 0x42, 0x50])
	) {
		return "image/webp";
	}
	if (
		matchesBytes(head, 0, [0x49, 0x49, 0x2a, 0x00]) ||
		matchesBytes(head, 0, [0x4d, 0x4d, 0x00, 0x2a])
	) {
		return "image/tiff";
	}
	if (head.length >= 18 && head[0] === 0x42 && head[1] === 0x4d) {
		const dibSize = head[14] | (head[15] << 8) | (head[16] << 16) | (head[17] << 24);
		if (
			dibSize === 12 ||
			dibSize === 40 ||
			dibSize === 52 ||
			dibSize === 56 ||
			dibSize === 108 ||
			dibSize === 124
		) {
			return "image/bmp";
		}
	}
	if (head.length >= 12 && matchesBytes(head, 4, [0x66, 0x74, 0x79, 0x70])) {
		const boxSize = u32be(head, 0);
		if (boxSize >= 12 && boxSize <= 4096 && boxSize % 4 === 0) {
			const brand = String.fromCharCode(head[8], head[9], head[10], head[11]).toLowerCase();
			if (brand === "avif") return "image/avif";
			if (brand === "heic" || brand === "heix" || brand === "mif1" || brand === "msf1") {
				return "image/heic";
			}
			return "video/mp4";
		}
	}
	if (matchesBytes(head, 0, [0x25, 0x50, 0x44, 0x46, 0x2d])) return "application/pdf";
	if (matchesBytes(head, 0, [0x50, 0x4b, 0x03, 0x04])) return "application/zip";
	if (matchesBytes(head, 0, [0x7f, 0x45, 0x4c, 0x46])) return "application/x-elf";
	return null;
}

function parsePng(bytes: Uint8Array): ImageDimensions | null {
	if (bytes.length < 24) return null;
	if (!matchesBytes(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return null;
	if (u32be(bytes, 8) !== 13) return null;
	if (!matchesBytes(bytes, 12, [0x49, 0x48, 0x44, 0x52])) return null;
	const width = u32be(bytes, 16);
	const height = u32be(bytes, 20);
	if (width === 0 || height === 0) return null;
	return { width, height };
}

function parseGif(bytes: Uint8Array): ImageDimensions | null {
	if (bytes.length < 10) return null;
	const is87a = matchesBytes(bytes, 0, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]);
	const is89a = matchesBytes(bytes, 0, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
	if (!is87a && !is89a) return null;
	const width = u16le(bytes, 6);
	const height = u16le(bytes, 8);
	if (width === 0 || height === 0) return null;
	return { width, height };
}

function parseWebp(bytes: Uint8Array): ImageDimensions | null {
	if (bytes.length < 25) return null;
	if (!matchesBytes(bytes, 0, [0x52, 0x49, 0x46, 0x46])) return null;
	if (!matchesBytes(bytes, 8, [0x57, 0x45, 0x42, 0x50])) return null;

	if (matchesBytes(bytes, 12, [0x56, 0x50, 0x38, 0x20])) {
		if (bytes.length < 30) return null;
		if ((bytes[20] & 0x01) !== 0) return null;
		if (!matchesBytes(bytes, 23, [0x9d, 0x01, 0x2a])) return null;
		const width = u16le(bytes, 26) & 0x3fff;
		const height = u16le(bytes, 28) & 0x3fff;
		return width > 0 && height > 0 ? { width, height } : null;
	}

	if (matchesBytes(bytes, 12, [0x56, 0x50, 0x38, 0x4c])) {
		if (bytes.length < 25 || bytes[20] !== 0x2f) return null;
		const bits = (bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24)) >>> 0;
		return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
	}

	if (matchesBytes(bytes, 12, [0x56, 0x50, 0x38, 0x58])) {
		if (bytes.length < 30) return null;
		const width = (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16)) + 1;
		const height = (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16)) + 1;
		return { width, height };
	}

	return null;
}

type JpegScanResult =
	| { status: "ok"; dims: ImageDimensions }
	| { status: "need_more" }
	| { status: "invalid" };

function isSofMarker(marker: number): boolean {
	return (
		(marker >= 0xc0 && marker <= 0xc3) ||
		(marker >= 0xc5 && marker <= 0xc7) ||
		(marker >= 0xc9 && marker <= 0xcb) ||
		(marker >= 0xcd && marker <= 0xcf)
	);
}

function scanJpeg(bytes: Uint8Array): JpegScanResult {
	if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return { status: "invalid" };
	let offset = 2;
	while (offset < bytes.length) {
		if (bytes[offset] !== 0xff) return { status: "invalid" };
		while (offset < bytes.length && bytes[offset] === 0xff) offset++;
		if (offset >= bytes.length) return { status: "need_more" };

		const marker = bytes[offset++];
		if (marker === 0x00) return { status: "invalid" };
		if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
		if (marker === 0xd9 || marker === 0xda) return { status: "invalid" };

		if (offset + 2 > bytes.length) return { status: "need_more" };
		const segLen = u16be(bytes, offset);
		if (segLen < 2) return { status: "invalid" };

		if (isSofMarker(marker)) {
			if (segLen < 7) return { status: "invalid" };
			if (offset + 7 > bytes.length) return { status: "need_more" };
			const height = u16be(bytes, offset + 3);
			const width = u16be(bytes, offset + 5);
			return width > 0 && height > 0
				? { status: "ok", dims: { width, height } }
				: { status: "invalid" };
		}

		const nextOffset = offset + segLen;
		if (nextOffset > bytes.length) return { status: "need_more" };
		offset = nextOffset;
	}
	return { status: "need_more" };
}

export function parseImageDimensions(
	mediaType: string,
	base64Data: string,
): ImageDimensions | null {
	if (!base64Data) return null;
	switch (mediaType) {
		case "image/png": {
			const head = decodeBase64Prefix(base64Data, 64);
			return head ? parsePng(head) : null;
		}
		case "image/gif": {
			const head = decodeBase64Prefix(base64Data, 64);
			return head ? parseGif(head) : null;
		}
		case "image/webp": {
			const head = decodeBase64Prefix(base64Data, 64);
			return head ? parseWebp(head) : null;
		}
		case "image/jpeg": {
			const fast = decodeBase64Prefix(base64Data, FAST_JPEG_SCAN_BYTES);
			if (!fast) return null;
			const first = scanJpeg(fast);
			if (first.status === "ok") return first.dims;
			if (first.status === "invalid") return null;
			const total = base64RawBytes(base64Data);
			if (total <= FAST_JPEG_SCAN_BYTES) return null;
			const full = decodeBase64Prefix(base64Data, Math.min(total, MAX_JPEG_SCAN_BYTES));
			if (!full) return null;
			const second = scanJpeg(full);
			return second.status === "ok" ? second.dims : null;
		}
		default:
			return null;
	}
}
