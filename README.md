# OmniAgent

OmniAgent is a private, bring-your-own-key desktop AI coding assistant. It connects to OpenAI-compatible providers and lets you chat naturally, inspect projects, write code, run tests, and verify results from one Electron app.

It was created to give developers a practical local agent with the convenience of modern coding assistants while keeping provider choice, API credentials, project files, and approvals under the user's control. OmniAgent supports OmniRoute, OpenAI-compatible gateways, hosted providers, local Ollama models, and models that need a validated JSON tool fallback.

Benefits include:

- Chat first, with no folder setup required. A project folder is created only when a task needs files or commands.
- Bring any compatible API key and model instead of being locked to one vendor.
- Read, write, edit, search, list, and shell tools with approval prompts, diffs, session permissions, and a full-access option.
- Encrypted API-key storage through the operating system keychain.
- Capability checks that test the selected route before coding work begins.
- A local conversation history, project instructions through `OMNIAGENT.md`, streamed Markdown, syntax-highlighted code, and an activity inspector.
- A secure Electron boundary where filesystem and shell access stay in the main process.

Current version: **1.2.1**.

## Setup

Install Node.js 24 LTS or newer, then run from this directory:

```sh
npm install
npm run dev
```

The development command compiles Electron and starts Vite and the desktop app together. Renderer edits hot-reload. Restart the command after editing Electron or shared contracts.

```text
electron/       Main process, secure storage, provider, agent loop, tools, preload
shared/         Typed IPC contracts and defaults
src/            React interface and Tailwind styles
tests/          Mock-provider integration and security tests
dist/           Production renderer (generated)
dist-electron/  Compiled main process and preload (generated)
release/        Original 1.0 installer (retained)
release-1.2.0/  Updated installer and unpacked application (generated)
```

## Connect a provider

1. Open Settings. Enter the provider's API root, such as `https://api.openai.com/v1`, and API key. OmniAgent appends `/chat/completions` and `/models`; do not include those suffixes yourself.
2. Click **Fetch models**, even with an empty Model field. Search the visible list and select an exact ID, or enter an ID manually. Provider labels and advertised tool metadata are shown where supplied; they are not proof of compatibility or free usage.
3. Click **Save & check compatibility**. Separate results cover authentication, model availability, ordinary and streaming text, both native tool modes, a validated JSON action/result round trip, and observed quota errors. These are small, potentially billable probes; they never execute real filesystem or shell tools.
4. Click **New chat** and type a message. No folder is required. The first file or command tool creates a unique folder under Documents / OmniAgent Projects, even if a proposed change is later denied. **Open folder** reveals it. To use an existing project, choose **Open project** to start a separate chat. Deleting a chat keeps project files. Add `OMNIAGENT.md` at its root for project instructions (maximum 64 KB).

Remote endpoints must use HTTPS. HTTP is permitted for localhost, 127.0.0.1, and ::1 mock/local providers. URLs cannot contain credentials, query strings, or fragments. The common transport is OpenAI Chat Completions, including Gemini's documented compatibility endpoint and Ollama's local compatibility API. Provider presets supply API roots; direct DeepSeek disables thinking, and recognized OpenAI reasoning models use `max_completion_tokens` without temperature. You can override the token parameter. Returned DeepSeek reasoning content and Gemini tool signature metadata are retained for native round trips. Native Anthropic Messages, Responses, and Gemini generateContent protocols are not implemented in OmniAgent itself.

### Execution modes and costs

- **Automatic:** tests the route before actions, selects a verified mode in order A → B → C → D, and reports the selection. Results are cached for 30 minutes, including across restart. Changing endpoint, model, credential, or relevant generation settings invalidates the cache. Rate-limit/authentication/quota failures stop detection rather than triggering repeated fallback requests.
- **A — Native streaming tools:** standard `type: function` definitions, streamed arguments, tool IDs, and result messages.
- **B — Native non-streaming tools:** same tool protocol with `stream: false`.
- **C — Validated JSON tools:** no native `tools` field is sent. The entire response must be one JSON object matching a strict JSON Schema. Only registered tool names and typed arguments are accepted; extra fields, unknown actions, arbitrary prose, Markdown fences, and oversized batches are rejected before execution. The original approval and filesystem checks still apply.
- **D — Chat only:** tool definitions are omitted and proposed native calls are rejected. File editing and terminal execution are unavailable.

