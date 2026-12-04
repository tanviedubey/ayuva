import { mapHttpStatus, readErrorDetail, LlmError } from "../errors.js";

/**
 * `messages` is an ordered list of { role: "user" | "assistant", content }. When it is absent the single `user` string is used.
 * `json` = true asks for a JSON object (guided summaries); false returns free text (conversation).
 */
export const geminiProvider = {
  async call({ cfg, fetchImpl, signal, system, user, messages, json = true, temperature = 0.2 }) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cfg.model)}:generateContent`;
    const turns = messages?.length ? messages : [{ role: "user", content: user }];
    const res = await fetchImpl(url, {
      method: "POST",
      signal,
      headers: { "Content-Type": "application/json", "x-goog-api-key": cfg.apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: turns.map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] })),
        // 2.5+/3.x models spend part of this budget on internal "thinking"; a small cap truncates the answer mid-way.
        generationConfig: { ...(json ? { responseMimeType: "application/json" } : {}), temperature, maxOutputTokens: 8192 },
      }),
    });
    if (!res.ok) throw mapHttpStatus(res.status, await readErrorDetail(res));
    const data = await res.json();
    const cand = data?.candidates?.[0];
    if (!cand) {
      const why = data?.promptFeedback?.blockReason;
      throw new LlmError("LLM_BAD_JSON", "Provider returned no candidates.", why ? `blocked: ${why}` : "empty candidates");
    }
    // Skip "thought" parts if the model returns them.
    const text = (cand.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? "").join("");
    if (cand.finishReason && cand.finishReason !== "STOP" && !text.trim()) {
      throw new LlmError("LLM_BAD_JSON", "Provider returned no text.", `finishReason=${cand.finishReason}`);
    }
    return text;
  },
};
