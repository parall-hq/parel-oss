---
"@parel/cli": minor
---

feat(cli): `google` model provider in `capabilities`

`capabilities list` / `explain` / `setup` and `capabilities doctor` know the `google` built-in provider (the Gemini API, key slot `google`, `GEMINI_API_KEY`), as `model.google`. The model capabilities, the key slot a model block needs and its capability id now come from one list of model vendors.

`capabilities doctor` also reads the key slot of every `-compatible` provider from `config.credentialProvider`: only `openai-compatible` and `anthropic-compatible` did, so `openai-responses-compatible` and `google-compatible` were checked against a key named after the provider.
