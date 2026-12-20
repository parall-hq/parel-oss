---
"@parel/sandbox-e2b": minor
---

Add an optional `domain` setting, so the plugin can use a self-hosted E2B or another service that speaks the E2B API: creating, connecting to and killing a sandbox all go to `https://api.<domain>`. `apiKey` must be a key issued by that service, in whatever format it uses. The value is a bare domain name; a protocol, path, port or non-string value is an error when the plugin starts, never a silent fallback to E2B's own service. Without `domain` (or with an empty value) nothing changes.
