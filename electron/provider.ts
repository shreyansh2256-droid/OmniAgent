import type {
  Message,
  Settings,
  ToolCall,
  ModelInfo,
} from "../shared/types.js";
import { ProviderError, providerFailure } from "./errors.js";
import type { ToolDefinition } from "./tool-schema.js";
export function endpoint(base: string, path: string) {
  const u = new URL(base);
  if (
    !["http:", "https:"].includes(u.protocol) ||
    u.username ||
    u.password ||
    u.search ||
    u.hash
  )
    throw new Error(
      "Base URL must be an HTTP(S) API URL without credentials, query, or fragment.",
    );
  if (
    u.protocol === "http:" &&
    !["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)
  )
    throw new Error("Remote providers require HTTPS to protect your API key.");
  return base.replace(/\/+$/, "") + path;
}
export async function readBody(
  response: Response,
  limit = 2_000_000,
): Promise<string> {
  if (!response.body) throw new Error("Provider returned an empty response.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "",
    size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit)
        throw new Error("Provider response exceeded the safety size limit.");
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
export async function request(
  settings: Settings,
  key: string,
  path: string,
  signal: AbortSignal,
  body?: unknown,
): Promise<Response> {
  const combined = AbortSignal.any([
    signal,
    AbortSignal.timeout((settings.requestTimeout ?? 120) * 1000),
  ]);
  let response: Response;
  try {
    response = await fetch(endpoint(settings.baseURL, path), {
      method: body ? "POST" : "GET",
      headers: {
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: combined,
      redirect: "error",
    });
  } catch {
    if (combined.aborted) throw combined.reason;
    throw new ProviderError({
      code: "network",
      message:
        "Cannot reach the provider. Check that the gateway is running and the Base URL, network, and TLS certificate are correct.",
    });
  }
  if (!response.ok) {
    let raw: string;
    try {
      raw = await readBody(response, 64000);
    } catch {
      raw = "Provider error body unavailable or too large.";
    }
    throw providerFailure(
      response.status,
      raw,
      key,
      response.headers.get("retry-after") ?? undefined,
    );
  }
  return response;
}
export interface CompletionOptions {
  stream?: boolean;
  maxTokens?: number;
}
export function buildPayload(
  settings: Settings,
  messages: Message[],
  tools: ToolDefinition[],
  options: CompletionOptions = {},
) {
  const reasoning = /^(o\d(?:-|$)|gpt-5(?:[.-]|$))/i.test(
    settings.model.split("/").at(-1) ?? "",
  );
  const tokenField =
    settings.tokenParameter === "auto" || !settings.tokenParameter
      ? reasoning
        ? "max_completion_tokens"
        : "max_tokens"
      : settings.tokenParameter;
  const deepseek =
    settings.provider === "deepseek" &&
    new URL(settings.baseURL).hostname === "api.deepseek.com";
  return {
    model: settings.model,
    messages,
    ...(tools.length ? { tools } : {}),
    stream: options.stream ?? true,
    ...(!reasoning ? { temperature: settings.temperature } : {}),
    [tokenField]: options.maxTokens ?? settings.maxTokens,
    ...(deepseek ? { thinking: { type: "disabled" } } : {}),
  };
}
function checkFinish(reason: unknown) {
  if (reason === "length")
    throw new ProviderError({
      code: "token_limit",
      message:
        "The model reached the output token limit. Increase Max tokens before trying again.",
    });
  if (reason === "content_filter")
    throw new ProviderError({
      code: "filtered",
      message: "The provider filtered this response.",
    });
}
function normalizedCall(t: any): ToolCall {
  if (t?.type !== undefined && t.type !== "function")
    throw new Error("Unsupported returned tool type; no action was executed.");
  if (
    typeof t?.id !== "string" ||
    !t.id ||
    t.id.length > 256 ||
    typeof t.function?.name !== "string" ||
    !t.function.name ||
    typeof t.function.arguments !== "string"
  )
    throw new Error(
      "Provider returned incomplete tool calls. No action was executed.",
    );
  return {
    id: t.id,
    type: "function",
    function: { name: t.function.name, arguments: t.function.arguments },
    ...(t.extra_content && typeof t.extra_content === "object"
      ? { extra_content: t.extra_content }
      : {}),
  };
}
function message(
  content: string | null,
  calls: unknown[],
  reasoning: string,
  extra?: Record<string, unknown>,
): Message {
  if (calls.length > 8)
    throw new Error(
      "Provider proposed too many tool calls in one response (maximum 8).",
    );
  const list = calls.map(normalizedCall);
  if (new Set(list.map((t) => t.id)).size !== list.length)
    throw new Error(
      "Provider returned duplicate tool call IDs. No action was executed.",
    );
  if (!content?.trim() && !list.length)
    throw new Error(
      "Provider returned no text or tool calls. Try more output tokens or a different model.",
    );
  return {
    role: "assistant",
    content: content || null,
    ...(list.length ? { tool_calls: list } : {}),
    ...(reasoning ? { reasoning_content: reasoning } : {}),
    ...(extra ? { extra_content: extra } : {}),
  };
}
export async function completion(
  settings: Settings,
  key: string,
  messages: Message[],
  tools: ToolDefinition[],
  signal: AbortSignal,
  onDelta: (s: string) => void,
  options: CompletionOptions = {},
): Promise<Message> {
  const stream = options.stream ?? true;
  const r = await request(
    settings,
    key,
    "/chat/completions",
    signal,
    buildPayload(settings, messages, tools, options),
  );
  if (!stream) {
    let j: any;
    try {
      j = JSON.parse(await readBody(r));
    } catch (e) {
      if (e instanceof SyntaxError)
        throw new Error("Provider returned invalid JSON.");
      throw e;
    }
    if (j.error) throw providerFailure(400, JSON.stringify(j), key);
    const c = j.choices?.[0];
    if (!c?.message)
      throw new Error("Provider response has no assistant message.");
    checkFinish(c.finish_reason);
    const m = c.message;
    if (
      m.content !== null &&
      m.content !== undefined &&
      typeof m.content !== "string"
    )
      throw new Error("Unsupported assistant content format.");
    if (m.tool_calls !== undefined && !Array.isArray(m.tool_calls))
      throw new Error("Invalid tool call list.");
    return message(
      m.content ?? null,
      m.tool_calls ?? [],
      m.reasoning_content ?? "",
      m.extra_content,
    );
  }
  if (!r.headers.get("content-type")?.includes("text/event-stream")) {
    await r.body?.cancel();
    throw new ProviderError({
      code: "unsupported_stream",
      message:
        "The provider did not return an SSE stream. Select non-streaming mode or run compatibility checks.",
    });
  }
  if (!r.body) throw new Error("Provider returned no streaming response.");
  const reader = r.body.getReader(),
    decoder = new TextDecoder();
  let buffer = "",
    content = "",
    reasoning = "",
    finished = false,
    reason = "",
    size = 0;
  let extra: Record<string, unknown> | undefined;
  const calls = new Map<number, any>();
  const event = (block: string) => {
    const data = block
      .split("\n")
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trimStart())
      .join("\n");
    if (!data) return;
    if (data === "[DONE]") {
      finished = true;
      return;
    }
    let j: any;
    try {
      j = JSON.parse(data);
    } catch {
      throw new Error("Provider returned invalid streaming JSON.");
    }
    if (j.error) throw providerFailure(400, JSON.stringify(j), key);
    const c = j.choices?.[0];
    if (!c) return;
    if (c.finish_reason) {
      finished = true;
      reason = c.finish_reason;
    }
    const d = c.delta ?? {};
    if (typeof d.content === "string") {
      content += d.content;
      onDelta(d.content);
    }
    if (typeof d.reasoning_content === "string")
      reasoning += d.reasoning_content;
    if (d.extra_content) extra = { ...extra, ...d.extra_content };
    for (const t of d.tool_calls ?? []) {
      const index = t.index;
      if (!Number.isInteger(index) || index < 0 || index > 7)
        throw new Error("Invalid streaming tool index.");
      const old = calls.get(index) ?? {
        id: "",
        type: "function",
        function: { name: "", arguments: "" },
      };
      if (t.type && t.type !== "function")
        throw new Error("Unsupported returned tool type.");
      if (t.id) old.id = old.id === t.id ? old.id : old.id + t.id;
      if (t.function?.name)
        old.function.name =
          old.function.name === t.function.name
            ? old.function.name
            : old.function.name + t.function.name;
      if (t.function?.arguments !== undefined) {
        if (typeof t.function.arguments !== "string")
          throw new Error("Invalid streaming tool arguments.");
        old.function.arguments += t.function.arguments;
      }
      if (t.extra_content)
        old.extra_content = { ...old.extra_content, ...t.extra_content };
      calls.set(index, old);
    }
  };
  try {
    while (true) {
      const { value, done } = await reader.read();
      size += value?.length ?? 0;
      if (size > 2_000_000)
        throw new Error("Provider response exceeded the safety size limit.");
      buffer = (buffer + decoder.decode(value, { stream: !done })).replace(
        /\r\n/g,
        "\n",
      );
      let i;
      while ((i = buffer.indexOf("\n\n")) >= 0) {
        event(buffer.slice(0, i));
        buffer = buffer.slice(i + 2);
      }
      if (done || finished) {
        if (buffer.trim()) event(buffer);
        break;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (!finished)
    throw new Error(
      "Provider stream ended early. No partial tool call was executed.",
    );
  checkFinish(reason);
  return message(
    content,
    [...calls.entries()].sort((a, b) => a[0] - b[0]).map((x) => x[1]),
    reasoning,
    extra,
  );
}
export async function fetchModels(
  settings: Settings,
  key: string,
  signal: AbortSignal,
): Promise<ModelInfo[]> {
  const r = await request(settings, key, "/models", signal);
  let j: any;
  try {
    j = JSON.parse(await readBody(r, 8_000_000));
  } catch {
    throw new Error(
      "The models endpoint returned invalid JSON. Manual model entry is still available.",
    );
  }
  if (!Array.isArray(j.data))
    throw new Error(
      "The models endpoint did not return an OpenAI-compatible data list. Enter a model ID manually.",
    );
  return j.data
    .filter((m: any) => typeof m.id === "string")
    .map((m: any) => ({
      id: m.id,
      ...(typeof m.name === "string" ? { name: m.name } : {}),
      ...(typeof m.owned_by === "string"
        ? { provider: m.owned_by }
        : m.id.includes("/")
          ? { provider: m.id.split("/")[0] }
          : {}),
      ...(Array.isArray(m.supported_parameters)
        ? { toolsAdvertised: m.supported_parameters.includes("tools") }
        : {}),
    }))
    .sort((a: ModelInfo, b: ModelInfo) => a.id.localeCompare(b.id));
}
