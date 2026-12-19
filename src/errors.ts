import type { ErrorInfo } from "../shared/types";
export function displayError(error: unknown): ErrorInfo {
  const raw = error instanceof Error ? error.message : String(error);
  const index = raw.indexOf("OMNI_ERROR:");
  if (index >= 0) {
    try {
      return JSON.parse(raw.slice(index + "OMNI_ERROR:".length)) as ErrorInfo;
    } catch {
      /* Fall back to the transport message. */
    }
  }
  return { code: "internal", message: raw };
}