Manual modes remain fixed for the task. An error after a completed action never automatically replays the request or changes mode. HTTP retries and malformed-JSON repair retries are deliberately **zero**. Maximum iterations defaults to 30, each batch is limited to 8 calls, response size is bounded, and request timeouts are configurable from 10–300 seconds. Compatibility probes have a 45-second per-request maximum and use at most 8 completions of up to 512 output tokens plus one model-list request. A reasoning model needing a larger token budget may fail the small probe; a failed probe does not prove that a provider can never support the feature.

The API key is encrypted with Electron safeStorage before persistence. Windows uses OS-protected DPAPI; macOS uses Keychain; Linux needs Secret Service or KWallet. OmniAgent refuses Linux's insecure `basic_text` fallback. It never returns the stored key to the renderer. Leave the password field untouched to retain it; type and then clear the field to remove it on save. The key necessarily exists briefly in process memory and is transmitted over HTTPS to the selected provider.

## Permissions and safety

- Read, list, and literal filename/content searches run automatically. The model can send file contents to your chosen provider. Choose a workspace you trust and review the provider's data handling.
- File writes and exact-match edits require a diff approval. `old_string` must occur exactly once. A concurrent file change detected while awaiting approval cancels the edit.
- Commands require approval showing the full command and working directory. Windows uses PowerShell; macOS/Linux use the system shell. Output is capped at 64,000 characters per stream; command timeouts are clamped to 1–120 seconds.
- **Allow once** permits one action. **Always allow this session** permits that tool type for this conversation until restart or settings change. **Deny** becomes a tool result so the model can adapt.
- Common destructive commands are blocked even with auto-approval, unless the separate override is enabled. With that override, recognized dangerous commands still require explicit approval every time, even when auto-approve or session allowance is enabled. This is a conservative heuristic, not a complete shell parser.
- **Auto-approve everything** bypasses ordinary action approval. Use only for trusted tasks and workspaces. Defaults remain off.
- File-tool paths are validated against the canonical workspace. Traversal, symlinks, junctions, hard-linked files, and Windows alternate data streams are rejected. All execution modes use the same strict argument validation. Read/write files are limited to 1 MB; read output is bounded. Searches skip `.git` and `node_modules`, binary and large files, and stop at 100 matches or 10,000 entries.
- **Shell commands are NOT sandboxed.** They run with your OS user permissions and can access outside the workspace, use the network, and start processes. The workspace restriction applies to file tools and shell working directories, not arbitrary shell behavior. Only an OS sandbox/container can enforce isolation for arbitrary commands. Filesystem checks also cannot defeat a hostile local process racing path replacement; do not use an actively adversarial workspace.
- Stop/Esc aborts the provider request, dismisses pending approvals, and terminates the shell process tree (taskkill on Windows, process groups on Unix). Completed writes cannot be rolled back; a write already in flight may finish. Detached descendants may escape process-tree termination.

Default system instructions encourage reading before editing, small changes, verification, honest status, and respecting denials. Project content and model output are untrusted. Markdown does not render HTML or load remote images. IPC only accepts the application's main renderer frame; Node integration is disabled, context isolation and renderer sandboxing are enabled, navigation/popups and browser permissions are blocked.

## Persistence

Settings, conversation transcripts, and action logs are stored in `state.json` under Electron's `app.getPath('userData')` (usually `%APPDATA%/omniagent` on Windows, `~/Library/Application Support/omniagent` on macOS, `~/.config/omniagent` on Linux). Writes use a serialized temporary-file replacement. Only the API credential is encrypted; chat and tool output are local plaintext and may contain project data. The app does not export the key into shell environment variables. There is no telemetry or automatic cloud synchronization. A damaged state file causes an explicit startup error; back it up before repairing it. Deleting a conversation removes it from local state, not from provider retention.

## Build and package

```sh
npm test
npm run lint
npm run typecheck
npm run test:desktop
npm run build
npm run package:dir
npm run package
```

`build` typechecks and produces production assets. `package:dir` creates an unpacked executable. `package` builds the platform's configured installer: Windows NSIS, macOS DMG, Linux AppImage. For explicit targets on an appropriate host:

```sh
npx electron-builder --win nsis
npx electron-builder --mac dmg
npx electron-builder --linux AppImage
```

Build each target on its native OS. Distribution signing/notarization needs your own certificates and electron-builder signing environment configuration. Unsigned development builds can trigger platform warnings. No signing keys are included. Use current Electron versions and review dependency audits before distribution.

## Tests

