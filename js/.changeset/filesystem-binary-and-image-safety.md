---
"@parel/capability-sandbox": minor
"@parel/filesystem-tools": minor
---

feat(filesystem-tools): harden binary refusal, clamp maxBytes, validate image dimensions, and add optional sandbox resizing

- `@parel/capability-sandbox`: expose optional `stat` on `SandboxFilesystemView` when implemented by the underlying provider, prefer `stat` over `readFile` in `exists`, and document `limit` vs `maxChars` on `SandboxReadFileOptions`.
- `@parel/filesystem-tools`:
  - Hard-clamp `params.maxBytes` to `[1, config.maxReadBytes ?? 65536]`, pass `limit: maxBytes + 1` for whole-file text reads, and guard `> 4 MiB` line-range reads via optional `stat`.
  - Add defense-in-depth binary and non-UTF-8 text detection with encoding-neutral CLI guidance so binary payloads never flood the model with mojibake.
  - Validate real image headers and pixel dimensions (PNG, strict-framing JPEG, GIF, WebP) and decouple the soft optimization target (`1568px`) from the hard fail-closed boundary (`8000px` / `1 MiB`) with optional concurrency-bounded Pillow / hardened ImageMagick sandbox resizing (`parel.sandbox` looked up lazily so sandbox-less hosts stay 100% compatible).
