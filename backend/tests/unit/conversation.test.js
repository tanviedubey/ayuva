import test from "node:test";
import assert from "node:assert/strict";
import { detectTopic, matchOption } from "../../src/services/triage-flow.js";
import { chatStep } from "../../src/services/chat.service.js";
import { createLlm } from "../../src/services/llm/adapter.js";
import { fakePool, validModelOutput } from "../helpers/fakePool.js";

const deps = (over = {}) => ({ pool: fakePool(), llm: { enabled: false }, log: { warn() {}, info() {}, error() {} }, audit: async () => {}, ...over });

test("topic detection: word-start matching, no substring false positives", () => {
  assert.equal(detectTopic("what lies ahead"), null);
  assert.equal(detectTopic("heading out soon"), null);
  assert.equal(detectTopic("I need to buy gas for my stove"), null);
  assert.equal(detectTopic("head is paining"), "headache");
  assert.equal(detectTopic("I feel bloated"), "digestion");
  assert.equal(detectTopic("I have a cold"), "cough");
});
test("topic detection: earliest mention wins; Hinglish and Hindi script supported", () => {
  assert.equal(detectTopic("cough and fever"), "cough");
  assert.equal(detectTopic("fever and cough"), "fever");
  assert.equal(detectTopic("mujhe bukhar hai"), "fever");
  assert.equal(detectTopic("khansi aur zukam"), "cough");
  assert.equal(detectTopic("मुझे खांसी है"), "cough");
});
test("option matching: case, number and unambiguous partial text", () => {
  assert.equal(matchOption("dur", "SINCE TODAY")[0], "Since today");
  assert.equal(matchOption("dur", "2")[0], "1 to 3 days");
  assert.equal(matchOption("fluids", "small sips")[0], "Only small sips");
  assert.equal(matchOption("dur", "4"), null);
  assert.equal(matchOption("dur", "banana"), null);
});

test("greeting gets a welcome, out-of-scope gets an honest scope message (no fake advice)", async () => {
  let r = await chatStep({ state: { topic: null }, message: "hello" }, deps());
  assert.match(r.reply, /Ayuva/); assert.ok(r.options.length >= 5);
  r = await chatStep({ state: { topic: null }, message: "my back hurts" }, deps());
  assert.match(r.reply, /don.t have reviewed information/i); assert.equal(r.plan, undefined);
});
test("'thanks' mid-flow re-asks the current question instead of erroring", async () => {
  const d = deps();
  let r = await chatStep({ state: { topic: null }, message: "I have a cough" }, d);
  const asked = r.state.current;
  r = await chatStep({ state: r.state, message: "thanks" }, d);
  assert.equal(r.state.current, asked); assert.ok(r.options.includes("Start over"));
});
test("medicine-dose question is declined but the flow continues", async () => {
  const r = await chatStep({ state: { topic: null }, message: "how much paracetamol should I take for fever" }, deps());
  assert.match(r.reply, /can.t advise on medicine doses/i); assert.equal(r.state.topic, "fever");
});
test("AI enabled but no approved entry -> reason is reported, nothing invented", async () => {
  const d = deps({ pool: fakePool({ entry: null }), llm: { enabled: true, async generateEducationalResponse() { throw new Error("must not be called"); } } });
  let r = await chatStep({ state: { topic: null }, message: "cough" }, d);
  for (const a of ["Since today", "Dry", "None"]) r = await chatStep({ state: r.state, message: a }, d);
  assert.equal(r.plan.origin, "none"); assert.equal(r.fallbackReason, "NO_APPROVED_ENTRY");
});

// ---- Real adapter + real validator with a realistic Gemini response (thinking part first, fenced JSON)
const geminiRes = (parts, finishReason = "STOP") => ({ ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts }, finishReason }] }) });
test("end to end: Gemini thought-part + fenced JSON is accepted and becomes an 'llm' plan", async () => {
  const fetchImpl = async () => geminiRes([{ thought: true, text: "thinking..." }, { text: "```json\n" + JSON.stringify(validModelOutput()) + "\n```" }]);
  const llm = createLlm({ provider: "gemini", apiKey: "k", model: "gemini-flash-latest", timeoutMs: 1000 }, { fetchImpl });
  const d = deps({ llm, chatMode: "guided" });
  let r = await chatStep({ state: { topic: null }, message: "I have a cough" }, d);
  for (const a of ["Since today", "Dry", "None"]) r = await chatStep({ state: r.state, message: a }, d);
  assert.equal(r.plan.origin, "llm"); assert.equal(r.fallbackReason, null);
});
test("provider error details are kept for logs, key never leaks", async () => {
  const fetchImpl = async () => ({ ok: false, status: 400, json: async () => ({ error: { message: "API key not valid. AIzaSyABCDEFGHIJKLMNOPQRSTUV" } }) });
  const llm = createLlm({ provider: "gemini", apiKey: "k", model: "m", timeoutMs: 1000 }, { fetchImpl });
  await assert.rejects(llm.generateEducationalResponse({ question: "q", safeContext: {}, retrievedKnowledge: {}, sourceRecords: [] }), (e) => {
    assert.equal(e.code, "LLM_AUTH"); assert.ok(!/AIzaSy/.test(e.detail)); return true;
  });
});
test("blocked/empty candidate and MAX_TOKENS truncation give typed errors", async () => {
  const mk = (f) => createLlm({ provider: "gemini", apiKey: "k", model: "m", timeoutMs: 1000 }, { fetchImpl: f });
  const inp = { question: "q", safeContext: {}, retrievedKnowledge: {}, sourceRecords: [] };
  await assert.rejects(mk(async () => ({ ok: true, status: 200, json: async () => ({ promptFeedback: { blockReason: "SAFETY" } }) })).generateEducationalResponse(inp), { code: "LLM_BAD_JSON" });
  await assert.rejects(mk(async () => geminiRes([{ text: '{"summary": "cut off' }], "MAX_TOKENS")).generateEducationalResponse(inp), { code: "LLM_BAD_JSON" });
});