`npm test` starts ephemeral local HTTP servers implementing OpenAI-compatible SSE, using fake keys only. Tests cover fragmented tool arguments, approval diffs, real file writes, tool-result round trips, project instructions, denials, iteration limits, cancellation, shell output/truncation/timeouts, exact-match conflicts, provider failures, traversal, and junction/symlink escapes. No paid API calls are made. See `VALIDATION.md` for results recorded in this build environment.

`npm run test:desktop` launches the actual Electron app with a temporary profile and mock provider. It verifies settings, encrypted credential persistence, the typed IPC bridge, approval UI, a real file write, Markdown output, and restoration after restart. It requires an interactive desktop and a working OS keychain. It writes `preview.png` and `approval-preview.png`. All test credentials are fake and all test workspace/profile data is removed afterward.

The lockfile pins the tested dependency tree. Packaging-only overrides select patched `minimatch` and `tar` versions; review these overrides when upgrading electron-builder.

## Version 1.1 diagnosis and verified route

The reported failure was reproduced on December 7, 2026 with the saved endpoint `http://localhost:20128/v1` and model `agentrouter/deepseek-v4.1-flash`, using the stored key in memory only. Authentication, model listing (497 IDs at the time), ordinary text, and streaming text succeeded. Standard function tools failed with HTTP 400 in both streaming and non-streaming requests.

OmniAgent's original tool definitions already used `type: "function"`. Its successful connection test sent only a text message with `stream: false`; actual tasks also included the six tools, system instructions, temperature, conversation history, and `stream: true`. A minimal harmless tool probe reproduced the error without project content or long history, isolating the tool path rather than blaming the system prompt.

The installed OmniRoute 3.8.50 call logs record `sourceFormat: "openai"` and `targetFormat: "claude"` for these failures. Its `open-sse/translator/request/openai-to-claude.ts` translates functions into Claude input schemas; `open-sse/handlers/chatCore/claudeToolDefaults.ts`, called by `chatCore.ts`, adds the `custom` discriminator. The upstream then rejects that discriminator. **The incompatible conversion occurs after OmniAgent sends its standard function schema.** DeepSeek's direct API documents standard function calls; this does not establish that every third-party route to a DeepSeek model supports them. [DeepSeek tool documentation](https://api-docs.deepseek.com/guides/tool_calls/)

OmniRoute's installed AgentRouter provider registry declares an **OpenAI-compatible (Codex)** alternate targeting `/v1/chat/completions`, selectable through connection `providerSpecificData.targetFormat = "openai"`, alongside its default Claude route and a Responses alternate. This was inspected but not enabled globally: it could change routing for your other clients, and the alternate's behavior with this exact account/model has not been verified. No gateway database, upstream credentials, or provider connection was changed. Direct AgentRouter native-function compatibility remains unverified.

**Your current route was live-tested successfully in Mode C.** It answered Hello, proposed an approved `hello.py` containing `print("Hello World")`, requested separate command approval, ran exactly `python hello.py` in an isolated temporary workspace, and returned exit code 0 with `Hello World` on stdout. The test allowed only those exact expected actions; unexpected proposals would have been denied. Test files were removed. The application therefore works on the existing route without weakening tool permissions or requiring a different account.

## Free/minimal-cost provider guide

Checked against official documentation on December 7, 2026. Only the AgentRouter route above was tested with your actual credentials. The alternatives below are **documentation-verified**, not account-tested. Model availability, regional eligibility, and quotas can change; use Fetch models and capability checks on your own route. No accounts, subscriptions, or payments were created.

