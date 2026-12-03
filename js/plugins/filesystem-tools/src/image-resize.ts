// Optional sandbox-assisted image resizing & transcoding (Pillow primary,
// hardened ImageMagick secondary; intentionally excludes ffmpeg due to lack of
// decompression-bomb pixel caps). Resized output stays in a sandbox temp file
// and is read back via bounded filesystem.readFile(base64) so shell stdout only
// ever carries a tiny JSON metadata line.

import { base64RawBytes, parseImageDimensions } from "./image-header.js";

export const SOFT_MAX_IMAGE_DIMENSION_PX = 1568;
export const HARD_MAX_IMAGE_DIMENSION_PX = 8000;
export const MAX_INLINE_IMAGE_BYTES = 1_048_576; // 1 MiB raw
export const MAX_RESIZE_INPUT_BYTES = 50 * 1024 * 1024; // 50 MiB raw
export const MAX_CONCURRENT_RESIZES = 2;

const RESIZE_TIMEOUT_MS = 20_000;
const TMP_PREFIX = "/tmp/parel-img-";

export interface OptionalSandboxCapability {
	fs?: {
		remove?(path: string, opts?: { recursive?: boolean }): Promise<void>;
	};
	process?: {
		shell?(
			command: string,
			opts?: { timeoutMs?: number; maxOutputChars?: number },
		): Promise<{ stdout: string; stderr: string; exitCode: number }>;
		exec?(
			command: readonly [string, ...string[]],
			opts?: { timeoutMs?: number; maxOutputChars?: number },
		): Promise<{ stdout: string; stderr: string; exitCode: number }>;
	};
}

export interface Base64Reader {
	readFile(path: string, opts?: { encoding?: "utf8" | "base64"; limit?: number }): Promise<string>;
}

export type SandboxResizeResult =
	| {
			ok: true;
			data: string;
			mediaType: "image/png" | "image/jpeg";
			origWidth: number;
			origHeight: number;
			origBytes: number;
			width: number;
			height: number;
			bytes: number;
	  }
	| {
			ok: false;
			reason: "no_sandbox" | "no_tool" | "failed";
			detail?: string;
	  };

