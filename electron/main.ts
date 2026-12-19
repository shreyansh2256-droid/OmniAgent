import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Store } from "./store.js";
import { endpoint, fetchModels } from "./provider.js";
import { detectCapabilities, reportKey } from "./capabilities.js";
import { errorInfo, ProviderError } from "./errors.js";
import { providers } from "../shared/providers.js";
import { runAgent } from "./agent.js";
import { securePath, ToolRunner } from "./tools.js";
import type {
  AgentEvent,
  Approval,
  Decision,
  Session,
  Settings,
  CapabilityReport,
} from "../shared/types.js";
const here = path.dirname(fileURLToPath(import.meta.url));
let win: BrowserWindow;
let store: Store;
let active: AbortController | null = null;
let pending: { id: string; resolve: (d: Decision) => void } | null = null;
const selected = new Set<string>();
const runners = new Map<string, ToolRunner>();
const capabilityCache = new Map<string, CapabilityReport>();
async function checkCapabilities(
  settings: Settings,
  key: string,
  signal: AbortSignal,
  force = false,
) {
  const cacheKey = reportKey(settings);
  const cached = capabilityCache.get(cacheKey);
  if (
    !force &&
    cached &&
    cached.recommended &&
    Date.now() - Date.parse(cached.checkedAt) < 30 * 60 * 1000
  )
    return cached;
  const report = await detectCapabilities(settings, key, signal, (message) =>
    emit({ type: "notice", message }),
  );
  if (report.recommended) capabilityCache.set(cacheKey, report);
  else capabilityCache.delete(cacheKey);
  store.capabilities = [
    report,
    ...store.capabilities.filter(
      (r) => r.baseURL !== report.baseURL || r.model !== report.model,
    ),
  ].slice(0, 50);
  await store.save();
  return report;
}
function emit(e: AgentEvent) {
  if (!win.isDestroyed()) win.webContents.send("agent-event", e);
}
function session(id: unknown) {
  if (typeof id !== "string") throw new Error("Invalid session.");
  const s = store.sessions.find((s) => s.id === id);
  if (!s) throw new Error("Session not found.");
  return s;
}
function idle() {
  if (active) throw new Error("Stop the running task first.");
}
function validate(s: Settings, requireModel = true): Settings {
  if (!s || typeof s !== "object") throw new Error("Invalid settings.");
  endpoint(s.baseURL, "/models");
  if (
    typeof s.model !== "string" ||
    (requireModel && !s.model.trim()) ||
    s.model.length > 200
  )
    throw new Error("A model name is required.");
  if (typeof s.systemPrompt !== "string" || s.systemPrompt.length > 32000)
    throw new Error("System prompt must be at most 32,000 characters.");
  for (const [k, min, max] of [
    ["temperature", 0, 2],
    ["maxTokens", 1, 200000],
    ["maxIterations", 1, 100],
    ["requestTimeout", 10, 300],
  ] as const) {
    if (
      !Number.isFinite(s[k]) ||
      s[k] < min ||
      s[k] > max ||
      (k !== "temperature" && !Number.isInteger(s[k]))
    )
      throw new Error(`Invalid ${k}: expected ${min}–${max}.`);
  }
  if (
    typeof s.autoApprove !== "boolean" ||
    typeof s.allowDestructive !== "boolean"
  )
    throw new Error("Invalid safety settings.");
  if (
    !["auto", "native-stream", "native", "structured", "chat"].includes(s.mode)
  )
    throw new Error("Invalid execution mode.");
  if (!providers.some((p) => p.id === s.provider))
    throw new Error("Invalid provider preset.");
  if (
    !["auto", "max_tokens", "max_completion_tokens"].includes(s.tokenParameter)
  )
    throw new Error("Invalid token parameter.");
  return {
    baseURL: s.baseURL.trim(),
    model: s.model.trim(),
    temperature: s.temperature,
    maxTokens: s.maxTokens,
    maxIterations: s.maxIterations,
    systemPrompt: s.systemPrompt,
    autoApprove: s.autoApprove,
    allowDestructive: s.allowDestructive,
    mode: s.mode,
    provider: s.provider,
    requestTimeout: s.requestTimeout,
    tokenParameter: s.tokenParameter,
  };
}
function approval(a: Approval, signal: AbortSignal): Promise<Decision> {
  signal.throwIfAborted();
  return new Promise((resolve) => {
    const abort = () => done("deny");
    const done = (d: Decision) => {
      signal.removeEventListener("abort", abort);
      pending = null;
      resolve(d);
    };
    pending = { id: a.id, resolve: done };
    signal.addEventListener("abort", abort, { once: true });
    emit({ type: "approval", approval: a });
  });
}
function register(name: string, fn: (...args: any[]) => unknown) {
  ipcMain.handle(name, async (event, ...args) => {
    if (
      event.sender !== win.webContents ||
      event.senderFrame !== win.webContents.mainFrame
    )
      throw new Error("Untrusted IPC sender.");
    try {
      return await fn(...args);
    } catch (e) {
      let key = "";
      try {
        key = store.key();
      } catch {
        /* Preserve the original keychain error. */
      }
      throw new Error("OMNI_ERROR:" + JSON.stringify(errorInfo(e, key)));
    }
  });
}
function setup() {
  register("state", () => store.snapshot());
  register("settings", async (s: Settings, key?: string) => {
    idle();
    const valid = validate(s, false);
    if (
      store.hasKey &&
      new URL(valid.baseURL).origin !==
        new URL(store.settings.baseURL).origin &&
      key === undefined
    )
      throw new Error(
        "You changed the provider host. Enter the key for that provider, or type and clear the key field for local keyless access. This prevents sending your existing key to another host.",
      );
    const changed =
      reportKey(valid) !== reportKey(store.settings) || key !== undefined;
    if (key !== undefined) {
      if (typeof key !== "string" || key.length > 16000 || /[\r\n]/.test(key))
        throw new Error("Invalid API key.");
      store.setKey(key);
    }
    store.settings = valid;
    if (changed) {
      capabilityCache.clear();
      store.capabilities = [];
    }
    runners.clear();
    await store.save();
    return store.snapshot();
  });
  register("workspace", async () => {
    idle();
    const result = await dialog.showOpenDialog(win, {
      properties: ["openDirectory"],
    });
    if (result.canceled) return null;
    const root = await fs.realpath(result.filePaths[0]);
    selected.add(root);
    return root;
  });
  register("create", async (workspace: string) => {
    idle();
    if (
      workspace !== "" &&
      !selected.has(workspace) &&
      !store.sessions.some((s) => s.workspace === workspace)
    )
      throw new Error("Select a workspace using the folder picker.");
    const root = workspace ? await fs.realpath(workspace) : "";
    const s: Session = {
      id: crypto.randomUUID(),
      title: "New conversation",
      workspace: root,
      messages: [],
      actions: [],
      updatedAt: new Date().toISOString(),
    };
    store.sessions.unshift(s);
    await store.save();
    return s;
  });
  register("delete", async (id: string) => {
    idle();
    session(id);
    store.sessions = store.sessions.filter((s) => s.id !== id);
    runners.delete(id);
    await store.save();
  });
  register("reveal", async (id: string) => {
    const root = session(id).workspace;
    if (!root || !(await fs.stat(root)).isDirectory())
      throw new Error("Project folder unavailable.");
    const error = await shell.openPath(root);
    if (error) throw new Error(error);
  });
  register("list", async (p: string, id: string) => {
    const s = session(id);
    if (!s.workspace) return [];
    const resolved = await securePath(s.workspace, p);
    return (await fs.readdir(resolved, { withFileTypes: true }))
      .filter((e) => !e.isSymbolicLink())
      .slice(0, 500)
      .map((e) => ({
        name: e.name,
        path: path.relative(s.workspace, path.join(resolved, e.name)),
        directory: e.isDirectory(),
      }))
      .sort(
        (a, b) =>
          Number(b.directory) - Number(a.directory) ||
          a.name.localeCompare(b.name),
      );
  });
  register("approve", (id: string, d: Decision) => {
    if (!["once", "session", "deny"].includes(d) || pending?.id !== id)
      throw new Error("Approval expired.");
    pending.resolve(d);
  });
  register("stop", () => {
    active?.abort();
    pending?.resolve("deny");
  });
  register("models", async () => {
    idle();
    return fetchModels(
      validate(store.settings, false),
      store.key(),
      AbortSignal.timeout(20000),
    );
  });
  register("test", async () => {
    idle();
    const settings = validate(store.settings);
    const controller = new AbortController();
    active = controller;
    try {
      return await checkCapabilities(
        settings,
        store.key(),
        controller.signal,
        true,
      );
    } finally {
      active = null;
      emit({ type: "done" });
    }
  });
  register("send", async (id: string, message: string) => {
    idle();
    const s = session(id);
    if (
      typeof message !== "string" ||
      !message.trim() ||
      message.length > 100000
    )
      throw new Error("Message must contain 1–100,000 characters.");
    const settings = validate(store.settings),
      key = store.key();
    // Keyless local endpoints (for example Ollama) are supported; the server validates authentication.
    s.messages.push({ role: "user", content: message });
    if (s.messages.filter((m) => m.role === "user").length === 1)
      s.title = message.slice(0, 48);
    s.updatedAt = new Date().toISOString();
    const controller = new AbortController();
    active = controller;
    try {
      await store.save();
    } catch (e) {
      active = null;
      throw e;
    }
    let runner = runners.get(id);
    if (!runner) {
      runner = new ToolRunner(
        s.workspace,
        settings,
        (a) => approval(a, active!.signal),
        async () => {
          if (s.workspace) return s.workspace;
          const documents = app.getPath("documents");
          const parent = await securePath(documents, "OmniAgent Projects");
          await fs.mkdir(parent, { recursive: true });
          await securePath(documents, "OmniAgent Projects");
          const prefix =
            s.title
              .replace(/[^a-zA-Z0-9 _-]/g, "")
              .trim()
              .slice(0, 32) || "Project";
          s.workspace = await fs.mkdtemp(path.join(parent, prefix + "-"));
          await store.save();
          emit({ type: "session", session: s });
          return s.workspace;
        },
      );
      runners.set(id, runner);
    }
    emit({ type: "session", session: s });
    void (async () => {
      let mode = settings.mode;
      let streamText = false;
      if (mode === "auto") {
        emit({
          type: "notice",
          message:
            "Checking this model before executing any actions. Small synthetic probes may use provider quota.",
        });
        const report = await checkCapabilities(
          settings,
          key,
          controller.signal,
        );
        if (!report.recommended) {
          const failed = Object.values(report.checks).find((c) => c.error);
          throw new ProviderError(
            failed?.error ?? {
              code: "incompatible",
              message:
                "No compatible mode was verified. Check Settings for individual capability results.",
            },
          );
        }
        mode = report.recommended;
        streamText = report.checks.stream.status === "pass";
      }
      emit({
        type: "notice",
        message:
          mode === "chat"
            ? "Chat-only mode: file editing and terminal execution are unavailable."
            : `Using ${mode}. Approval and workspace checks remain enabled.`,
      });
      await runAgent(
        s,
        settings,
        key,
        runner!,
        controller.signal,
        emit,
        () => store.save(),
        mode,
        streamText,
      );
    })()
      .catch((e) => {
        const info = errorInfo(e, key);
        emit({
          type: "error",
          message: controller.signal.aborted ? "Stopped by you." : info.message,
          details: info.details,
          code: info.code,
        });
      })
      .finally(async () => {
        pending?.resolve("deny");
        try {
          await store.save();
        } catch {
          emit({
            type: "error",
            message: "Could not save conversation to disk.",
          });
        }
        active = null;
        emit({ type: "session", session: s });
        emit({ type: "done" });
      });
  });
}
app
  .whenReady()
  .then(async () => {
    store = new Store(app.getPath("userData"));
    await store.load();
    for (const report of store.capabilities) {
      if (
        report.baseURL === store.settings.baseURL &&
        report.recommended &&
        report.model === store.settings.model &&
        Date.now() - Date.parse(report.checkedAt) < 30 * 60 * 1000
      )
        capabilityCache.set(reportKey(store.settings), report);
    }
    win = new BrowserWindow({
      width: 1440,
      height: 950,
      minWidth: 900,
      minHeight: 650,
      backgroundColor: "#0b0e14",
      title: "OmniAgent",
      webPreferences: {
        preload: path.join(here, "preload.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
      },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (e) => e.preventDefault());
    win.webContents.session.setPermissionRequestHandler(
      (_web, _permission, callback) => callback(false),
    );
    setup();
    if (process.env.OMNI_DEV === "1" && !app.isPackaged)
      await win.loadURL("http://127.0.0.1:5173");
    else await win.loadFile(path.join(here, "../../dist/index.html"));
    win.on("close", () => {
      active?.abort();
      pending?.resolve("deny");
    });
  })
  .catch(() => {
    dialog.showErrorBox(
      "OmniAgent startup failed",
      "Could not initialize secure local storage or the application window. Check filesystem permissions and the local state.json file.",
    );
    app.quit();
  });
app.on("window-all-closed", () => app.quit());
