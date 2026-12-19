import type {
  CapabilityCheck,
  CapabilityReport,
  Settings,
  Message,
  ActiveMode,
} from "../shared/types.js";
import { completion, fetchModels } from "./provider.js";
import { errorInfo, ProviderError } from "./errors.js";
import {
  parseStructured,
  structuredPrompt,
  type ToolDefinition,
} from "./tool-schema.js";
export const probeTool: ToolDefinition = {
  type: "function",
  function: {
    name: "compatibility_probe",
    description:
      "Harmless capability test. Return the exact supplied nonce. No filesystem or shell access.",
    parameters: {
      type: "object",
      properties: { nonce: { type: "string" } },
      required: ["nonce"],
      additionalProperties: false,
    },
  },
};
export function reportKey(s: Settings) {
  return JSON.stringify([
    s.baseURL.replace(/\/+$/, ""),
    s.model,
    s.provider,
    s.tokenParameter,
    s.temperature,
    s.maxTokens,
    s.requestTimeout,
  ]);
}
export function recommendedMode(
  checks: CapabilityReport["checks"],
): ActiveMode | null {
  if (checks.nativeStream.status === "pass") return "native-stream";
  if (checks.native.status === "pass") return "native";
  if (checks.structured.status === "pass") return "structured";
  if (checks.text.status === "pass" || checks.stream.status === "pass")
    return "chat";
  return null;
}
export async function detectCapabilities(
  settings: Settings,
  key: string,
  signal: AbortSignal,
  progress: (message: string) => void = () => {},
): Promise<CapabilityReport> {
  const unknown = (): CapabilityCheck => ({
    status: "unknown",
    summary: "Not tested.",
  });
  const checks: CapabilityReport["checks"] = {
    authentication: unknown(),
    model: unknown(),
    text: unknown(),
    stream: unknown(),
    native: unknown(),
    nativeStream: unknown(),
    structured: unknown(),
    quota: unknown(),
  };
  let halt = false,
    completionSucceeded = false;
  const limited = {
    ...settings,
    requestTimeout: Math.min(settings.requestTimeout ?? 120, 45),
  };
  async function check(
    name: keyof typeof checks,
    label: string,
    fn: () => Promise<string>,
  ) {
    signal.throwIfAborted();
    if (halt) {
      checks[name] = {
        status: "unknown",
        summary:
          "Skipped after a connection, provider availability, authentication, or quota failure to avoid unnecessary requests.",
      };
      return;
    }
    progress(`Checking ${label}…`);
    try {
      checks[name] = { status: "pass", summary: await fn() };
    } catch (e) {
      if (signal.aborted) throw e;
      const info = errorInfo(e, key);
      checks[name] = { status: "fail", summary: info.message, error: info };
      if (
        [
          "authentication",
          "quota",
          "rate_limit",
          "network",
          "dns",
          "timeout",
          "provider_unavailable",
          "route_unavailable",
          "catalog_unavailable",
        ].includes(info.code)
      ) {
        halt = true;
        if (info.code === "catalog_unavailable") checks.model = checks[name];
        if (info.code === "authentication")
          checks.authentication = checks[name];
        else if (["quota", "rate_limit"].includes(info.code))
          checks.quota = checks[name];
      }
    }
  }
  const textMessages: Message[] = [
    { role: "user", content: "Reply with the single word OK." },
  ];
  const ask = (messages: Message[], tools: ToolDefinition[], stream: boolean) =>
    completion(limited, key, messages, tools, signal, () => {}, {
      stream,
      maxTokens: Math.min(settings.maxTokens, 512),
    });
  await check("model", "model availability", async () => {
    const models = await fetchModels(limited, key, signal);
    if (!models.some((m) => m.id === settings.model))
      throw new ProviderError({
        code: "model_unlisted",
        message:
          "Model ID was not listed. Some providers hide models; inference checks will still test this exact ID.",
      });
    return "Exact model ID is listed.";
  });
  for (const [name, stream] of [
    ["text", false],
    ["stream", true],
  ] as const)
    await check(
      name,
      stream ? "streaming text" : "basic conversation",
      async () => {
        const m = await ask(textMessages, [], stream);
        if (m.tool_calls?.length || !m.content?.trim())
          throw new Error("Expected plain text without tools.");
        completionSucceeded = true;
        return stream
          ? "Received a complete SSE text response."
          : "Received a text response without tools.";
      },
    );
  for (const [name, stream] of [
    ["native", false],
    ["nativeStream", true],
  ] as const)
    await check(
      name,
      stream
        ? "streaming function round trip"
        : "non-streaming function round trip",
      async () => {
        const nonce = crypto.randomUUID();
        const messages: Message[] = [
          {
            role: "user",
            content: `Call compatibility_probe exactly once with nonce "${nonce}". After receiving its result, reply with the exact marker from that result and do not call again.`,
          },
        ];
        const m = await ask(messages, [probeTool], stream);
        completionSucceeded = true;
        const c = m.tool_calls?.[0];
        if (
          m.tool_calls?.length !== 1 ||
          c?.function.name !== "compatibility_probe"
        )
          throw new Error(
            "The model did not return the requested native function call. Native tools are not verified.",
          );
        let args;
        try {
          args = JSON.parse(c.function.arguments);
        } catch {
          throw new Error("Native tool arguments were not valid JSON.");
        }
        if (Object.keys(args ?? {}).length !== 1 || args.nonce !== nonce)
          throw new Error("Native function arguments failed the nonce check.");
        const marker = `ACK-${nonce}`;
        const final = await ask(
          [
            ...messages,
            m,
            { role: "tool", tool_call_id: c.id, content: marker },
          ],
          [probeTool],
          stream,
        );
        if (final.tool_calls?.length || !final.content?.includes(marker))
          throw new Error(
            "Native function result round trip was not verified.",
          );
        return "Verified function schema, arguments, call ID, tool result, and final answer. No real tool ran.";
      },
    );
  await check("structured", "validated JSON tool round trip", async () => {
    const nonce = crypto.randomUUID();
    const messages: Message[] = [
      { role: "system", content: structuredPrompt([probeTool]) },
      {
        role: "user",
        content: `Propose compatibility_probe with nonce "${nonce}" using type tool_calls. After its result reply with type final and include the exact ACK marker.`,
      },
    ];
    const first = await ask(messages, [], false);
    if (first.tool_calls?.length)
      throw new Error("Unexpected native calls in structured mode.");
    const parsed = parseStructured(first.content ?? "", [probeTool]);
    if (
      parsed.type !== "tool_calls" ||
      parsed.calls?.length !== 1 ||
      parsed.calls[0].arguments.nonce !== nonce
    )
      throw new Error("Structured JSON action did not match the probe.");
    const marker = `ACK-${nonce}`;
    const final = await ask(
      [
        ...messages,
        { role: "assistant", content: first.content },
        {
          role: "user",
          content: JSON.stringify({
            tool_results: [{ name: "compatibility_probe", result: marker }],
          }),
        },
      ],
      [],
      false,
    );
    const answer = parseStructured(final.content ?? "", [probeTool]);
    if (
      final.tool_calls?.length ||
      answer.type !== "final" ||
      !answer.message.includes(marker)
    )
      throw new Error("Structured JSON result round trip was not verified.");
    completionSucceeded = true;
    return "Validated action and final JSON against strict schemas. No real tool ran.";
  });
  if (completionSucceeded && checks.authentication.status !== "fail") {
    checks.authentication = {
      status: "pass",
      summary: key
        ? "Authenticated inference succeeded."
        : "Inference succeeded without a key (local/public endpoint).",
    };
    if (checks.model.status !== "pass")
      checks.model = {
        status: "pass",
        summary:
          "Exact model ID accepted for inference (model listing may be unavailable).",
      };
  }
  if (checks.quota.status === "unknown")
    checks.quota = {
      status: "unknown",
      summary: completionSucceeded
        ? "No quota/rate-limit error observed. Remaining allowance and price are not exposed by these checks."
        : "No reliable quota information available.",
    };
  return {
    baseURL: settings.baseURL,
    model: settings.model,
    checkedAt: new Date().toISOString(),
    checks,
    recommended:
      halt ||
      checks.authentication.status === "fail" ||
      checks.quota.status === "fail"
        ? null
        : recommendedMode(checks),
  };
}
