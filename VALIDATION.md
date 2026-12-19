# Validation record

Tested on Windows x64, December 3, 2026, using Node 24.21.0 and Electron 45.6.1.

## Agent loop and tool checks

`npm test`: **10 tests passed**, zero failures. Tests use local mock OpenAI-compatible servers and temporary workspaces; no real API credentials or paid API calls were used.

- SSE text and fragmented tool-argument reconstruction.
- Approved write, actual filesystem change, tool result sent back to the model, and final answer.
- Root `OMNIAGENT.md` inclusion.
- Denied mutation returned to the model without writing the file.
- Traversal, absolute-path escape, junction/symlink escape, destructive-command blocking.
- Read/list/search, ambiguous exact-match rejection, successful edit, concurrent-edit conflict detection.
- Per-tool session approval scope.
- Actionable HTTP 400/401/429 errors without echoing raw provider error bodies.
- Iteration cap and cancellation of an in-flight provider stream.
- Shell stdout/stderr, output truncation, timeout reporting, and cancellation.
- Rejection of prematurely terminated streams.

## Actual Electron desktop checks

`npm run test:desktop`: **passed**, including restart persistence.

The Playwright Electron test exercised Settings, provider/model connection testing, safeStorage encryption, workspace selection through the native-dialog boundary, chat submission through preload IPC, tool-call rendering, the proposed diff and Allow once action, a real file write, final Markdown rendering, and restoration after restart. It confirmed that `window.require` is unavailable and that the fake API key is absent from plaintext `state.json`. No renderer exceptions were observed. Temporary test data was removed.

`preview.png` and `approval-preview.png` capture the actual application and were visually inspected.

## Build and dependencies

`npm run build`: **passed** TypeScript checks and Vite production bundling. Vite reports a non-fatal 500 KB chunk-size advisory for Markdown and syntax-highlighting dependencies; the main bundle is approximately 566 KB before compression.

Dependency installation audit: **zero reported vulnerabilities** after updating Electron/Vite/diff and applying patched packaging dependency overrides. `npm audit --omit=dev`: **zero reported vulnerabilities**. Audit results describe the registry's findings at validation time, not a guarantee against unknown defects.

## Windows packaging

`npm run package`: **passed**, producing `release/OmniAgent Setup 1.0.0.exe` (NSIS x64), its block map, and `release/win-unpacked/OmniAgent.exe`. The installer is unsigned because no distribution certificate was supplied. The installer was built but not installed onto the host; the desktop smoke test exercised the compiled application through Electron. The default Electron application icon is retained in this V1.

## Scope of assurance

The app was exercised against a mock provider, not a commercial account. macOS and Linux packaging targets are configured but have not been built or executed on this Windows host. macOS Keychain and Linux keyring behavior require testing on those operating systems. Distribution signing and notarization are not configured.

Shell execution has OS user permissions, not workspace sandboxing. File checks reject escape paths but do not provide protection against a hostile process racing filesystem replacement. Stop cannot undo writes that already completed. See README for bounds and safety behavior.

## December 8, 2026: 1.1.1 provider recovery update

The screenshot showed upstream DNS failure (ENOTFOUND agentrouter.org). Local Windows, Node, and public DNS subsequently resolved the domain. An authenticated plain-text probe through the saved OmniRoute configuration then returned HTTP 503: the default group had no available channel for deepseek-v4.1-flash. This is an upstream route availability problem; changing tool modes cannot restore that channel.

Version 1.1.1 distinguishes DNS failures from unavailable provider channels, stops capability probes after transport/provider failures, and does not reuse failed compatibility reports for 30 minutes. Successful reports retain the existing cache lifetime. Requests that performed actions are never automatically replayed.

Validation: ESLint passed; TypeScript and production build passed. All 32 mock integration/security tests passed on rerun. The initial run encountered a Windows EBUSY temporary-directory cleanup failure in the shell cancellation test; its assertions and cleanup passed on rerun. Electron desktop smoke and restart persistence passed. Installer is unsigned; macOS/Linux installers have not been built on this Windows host.

The preceding 1.1 upgrade added native streaming, native non-streaming, strictly validated JSON tools, chat-only mode, independent capability checks, searchable model selection, provider presets, sanitized technical errors, and credential-safe persistence. The prior live route test successfully chatted, created hello.py with approval, and ran python hello.py with Hello World output. Today's provider failure prevents repeating that live coding test successfully. Existing credentials, settings, and conversations were not changed by the network diagnostic.

Known limitations: provider availability and account quota remain external; native AgentRouter tool translation remains incompatible on the tested Claude-format route, so the previously verified JSON mode is used when available. Shell commands have OS access after approval. Undo/checkpoints, MCP, multi-agent, browser control, and cost tracking are future features. Dependency audit previously reported no production vulnerabilities and 10 moderate development-tool vulnerabilities; no forced major dependency downgrades were applied.

## December 19, 2026 · 1.2.0

34 integration tests passed. Desktop smoke tested folder-free chat, a follow-up approved write in the same conversation, automatic project creation, inspector refresh, activity, new chat, explicit folder selection, settings, and restart. ESLint and the production TypeScript build passed.

The saved Opus route returned HTTP 400 despite being listed by OmniRoute. A separate live test using agentrouter/deepseek-v4.1-flash answered a greeting, wrote hello.py, and ran python hello.py with exit code 0 and Hello World output. The real test used a disposable directory and narrowly approved test actions. Provider responses can change. DeepSeek sometimes emitted DSML, so complete DSML calls are converted to the same validated action schema. Plain conversational text cannot execute actions.
