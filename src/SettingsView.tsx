import { useEffect, useState } from "react";
import {
  modeLabels,
  type CapabilityReport,
  type ModelInfo,
  type Settings,
  type State,
} from "../shared/types";
import { providers } from "../shared/providers";
import { displayError } from "./errors";
const api = window.omni;
const labels: Record<keyof CapabilityReport["checks"], string> = {
  authentication: "API authentication",
  model: "Exact model availability",
  text: "Basic conversation",
  stream: "Streaming text",
  native: "Native functions · non-streaming",
  nativeStream: "Native functions · streaming",
  structured: "Validated JSON tools",
  quota: "Rate limits / quota",
};
export default function SettingsView({
  state,
  onClose,
  onSaved,
}: {
  state: State;
  onClose: () => void;
  onSaved: (s: State) => void;
}) {
  const [s, setS] = useState({ ...state.settings }),
    [key, setKey] = useState(""),
    [keyChanged, setKeyChanged] = useState(false),
    [models, setModels] = useState<ModelInfo[]>([]),
    [query, setQuery] = useState(""),
    [status, setStatus] = useState(""),
    [technical, setTechnical] = useState(""),
    [busy, setBusy] = useState(false),
    [report, setReport] = useState<CapabilityReport | undefined>(
      state.capabilities?.find(
        (r) =>
          r.baseURL === state.settings.baseURL &&
          r.model === state.settings.model,
      ),
    );
  useEffect(
    () =>
      api.onEvent((e) => {
        if (e.type === "notice") setStatus(e.message);
      }),
    [],
  );
  const field = (k: keyof Settings, value: unknown) => {
    setS((v) => ({ ...v, [k]: value }));
    if (
      ![
        "systemPrompt",
        "autoApprove",
        "allowDestructive",
        "mode",
        "maxIterations",
      ].includes(k)
    )
      setReport(undefined);
  };
  const act = async (type: "save" | "models" | "test") => {
    setBusy(true);
    setStatus(
      type === "models"
        ? "Fetching models…"
        : type === "test"
          ? "Checking connection…"
          : "Saving settings…",
    );
    setTechnical("");
    try {
      const saved = await api.saveSettings(s, keyChanged ? key : undefined);
      onSaved(saved);
      setKey("");
      setKeyChanged(false);
      if (type === "models") {
        const fetched = await api.models();
        setModels(fetched);
        setQuery("");
        setStatus(
          `${fetched.length} models fetched. Search and select an exact model ID below.`,
        );
      } else if (type === "test") {
        const tested = await api.test();
        setReport(tested);
        onSaved(await api.state());
        setStatus(
          tested.recommended
            ? `Checks complete. Recommended: ${modeLabels[tested.recommended]}.`
            : (tested.checks.text.error?.message ??
                "No compatible mode was verified. See the individual results."),
        );
      } else {
        setStatus("Settings saved securely.");
        onClose();
      }
    } catch (e) {
      const info = displayError(e);
      setStatus(info.message);
      setTechnical(info.details ?? "");
    } finally {
      setBusy(false);
    }
  };
  const filtered = models.filter((m) =>
    `${m.id} ${m.name ?? ""} ${m.provider ?? ""}`
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  const compatible = (id: string) => {
    const r =
      id === report?.model
        ? report
        : state.capabilities?.find(
            (c) => c.baseURL === s.baseURL && c.model === id,
          );
    return r?.recommended ? modeLabels[r.recommended] : "Not tested";
  };
  return (
    <div className="overlay">
      <section
        className="modal settings"
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
      >
        <div className="flex justify-between items-center">
          <div>
            <p className="eyebrow">YOUR PROVIDER, YOUR CONTROL</p>
            <h2>Settings</h2>
          </div>
          <button disabled={busy} onClick={onClose} aria-label="Close settings">
            ✕
          </button>
        </div>
        <fieldset disabled={busy} className="grid grid-cols-2 gap-4 mt-5">
          <label className="col-span-2">
            Provider preset
            <select
              aria-label="Provider preset"
              value={s.provider}
              onChange={(e) => {
                const p = providers.find((p) => p.id === e.target.value)!;
                setS((v) => ({
                  ...v,
                  provider: p.id,
                  baseURL: p.baseURL || v.baseURL,
                  model: p.id === v.provider ? v.model : "",
                }));
                setModels([]);
                setReport(undefined);
              }}
            >
              {providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <small>{providers.find((p) => p.id === s.provider)?.note}</small>
          </label>
          <label className="col-span-2">
            Base URL
            <input
              aria-label="Base URL"
              value={s.baseURL}
              onChange={(e) => field("baseURL", e.target.value)}
            />
            <small>
              API root. Only localhost endpoints may use HTTP. Changing host
              requires the appropriate key.
            </small>
          </label>
          <label className="col-span-2">
            API key
            <input
              aria-label="API key"
              type="password"
              autoComplete="off"
              value={key}
              placeholder={
                state.hasKey
                  ? "Stored securely • leave untouched to keep"
                  : "Provider key (optional for local Ollama)"
              }
              onChange={(e) => {
                setKey(e.target.value);
                setKeyChanged(true);
                setReport(undefined);
              }}
            />
            <small>
              {keyChanged && !key
                ? "Saving will remove the stored key."
                : "Encrypted credential storage is preserved. Keys are not shown in diagnostics."}
            </small>
          </label>
          <div className="col-span-2">
            <label>
              Model · exact ID / manual entry
              <input
                aria-label="Model"
                value={s.model}
                onChange={(e) => field("model", e.target.value)}
                placeholder="Fetch models first, or type an exact model ID"
              />
            </label>
            <button className="mt-2" onClick={() => void act("models")}>
              {models.length ? "Refresh models" : "Fetch models"}
            </button>
            <small>
              No model name is required to fetch the list. Provider metadata is
              not a compatibility or pricing guarantee.
            </small>
            {models.length > 0 && (
              <div className="model-picker">
                <input
                  aria-label="Search models"
                  placeholder="Search model IDs or providers…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                <select
                  aria-label="Available models"
                  size={Math.min(7, Math.max(2, filtered.length))}
                  value={s.model}
                  onChange={(e) => field("model", e.target.value)}
                >
                  {filtered.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.id} · {m.provider ?? "Provider unspecified"} ·{" "}
                      {compatible(m.id)}
                      {m.toolsAdvertised ? " · tools advertised" : ""}
                    </option>
                  ))}
                </select>
                <small>
                  {filtered.length} matching models. Selected:{" "}
                  {s.model || "none"}
                </small>
              </div>
            )}
          </div>
          <label className="col-span-2">
            Execution mode
            <select
              aria-label="Execution mode"
              value={s.mode}
              onChange={(e) => field("mode", e.target.value)}
            >
              {Object.entries(modeLabels).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            <small>
              Automatic runs small synthetic checks before the first task, then
              caches results for 30 minutes. No filesystem or shell action runs
              during checks. Manual modes never silently switch modes.
            </small>
          </label>
          <label>
            Temperature
            <input
              type="number"
              min="0"
              max="2"
              step="0.1"
              value={s.temperature}
              onChange={(e) => field("temperature", Number(e.target.value))}
            />
          </label>
          <label>
            Max tokens
            <input
              type="number"
              min="1"
              max="200000"
              value={s.maxTokens}
              onChange={(e) => field("maxTokens", Number(e.target.value))}
            />
          </label>
          <label>
            Max iterations
            <input
              type="number"
              min="1"
              max="100"
              value={s.maxIterations}
              onChange={(e) => field("maxIterations", Number(e.target.value))}
            />
          </label>
          <label>
            Request timeout (seconds)
            <input
              type="number"
              min="10"
              max="300"
              value={s.requestTimeout}
              onChange={(e) => field("requestTimeout", Number(e.target.value))}
            />
          </label>
          <label className="col-span-2">
            Token parameter
            <select
              value={s.tokenParameter}
              onChange={(e) => field("tokenParameter", e.target.value)}
            >
              <option value="auto">Automatic by model</option>
              <option value="max_tokens">max_tokens</option>
              <option value="max_completion_tokens">
                max_completion_tokens
              </option>
            </select>
          </label>
          <label className="col-span-2">
            System prompt override
            <textarea
              rows={3}
              value={s.systemPrompt}
              onChange={(e) => field("systemPrompt", e.target.value)}
              placeholder="Leave empty to use the careful workspace-aware prompt."
            />
          </label>
          <div className="col-span-2 warning">
            <label className="check">
              <input
                type="checkbox"
                checked={s.autoApprove}
                onChange={(e) => field("autoApprove", e.target.checked)}
              />
              Full access — approve actions automatically
            </label>
            <small>
              Warning: permits file changes and shell commands without asking.
              Commands have your OS user permissions.
            </small>
            <label className="check mt-3">
              <input
                type="checkbox"
                checked={s.allowDestructive}
                onChange={(e) => field("allowDestructive", e.target.checked)}
              />
              Override destructive-command blocking
            </label>
            <small>
              Recognized dangerous commands still require an explicit approval
              every time. No automatic undo is available.
            </small>
          </div>
        </fieldset>
        <div className="capabilities">
          <h3>Compatibility results</h3>
          {report ? (
            <>
              <small>
                Checked {new Date(report.checkedAt).toLocaleString()} ·{" "}
                {report.model}. Results apply to this route at that time.
              </small>
              {Object.entries(report.checks).map(([name, result]) => (
                <div className="capability-row" key={name}>
                  <div>
                    <strong>{labels[name as keyof typeof labels]}</strong>
                    <span className={`badge ${result.status}`}>
                      {result.status === "pass"
                        ? "Verified"
                        : result.status === "fail"
                          ? "Failed"
                          : "Unknown"}
                    </span>
                  </div>
                  <small>{result.summary}</small>
                  {result.error?.details && (
                    <details>
                      <summary>Technical details</summary>
                      <pre>{result.error.details}</pre>
                    </details>
                  )}
                </div>
              ))}
              <p className="mode-note">
                Coding agent:{" "}
                {report.recommended === "chat"
                  ? "Unavailable on verified modes; chat only."
                  : report.recommended
                    ? modeLabels[report.recommended]
                    : "Not verified."}
              </p>
            </>
          ) : (
            <small>
              No current test results. A successful basic text response does not
              verify coding-agent support.
            </small>
          )}
        </div>
        <p role="status" className="status feedback">
          {status}
        </p>
        {technical && (
          <details className="technical">
            <summary>Technical details (sanitized)</summary>
            <pre>{technical}</pre>
          </details>
        )}
        <small className="mb-3">
          Checks use up to 8 small completion requests plus model listing
          (maximum 512 output tokens per request). Provider charges/quotas may
          apply. No automatic request retries or replay of actions.
        </small>
        <div className="flex justify-end gap-2">
          {busy && (
            <button onClick={() => void api.stop()}>Cancel checks</button>
          )}
          <button
            disabled={busy || !s.model.trim()}
            onClick={() => void act("test")}
          >
            Save & check compatibility
          </button>
          <button
            className="primary"
            disabled={busy}
            onClick={() => void act("save")}
          >
            Save settings
          </button>
        </div>
      </section>
    </div>
  );
}
