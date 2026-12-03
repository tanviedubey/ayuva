import { mapHttpStatus, readErrorDetail } from "../errors.js";

export const openaiProvider = {
  async call({ cfg, fetchImpl, signal, system, user, messages, json = true, temperature = 0.2 }) {
    const turns = messages?.length ? messages : [{ role: "user", content: user }];
    const res = await fetchImpl("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      signal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify({
        model: cfg.model,
        temperature,
        ...(json ? { response_format: { type: "json_object" } } : {}),
        messages: [{ role: "system", content: system }, ...turns.map((m) => ({ role: m.role === "assistant" ? "assistant" : "user", content: m.content }))],
      }),
    });
    if (!res.ok) throw mapHttpStatus(res.status, await readErrorDetail(res));
    const data = await res.json();
    return data?.choices?.[0]?.message?.content ?? "";
  },
};
