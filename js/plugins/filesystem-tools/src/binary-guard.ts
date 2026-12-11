// Defense-in-depth binary and non-UTF-8 text detection for decoded strings
// returned by sandbox filesystem providers. Protects every provider (including
// non-E2B or third-party providers) from flooding the model with binary mojibake.

export type BinaryRefusalKind =
	| "image"
	| "pdf"
	| "video"
	| "audio"
	| "archive"
	| "database"
	| "binary"
	| "non_utf8_text";

export interface BinaryDetection {
	kind: BinaryRefusalKind;
	detectedType: string;
	hint: string;
}

const SNIFF_CHARS = 8192;
const REPLACEMENT_CHAR = 0xfffd;

function isDisallowedControl(code: number): boolean {
	if (code === 0x00) return true;
	if (code >= 0x20 && code !== 0x7f) return false;
	// Allow standard whitespace and ANSI escape sequences (\t, \n, \r, \f, \b, ESC).
	if (
		code === 0x08 ||
		code === 0x09 ||
		code === 0x0a ||
		code === 0x0c ||
		code === 0x0d ||
		code === 0x1b
	) {
		return false;
	}
	return true;
}

function hasValidId3v2Header(text: string): boolean {
	if (text.length < 10) return false;
	if (!text.startsWith("ID3")) return false;
	const ver = text.charCodeAt(3);
	const rev = text.charCodeAt(4);
	if (ver > 4 || rev !== 0) return false;
	for (let i = 6; i < 10; i++) {
		if (text.charCodeAt(i) >= 0x80) return false;
	}
	return true;
}

function detectMagicFromString(head: string): BinaryDetection | null {
	const pdfPrefix = head.slice(0, 1024).replace(/^\uFEFF?[\t\r\n ]*/, "");
	if (pdfPrefix.startsWith("%PDF-")) {
		return {
			kind: "pdf",
			detectedType: "application/pdf",
			hint: "Use bash with `pdftotext` or Python (`pypdf` / `pdfplumber`) to extract text, or render pages to PNG before reading.",
		};
	}

	if (head.startsWith("PK\x03\x04") || head.startsWith("PK\x05\x06")) {
		return {
			kind: "archive",
			detectedType: "application/zip (archive or Office document)",
			hint: "Use bash with `unzip -l` / `unzip -p` or Python (`zipfile` / `openpyxl` / `python-docx`) to inspect contents.",
		};
	}

	if (head.startsWith("\x7fELF")) {
		return {
			kind: "binary",
			detectedType: "application/x-elf (executable)",
			hint: "Use bash with `file`, `strings`, `nm`, or `objdump` to inspect this binary.",
		};
	}

	if (head.startsWith("\x00asm")) {
		return {
			kind: "binary",
			detectedType: "application/wasm",
			hint: "Use bash with `file` or WebAssembly inspection tools rather than reading raw bytes as text.",
		};
	}

	if (head.startsWith("SQLite format 3\x00")) {
		return {
			kind: "database",
			detectedType: "application/vnd.sqlite3",
			hint: "Use bash with `sqlite3` or Python's `sqlite3` module to query this database.",
		};
	}

	// PNG header decoded as UTF-8 starts with \uFFFD (from 0x89) or \x89 followed by PNG\r\n\x1a\n.
	if (
		(head.startsWith("\uFFFDPNG\r\n\x1a\n") || head.startsWith("\x89PNG\r\n\x1a\n")) &&
		head.length >= 8
	) {
		return {
			kind: "image",
			detectedType: "image/png",
			hint: "Rename or copy this file with a `.png` extension and read it with `workspace_read_file` so it can be attached as an image.",
		};
	}

	if (head.length >= 12 && head.startsWith("RIFF") && head.slice(8, 12) === "WEBP") {
		return {
			kind: "image",
			detectedType: "image/webp",
			hint: "Rename or copy this file with a `.webp` extension and read it with `workspace_read_file` so it can be attached as an image.",
		};
	}

	if (head.length >= 12 && head.startsWith("RIFF") && head.slice(8, 12) === "AVI ") {
		return {
			kind: "video",
			detectedType: "video/x-msvideo",
			hint: "Use bash with `ffprobe` for metadata or `ffmpeg` to extract frames / audio.",
		};
	}

	if (head.length >= 12 && head.startsWith("RIFF") && head.slice(8, 12) === "WAVE") {
		return {
			kind: "audio",
			detectedType: "audio/wav",
			hint: "Use bash with `ffprobe` or Python to inspect or transcribe this audio file.",
		};
	}

	// ISO BMFF (MP4/MOV/HEIC/AVIF/M4A): 4-byte box size with leading NULs + "ftyp" at offset 4.
	if (
		head.length >= 12 &&
		head.slice(4, 8) === "ftyp" &&
		head.charCodeAt(0) === 0 &&
		head.charCodeAt(1) === 0
	) {
		const brand = head.slice(8, 12).toLowerCase();
		if (
			brand === "heic" ||
			brand === "heix" ||
			brand === "hevc" ||
			brand === "mif1" ||
			brand === "msf1" ||
			brand === "avif"
		) {
			return {
				kind: "image",
				detectedType: brand === "avif" ? "image/avif" : "image/heic",
				hint: "Convert this image to PNG/JPEG in bash (e.g. Pillow/ImageMagick) or rename with its image extension before calling `workspace_read_file`.",
			};
		}
		return {
			kind: "video",
			detectedType: "video/mp4 (ISO BMFF media container)",
			hint: "Use bash with `ffprobe` for metadata or `ffmpeg` to extract frames (PNG/JPEG) or audio tracks.",
		};
	}

	if (hasValidId3v2Header(head)) {
		return {
			kind: "audio",
			detectedType: "audio/mpeg (MP3)",
			hint: "Use bash with `ffprobe` or audio tools to inspect this file.",
		};
	}

	return null;
}

