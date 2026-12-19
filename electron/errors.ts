import type { ErrorInfo } from "../shared/types.js";
export function sanitize(text: string, key = ""): string {
  let s = key ? text.split(key).join("[REDACTED]") : text;
  s = s
    .replace(/Bearer\s+[^\s"'\\,}]+/gi, "Bearer [REDACTED]")
    .replace(
      /((?:api[_-]?key|authorization|access_token|refresh_token|password|secret)["']?\s*[:=]\s*["']?)[^\s"',}]+/gi,
      "$1[REDACTED]",
    )
    .replace(/\b(?:sk|AIza)[-_a-zA-Z0-9]{12,}\b/g, "[REDACTED]")
    .replace(/https?:\/\/[^\s"']+/g, (url) => {
      try {
        const u = new URL(url);
        u.username = "";
        u.password = "";
        u.search = "";
        u.hash = "";
        return u.toString();
      } catch {
        return "[URL]";
      }
    });
  return s.slice(0, 2400);
}
export class ProviderError extends Error {
  constructor(public info: ErrorInfo) {
    super(info.message);
    this.name = "ProviderError";
  }
}
export function providerFailure(
  status: number,
  raw: string,
  key: string,
  retryAfter?: string,
): ProviderError {
  let detail: string;
  try {
    const j = JSON.parse(raw);
    detail =
      j.error?.message ??
      j.message ??
      j.error?.code ??
      "Provider returned an error.";
  } catch {
    detail = raw.replace(/<[^>]*>/g, " ").slice(0, 2400);
  }
  const d = String(detail);
  let code = "invalid_request",
    message =
      "The provider rejected the request payload. Review the technical details and run compatibility checks.";
  if (status === 401 || status === 403) {
    code = "authentication";
    message =
      "API key rejected or access denied. Check the key and model permissions.";
  }
  if (
    status === 404 ||
    /model.{0,35}(not found|does not exist|unavailable|invalid)|unknown model|invalid model/i.test(
      d,
    )
  ) {
    code = "model_unavailable";
    message =
      "The model ID is unavailable on this route. Refresh models and select the exact ID.";
  }
  if (/retired|deprecat|decommission|no longer available/i.test(d)) {
    code = "model_retired";
    message =
      "This model appears to have been retired. Refresh models and choose a replacement.";
  }
  if (status === 429) {
    code = "rate_limit";
    message =
      "Provider rate limit exceeded. Wait before trying again; no automatic replay was made.";
  }
  if (
    status === 402 ||
    /insufficient.{0,20}(credit|quota|balance)|quota.{0,20}(exceed|exhaust)|billing|额度不足/i.test(
      d,
    )
  ) {
    code = "quota";
    message =
      "The provider reports insufficient credits or exhausted quota. Check its limits or choose another route.";
  }
  if (status === 400 || status === 422) {
    if (
      /tools?\[|unknown variant.*custom|tool.{0,35}(format|schema|type)|function.{0,35}(unsupported|not support)/i.test(
        d,
      )
    ) {
      code = "unsupported_tools";
      message =
        "This route rejected native function tools. A gateway may be translating the schema. Run compatibility checks or choose validated JSON/chat-only mode.";
    } else if (/stream/i.test(d)) {
      code = "unsupported_stream";
      message = "This route rejected streaming. Test non-streaming mode.";
    }
  }
  if (status >= 500) {
    code = "provider_unavailable";
    message =
      "The provider or gateway is unavailable. Try again later; no action was replayed.";
  }
  if (status >= 500 && /ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(d)) {
    code = "dns";
    message =
      "The gateway could not resolve the provider's hostname. Check connectivity and retry when DNS recovers. No action was replayed.";
  } else if (
    status >= 500 &&
    /无可用渠道|no available channels?|no available upstream/i.test(d)
  ) {
    code = "route_unavailable";
    message =
      "The provider has no available channel for this model. Try again later or select another configured provider/model. No action was replayed.";
  }
  if (status === 400 && /not available in the active live catalog/i.test(d)) {
    code = "catalog_unavailable";
    message =
      "The gateway lists this model but cannot serve it. Choose another model in Settings and check compatibility.";
  }
  return new ProviderError({
    code,
    message,
    status,
    details: sanitize(d, key),
    ...(retryAfter ? { retryAfter: sanitize(retryAfter, key) } : {}),
  });
}
export function errorInfo(error: unknown, key = ""): ErrorInfo {
  if (error instanceof ProviderError)
    return {
      ...error.info,
      message: sanitize(error.info.message, key),
      details: error.info.details
        ? sanitize(error.info.details, key)
        : undefined,
    };
  const e = error as Error;
  if (e?.name === "AbortError")
    return { code: "cancelled", message: "Stopped by you." };
  if (e?.name === "TimeoutError")
    return {
      code: "timeout",
      message:
        "The provider request timed out. No action was replayed. Try a faster model or increase the timeout.",
    };
  return {
    code: "internal",
    message: sanitize(e?.message ?? "Internal application error.", key),
  };
}