| Provider                  | Free access category                                                                                  | Tool-calling evidence and connection                                                                                                                                                                                                                                                                                                          |
| ------------------------- | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Groq                      | Renewable Free Plan request/token quotas, not unlimited access                                        | Suggested first hosted alternative: `openai/gpt-oss-20b` or `openai/gpt-oss-120b`; Groq documents tool support and Free Plan limits. Direct root: `https://api.groq.com/openai/v1`. [Tools](https://console.groq.com/docs/tool-use/overview), [limits](https://console.groq.com/docs/rate-limits)                                             |
| Google Gemini             | Limited free tier for eligible models/projects; some models are paid-only                             | Function calling through `https://generativelanguage.googleapis.com/v1beta/openai`. Choose an available text model whose pricing page lists free input/output. Free-tier content may be used to improve Google's products. [Compatibility](https://ai.google.dev/gemini-api/docs/openai), [pricing](https://aistudio.google.com/docs/pricing) |
| OpenRouter                | Limited free-model access; paid routes are separate                                                   | Use an explicitly priced free variant that advertises tools, then test it. Model availability and free-request limits vary. Root: `https://openrouter.ai/api/v1`. [Free variants](https://openrouter.ai/docs/guides/routing/model-variants/free), [limits](https://openrouter.ai/docs/api_reference/limits)                                   |
| Ollama local              | No hosted per-token API fee for local inference; hardware, storage, and electricity are yours         | Tool-capable local models, for example `qwen3`, through `http://localhost:11434/v1`. Key optional. Downloads and hardware capacity are not managed by OmniAgent. [Tool calling](https://docs.ollama.com/capabilities/tool-calling), [OpenAI compatibility](https://docs.ollama.com/api/openai-compatibility)                                  |
| DeepSeek direct           | Treat as paid metered API; do not equate a free chat website with a free API                          | Standard function calling documented. Root: `https://api.deepseek.com/v1`. A direct account/key would need a separate capability test. [API tool guide](https://api-docs.deepseek.com/guides/tool_calls/)                                                                                                                                     |
| AgentRouter via OmniRoute | Free/renewable allowance not verified; any promotional credits are not a guaranteed ongoing free tier | Your exact route works in validated JSON mode; native tools still reject the gateway's converted schema. No price or unlimited-access claim is made.                                                                                                                                                                                          |

### Connect Groq through OmniRoute

1. Keep OmniRoute running. Open its dashboard at `http://localhost:20128` in your browser.
2. Open the provider-management area, choose the option to add/connect a provider, and select **Groq**. Enter your own Groq API key and save that provider connection. Labels may vary with OmniRoute versions. If you do not have a key, obtain it yourself from the Groq console; do not enable a paid plan just for this setup.
3. Open **OmniAgent → Settings**. Keep Base URL `http://localhost:20128/v1` and the existing **OmniRoute key**. Do not replace it with the Groq key: that belongs in OmniRoute.
4. Click **Fetch models**, search `gpt-oss-20b` (or `gpt-oss-120b`), and choose the exact Groq-routed ID returned by your gateway. This avoids guessing its prefix.
5. Select **Automatic**, click **Save & check compatibility**, and inspect the native-tool rows. If a verified tool mode is recommended, close Settings, choose a test workspace, and ask it to create a small file. Approve only the expected diff/command.
6. If no Groq model appears, verify that the provider connection is active in OmniRoute and refresh the list. A quota or rate-limit error means wait or review the account allowance; OmniAgent will not bypass limits or automatically purchase credits.

## Launch this update

The updated Windows executable is `release-1.2.0/win-unpacked/OmniAgent.exe` inside this project. Keep the entire `win-unpacked` folder together. The installer is `release-1.2.0/OmniAgent Setup 1.2.0.exe` and is unsigned. Close the old app before opening the new one. Existing `%APPDATA%/omniagent` settings, encrypted credential, and chats are reused; new settings receive defaults. The old 1.0 installer and pre-upgrade source/settings backup remain available.

For the current AgentRouter model, leave the saved URL and key unchanged. Choose **Automatic** to detect the working JSON fallback, or manually choose **C · Validated JSON tools** to use the already live-tested mode without repeating capability probes. Keep auto-approval off. No additional provider account is needed for the tested fix.

## V1.1 scope and next steps

Implemented: all six original tools, four execution modes, capability round-trip detection, model search/manual entry, provider presets and compatible API adaptations, strict argument/JSON schemas, sanitized error categories/details, typed preload bridge, secure key storage, per-tool approvals, local sessions, instructions, Markdown/code rendering, file inspector, diffs, and packaging configuration.

Not included: an OS-level shell sandbox, guaranteed compatibility with every model/provider, native Anthropic/Responses transports, simultaneous credential profiles, automatic conversation compaction, token/cost accounting, terminal stdin/interactive commands, undo/checkpoints, MCP, concurrent agents, browser/desktop automation, and signed releases. Model metadata cannot establish free usage or remaining quota. macOS/Linux packaging and keychain behavior remain untested on this Windows host. Suggested next work: checkpoints/undo, OS sandboxing, MCP, isolated multi-agent worktrees, opt-in browser control, and provider-aware cost tracking.

Security references: [Electron security guidance](https://www.electronjs.org/docs/latest/tutorial/security), [safeStorage platform behavior](https://www.electronjs.org/docs/latest/api/safe-storage).