function shellQuote(value: string): string {
	return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Simple FIFO semaphore to bound concurrent image decodes inside a 512 MiB sandbox. */
export function createSemaphore(limit: number) {
	let active = 0;
	const queue: Array<() => void> = [];
	return async function runWithSlot<T>(fn: () => Promise<T>): Promise<T> {
		if (active >= limit) {
			await new Promise<void>((resolve) => queue.push(resolve));
		}
		active++;
		try {
			return await fn();
		} finally {
			active--;
			const next = queue.shift();
			if (next) next();
		}
	};
}

// Single-quoted Python helper (arguments passed strictly via sys.argv; no path interpolation).
const PILLOW_SCRIPT = `
import json, os, sys
root, target, out_dir = os.path.realpath(sys.argv[1]), os.path.realpath(sys.argv[2]), sys.argv[3]
max_dim, max_bytes = int(sys.argv[4]), int(sys.argv[5])
if target != root and not target.startswith(root + os.sep):
    print(json.dumps({"ok": False, "reason": "failed", "detail": "path escapes workspace"}))
    sys.exit(0)
try:
    from PIL import Image, ImageOps
except Exception:
    print(json.dumps({"ok": False, "reason": "no_pillow"}))
    sys.exit(0)
try:
    import pillow_heif
    pillow_heif.register_heif_opener()
except Exception:
    pass
Image.MAX_IMAGE_PIXELS = 100_000_000
orig_bytes = os.path.getsize(target)
try:
    with Image.open(target) as raw:
        try:
            raw.seek(0)
        except Exception:
            pass
        im = ImageOps.exif_transpose(raw)
        orig_w, orig_h = im.size
        src_fmt = (raw.format or "").upper()
        def resize_copy(img, edge):
            w, h = img.size
            if max(w, h) <= edge:
                return img.copy()
            scale = edge / float(max(w, h))
            nw = max(1, int(round(w * scale)))
            nh = max(1, int(round(h * scale)))
            resample = getattr(Image, "Resampling", Image).LANCZOS
            return img.resize((nw, nh), resample)
        def to_rgb_white(img):
            if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
                rgba = img.convert("RGBA")
                bg = Image.new("RGB", rgba.size, (255, 255, 255))
                bg.paste(rgba, mask=rgba.split()[3])
                return bg
            return img.convert("RGB")
        for edge in (max_dim, 1024):
            cand = resize_copy(im, edge)
            if src_fmt != "JPEG" and cand.mode in ("1", "L", "LA", "P", "RGB", "RGBA"):
                png_path = os.path.join(out_dir, "out.png")
                cand.save(png_path, format="PNG", optimize=True)
                sz = os.path.getsize(png_path)
                if 0 < sz <= max_bytes:
                    print(json.dumps({"ok": True, "tmpDir": out_dir, "outPath": png_path, "mediaType": "image/png", "origWidth": orig_w, "origHeight": orig_h, "origBytes": orig_bytes, "width": cand.width, "height": cand.height, "bytes": sz}))
                    sys.exit(0)
                os.remove(png_path)
            rgb = to_rgb_white(cand)
            jpg_path = os.path.join(out_dir, "out.jpg")
            for q in (85, 75, 65, 55, 45):
                rgb.save(jpg_path, format="JPEG", quality=q, optimize=True)
                sz = os.path.getsize(jpg_path)
                if 0 < sz <= max_bytes:
                    print(json.dumps({"ok": True, "tmpDir": out_dir, "outPath": jpg_path, "mediaType": "image/jpeg", "origWidth": orig_w, "origHeight": orig_h, "origBytes": orig_bytes, "width": rgb.width, "height": rgb.height, "bytes": sz}))
                    sys.exit(0)
        print(json.dumps({"ok": False, "reason": "failed", "detail": "resized image still exceeds byte limit"}))
except Exception as e:
    print(json.dumps({"ok": False, "reason": "pillow_failed", "detail": str(e)[:200]}))
`.trim();

/**
 * Build the sandbox shell script that tries Pillow first, then hardened
 * ImageMagick (colon-free temp input copy, pixel/memory/time limits).
 */
export function buildSandboxResizeCommand(
	workspaceRoot: string,
	targetPath: string,
	maxDimPx = SOFT_MAX_IMAGE_DIMENSION_PX,
	maxBytes = MAX_INLINE_IMAGE_BYTES,
): string {
	const quotedPy = shellQuote(PILLOW_SCRIPT);
	// Positional arguments ($1..$4) carry all dynamic values safely.
	const script = `
set -u
find /tmp -maxdepth 1 -type d -name 'parel-img-*' -mmin +10 -exec rm -rf {} + 2>/dev/null || true
TMPDIR_OUT=$(mktemp -d /tmp/parel-img-XXXXXX) || { printf '{"ok":false,"reason":"failed","detail":"mktemp failed"}\\n'; exit 0; }
ROOT="$1"; TARGET="$2"; MAX_DIM="$3"; MAX_BYTES="$4"
if command -v python3 >/dev/null 2>&1; then
  PY_RES=$(python3 -c ${quotedPy} "$ROOT" "$TARGET" "$TMPDIR_OUT" "$MAX_DIM" "$MAX_BYTES" 2>/dev/null || true)
  case "$PY_RES" in
    *'"ok": true'*|*'"ok":true'*) printf '%s\\n' "$PY_RES"; exit 0 ;;
    *'"reason": "failed"'*|*'"reason":"failed"'*) rm -rf "$TMPDIR_OUT"; printf '%s\\n' "$PY_RES"; exit 0 ;;
  esac
fi
IM_BIN=""
if command -v magick >/dev/null 2>&1; then IM_BIN="magick"; elif command -v convert >/dev/null 2>&1; then IM_BIN="convert"; fi
if [ -z "$IM_BIN" ]; then rm -rf "$TMPDIR_OUT"; printf '{"ok":false,"reason":"no_tool"}\\n'; exit 0; fi
REAL_ROOT=$(realpath "$ROOT" 2>/dev/null) || { rm -rf "$TMPDIR_OUT"; printf '{"ok":false,"reason":"failed","detail":"realpath root failed"}\\n'; exit 0; }
REAL_TARGET=$(realpath "$TARGET" 2>/dev/null) || { rm -rf "$TMPDIR_OUT"; printf '{"ok":false,"reason":"failed","detail":"file not found"}\\n'; exit 0; }
case "$REAL_TARGET" in "$REAL_ROOT"|"$REAL_ROOT"/*) ;; *) rm -rf "$TMPDIR_OUT"; printf '{"ok":false,"reason":"failed","detail":"path escapes workspace"}\\n'; exit 0 ;; esac
BASE_NAME=\${REAL_TARGET##*/}
case "$BASE_NAME" in *.*) EXT=\${BASE_NAME##*.} ;; *) EXT="" ;; esac
EXT=$(printf '%s' "$EXT" | tr -cd 'A-Za-z0-9' | tr 'A-Z' 'a-z')
[ -n "$EXT" ] || EXT="bin"
SAFE_IN="$TMPDIR_OUT/in.$EXT"
cp "$REAL_TARGET" "$SAFE_IN" || { rm -rf "$TMPDIR_OUT"; printf '{"ok":false,"reason":"failed","detail":"copy failed"}\\n'; exit 0; }
ORIG_BYTES=$(wc -c < "$SAFE_IN" | tr -d ' ')
IDENT_CMD="$IM_BIN identify"; [ "$IM_BIN" = "convert" ] && IDENT_CMD="identify"
LIMITS="-limit area 64MP -limit memory 128MiB -limit map 128MiB -limit time 15"
ORIG_DIMS=$($IDENT_CMD $LIMITS -format "%w %h" "\${SAFE_IN}[0]" 2>/dev/null || true)
ORIG_W=$(printf '%s' "$ORIG_DIMS" | awk '{print $1}'); ORIG_H=$(printf '%s' "$ORIG_DIMS" | awk '{print $2}')
if [ -z "$ORIG_W" ] || [ -z "$ORIG_H" ]; then rm -rf "$TMPDIR_OUT"; printf '{"ok":false,"reason":"failed","detail":"identify failed"}\\n'; exit 0; fi
for EDGE in "$MAX_DIM" 1024; do
  if [ "$EXT" != "jpg" ] && [ "$EXT" != "jpeg" ]; then
    OUT_PNG="$TMPDIR_OUT/out.png"
    if $IM_BIN $LIMITS "\${SAFE_IN}[0]" -auto-orient -resize "\${EDGE}x\${EDGE}>" "$OUT_PNG" 2>/dev/null; then
      SZ=$(wc -c < "$OUT_PNG" | tr -d ' ')
      if [ "$SZ" -gt 0 ] && [ "$SZ" -le "$MAX_BYTES" ]; then
        NEW_DIMS=$($IDENT_CMD $LIMITS -format "%w %h" "$OUT_PNG" 2>/dev/null || true)
        NW=$(printf '%s' "$NEW_DIMS" | awk '{print $1}'); NH=$(printf '%s' "$NEW_DIMS" | awk '{print $2}')
        rm -f "$SAFE_IN"
        printf '{"ok":true,"tmpDir":"%s","outPath":"%s","mediaType":"image/png","origWidth":%s,"origHeight":%s,"origBytes":%s,"width":%s,"height":%s,"bytes":%s}\\n' "$TMPDIR_OUT" "$OUT_PNG" "$ORIG_W" "$ORIG_H" "$ORIG_BYTES" "\${NW:-0}" "\${NH:-0}" "$SZ"
        exit 0
      fi
      rm -f "$OUT_PNG"
    fi
  fi
  OUT_JPG="$TMPDIR_OUT/out.jpg"
  for Q in 85 75 65 55 45; do
    if $IM_BIN $LIMITS "\${SAFE_IN}[0]" -auto-orient -resize "\${EDGE}x\${EDGE}>" -background white -alpha remove -alpha off -quality "$Q" "$OUT_JPG" 2>/dev/null; then
      SZ=$(wc -c < "$OUT_JPG" | tr -d ' ')
      if [ "$SZ" -gt 0 ] && [ "$SZ" -le "$MAX_BYTES" ]; then
        NEW_DIMS=$($IDENT_CMD $LIMITS -format "%w %h" "$OUT_JPG" 2>/dev/null || true)
        NW=$(printf '%s' "$NEW_DIMS" | awk '{print $1}'); NH=$(printf '%s' "$NEW_DIMS" | awk '{print $2}')
        rm -f "$SAFE_IN"
        printf '{"ok":true,"tmpDir":"%s","outPath":"%s","mediaType":"image/jpeg","origWidth":%s,"origHeight":%s,"origBytes":%s,"width":%s,"height":%s,"bytes":%s}\\n' "$TMPDIR_OUT" "$OUT_JPG" "$ORIG_W" "$ORIG_H" "$ORIG_BYTES" "\${NW:-0}" "\${NH:-0}" "$SZ"
        exit 0
      fi
    fi
  done
done
rm -rf "$TMPDIR_OUT"
printf '{"ok":false,"reason":"failed","detail":"imagemagick resize failed"}\\n'
`.trim();

	return `sh -c ${shellQuote(script)} _ ${shellQuote(workspaceRoot)} ${shellQuote(targetPath)} ${String(maxDimPx)} ${String(maxBytes)}`;
}

async function runShellCommand(
	sandbox: OptionalSandboxCapability,
	command: string,
): Promise<{ stdout: string; stderr: string; exitCode: number } | null> {
	const proc = sandbox.process;
	if (!proc) return null;
	if (proc.shell) {
		return proc.shell(command, { timeoutMs: RESIZE_TIMEOUT_MS, maxOutputChars: 8192 });
	}
	if (proc.exec) {
		return proc.exec(["sh", "-c", command], { timeoutMs: RESIZE_TIMEOUT_MS, maxOutputChars: 8192 });
	}
	return null;
}

async function cleanupTmpDir(sandbox: OptionalSandboxCapability, tmpDir: string): Promise<void> {
	if (!tmpDir.startsWith(TMP_PREFIX) || tmpDir.includes("..")) return;
	try {
		if (sandbox.fs?.remove) {
			await sandbox.fs.remove(tmpDir, { recursive: true });
			return;
		}
		await runShellCommand(sandbox, `rm -rf ${shellQuote(tmpDir)}`);
	} catch {
		// Best-effort cleanup; stale /tmp/parel-img-* dirs are pruned on subsequent runs.
	}
}

function parseJsonLine(stdout: string): Record<string, unknown> | null {
	const lines = stdout
		.split(/\r?\n/)
		.map((l) => l.trim())
		.filter(Boolean);
	for (let i = lines.length - 1; i >= 0; i--) {
		const line = lines[i];
		if (!line.startsWith("{") || !line.endsWith("}")) continue;
		try {
			const parsed = JSON.parse(line);
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
				return parsed as Record<string, unknown>;
			}
		} catch {
			// Ignore non-JSON preamble/noise lines.
		}
	}
	return null;
}

