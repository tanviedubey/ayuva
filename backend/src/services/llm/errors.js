export class LlmError extends Error {
  constructor(code, message, detail) { super(message); this.code = code; if (detail) this.detail = detail; }
}
// codes: LLM_DISABLED, LLM_TIMEOUT, LLM_RATE_LIMITED, LLM_UNSUPPORTED_MODEL, LLM_AUTH, LLM_BAD_JSON, LLM_PROVIDER_ERROR
// `detail` is a short provider message for SERVER LOGS ONLY (never contains the API key, never sent to the browser).

export function mapHttpStatus(status, detail) {
  if (status === 429) return new LlmError("LLM_RATE_LIMITED", "LLM provider rate limit.", detail);
  if (status === 404) return new LlmError("LLM_UNSUPPORTED_MODEL", "LLM model not supported.", detail);
  if (status === 401 || status === 403 || (status === 400 && /api key|API_KEY_INVALID|permission/i.test(detail ?? ""))) return new LlmError("LLM_AUTH", "LLM API key was rejected.", detail);
  return new LlmError("LLM_PROVIDER_ERROR", `LLM provider returned ${status}.`, detail);
}

/** Best-effort: pull a short, safe message out of a provider error body. */
export async function readErrorDetail(res) {
  try {
    const body = await res.json();
    const m = body?.error?.message ?? body?.message;
    return typeof m === "string" ? m.replace(/AIza[0-9A-Za-z_-]{20,}|sk-[A-Za-z0-9_-]{20,}/g, "[redacted]").slice(0, 300) : undefined;
  } catch { return undefined; }
}