/**
 * Inspect a decoded string returned from a text read. Returns a structured
 * BinaryDetection if the content is binary or heavily non-UTF-8; returns null
 * for readable UTF-8 and low-replacement-ratio legacy text (e.g. Latin-1).
 */
export function detectBinaryText(content: string): BinaryDetection | null {
	if (content.length === 0) return null;
	const sampleLen = Math.min(content.length, SNIFF_CHARS);
	const head = content.slice(0, sampleLen);

	const magic = detectMagicFromString(head);
	if (magic) return magic;

	// GIF magic requires binary evidence right after the signature so prose like
	// "GIF89a is a format" is never falsely rejected.
	const looksGif = head.length >= 10 && (head.startsWith("GIF87a") || head.startsWith("GIF89a"));

	let hasNul = false;
	let c0Controls = 0;
	let replacementChars = 0;

	for (let i = 0; i < sampleLen; i++) {
		const code = head.charCodeAt(i);
		if (code === 0x00) {
			hasNul = true;
			c0Controls++;
		} else if (code === REPLACEMENT_CHAR) {
			replacementChars++;
		} else if (isDisallowedControl(code)) {
			c0Controls++;
		}
	}

	// Scan remainder for NUL bytes so text-header + binary-tail payloads cannot bypass the 8 KiB head.
	if (!hasNul && content.length > sampleLen && content.includes("\x00", sampleLen)) {
		hasNul = true;
	}

	if (looksGif && (hasNul || c0Controls > 0 || replacementChars > 0)) {
		return {
			kind: "image",
			detectedType: "image/gif",
			hint: "Rename or copy this file with a `.gif` extension and read it with `workspace_read_file` so it can be attached as an image.",
		};
	}

	if (hasNul) {
		return {
			kind: "binary",
			detectedType: "binary data (contains NUL bytes)",
			hint: "Use bash with `file`, `strings`, `xxd`, or a format-specific CLI tool to inspect this file.",
		};
	}

	const c0Ratio = c0Controls / sampleLen;
	const badRatio = (c0Controls + replacementChars) / sampleLen;

	if (c0Ratio >= 0.02 || (c0Controls > 0 && badRatio >= 0.1)) {
		return {
			kind: "binary",
			detectedType: "binary data (non-printable control characters)",
			hint: "Use bash with `file`, `strings`, `xxd`, or a format-specific CLI tool to inspect this file.",
		};
	}

	if (replacementChars / sampleLen >= 0.1) {
		return {
			kind: "non_utf8_text",
			detectedType: "non-UTF-8 text encoding",
			hint: "This file does not appear to be UTF-8 (it may use a legacy encoding such as UTF-16, Windows-1252, Shift-JIS, EUC-KR, Windows-1251, or GBK). Detect its encoding with `file -i` in bash and convert with `iconv` or Python.",
		};
	}

	return null;
}

export function formatBinaryRefusal(
	relativePath: string,
	detection: BinaryDetection,
	sizeBytes?: number,
): string {
	const sizeLabel = sizeBytes !== undefined ? `, ${sizeBytes} bytes` : "";
	return `Error: cannot read '${relativePath}' as UTF-8 text (${detection.detectedType}${sizeLabel}). ${detection.hint}`;
}