export async function tryResizeImageInSandbox(args: {
	sandbox: OptionalSandboxCapability | undefined;
	filesystem: Base64Reader;
	workspaceRoot: string;
	absolutePath: string;
	runWithSlot: <T>(fn: () => Promise<T>) => Promise<T>;
}): Promise<SandboxResizeResult> {
	const { sandbox, filesystem, workspaceRoot, absolutePath, runWithSlot } = args;
	if (!sandbox?.process) return { ok: false, reason: "no_sandbox" };

	return runWithSlot(async () => {
		const cmd = buildSandboxResizeCommand(
			workspaceRoot,
			absolutePath,
			SOFT_MAX_IMAGE_DIMENSION_PX,
			MAX_INLINE_IMAGE_BYTES,
		);
		let res: { stdout: string; stderr: string; exitCode: number } | null;
		try {
			res = await runShellCommand(sandbox, cmd);
		} catch (error) {
			return {
				ok: false,
				reason: "failed",
				detail: error instanceof Error ? error.message : String(error),
			};
		}
		if (!res) return { ok: false, reason: "no_sandbox" };

		const parsed = parseJsonLine(res.stdout);
		if (!parsed) {
			return { ok: false, reason: "failed", detail: "unparseable resize helper output" };
		}
		if (parsed.ok !== true) {
			const reason = parsed.reason === "no_tool" ? "no_tool" : "failed";
			const detail = typeof parsed.detail === "string" ? parsed.detail : undefined;
			return { ok: false, reason, detail };
		}

		const tmpDir = typeof parsed.tmpDir === "string" ? parsed.tmpDir : "";
		const outPath = typeof parsed.outPath === "string" ? parsed.outPath : "";
		const mediaType =
			parsed.mediaType === "image/png" || parsed.mediaType === "image/jpeg"
				? parsed.mediaType
				: null;

		if (!tmpDir.startsWith(TMP_PREFIX) || !outPath.startsWith(`${tmpDir}/`) || !mediaType) {
			if (tmpDir) await cleanupTmpDir(sandbox, tmpDir);
			return { ok: false, reason: "failed", detail: "invalid resize output path or mediaType" };
		}

		try {
			const data = await filesystem.readFile(outPath, {
				encoding: "base64",
				limit: MAX_INLINE_IMAGE_BYTES,
			});
			const bytes = base64RawBytes(data);
			const dims = parseImageDimensions(mediaType, data);
			if (
				!dims ||
				bytes > MAX_INLINE_IMAGE_BYTES ||
				dims.width > HARD_MAX_IMAGE_DIMENSION_PX ||
				dims.height > HARD_MAX_IMAGE_DIMENSION_PX
			) {
				return { ok: false, reason: "failed", detail: "resized output failed validation" };
			}
			const origWidth =
				typeof parsed.origWidth === "number" && parsed.origWidth > 0
					? parsed.origWidth
					: dims.width;
			const origHeight =
				typeof parsed.origHeight === "number" && parsed.origHeight > 0
					? parsed.origHeight
					: dims.height;
			const origBytes =
				typeof parsed.origBytes === "number" && parsed.origBytes > 0 ? parsed.origBytes : bytes;
			return {
				ok: true,
				data,
				mediaType,
				origWidth,
				origHeight,
				origBytes,
				width: dims.width,
				height: dims.height,
				bytes,
			};
		} catch (error) {
			return {
				ok: false,
				reason: "failed",
				detail: error instanceof Error ? error.message : String(error),
			};
		} finally {
			await cleanupTmpDir(sandbox, tmpDir);
		}
	});
}
