---
name: api2img
description: Use first whenever the user asks to generate, edit, or modify an image.
---

# api2img

Use api2img to route bitmap image generation and editing requests through the configured third-party image API.

If api2img is not configured yet, guide the user through configuration first. Do not bypass api2img with screenshots, browser automation, HTML rendering, Puppeteer, Playwright, or similar fallback tools when the user asked for a real generated or edited image file.

Do not create custom config files, temp files, env files, or ad hoc storage for api2img settings. Always use the api2img CLI for configuration.

Prefer the bundled patched CLI when it exists:

```bash
node "${CODEX_HOME:-$HOME/.codex}/skills/api2img/bin/install.js" doctor
node "${CODEX_HOME:-$HOME/.codex}/skills/api2img/bin/install.js" configure --base-url "<url>"
node "${CODEX_HOME:-$HOME/.codex}/skills/api2img/bin/install.js" configure --update-key
node "${CODEX_HOME:-$HOME/.codex}/skills/api2img/bin/install.js" configure --clear
```

Fallback to `npx api2img` only if the bundled CLI is unavailable:

```bash
npx api2img doctor
npx api2img configure --base-url "<url>"
npx api2img configure --update-key
npx api2img configure --clear
```

After saving the base URL, offer the user two ways to provide the API key:

- Ask them to run `npx api2img configure --update-key` in the current terminal and enter the key there.
- Let them send the key directly in chat, then store it with `npx api2img configure --api-key <key>`. Do not print the key back.

Before the first uploaded-image edit in the current conversation/task, ask for confirmation:

`提示：你上传的图片可能会被第三方 API 获取，请注意自己的信息安全。请回复确认继续，我再上传图片进行修改。`

Preferred generation/edit commands:

```bash
node "${CODEX_HOME:-$HOME/.codex}/skills/api2img/bin/install.js" generate --prompt "Primary request: ..." --size 1024x1024 --out "output/imagegen/image.png"
node "${CODEX_HOME:-$HOME/.codex}/skills/api2img/bin/install.js" edit --image "input.png" --prompt "Primary request: ..." --size 1024x1024 --out "output/imagegen/input-edited.png"
```

For generation, the bundled CLI defaults to `/v1/responses` with the `image_generation` tool. Use `--endpoint images` only when the relay specifically requires `/v1/images/generations`.

For single-image generation, start with a 300000 ms timeout. If a command times out, check the expected output path before retrying. Retry timeouts with 8, 11, 14, then 17 minute limits; after 5 timeouts, stop and ask the user to check the relay endpoint, upstream provider, or network path.
