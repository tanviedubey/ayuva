import { screenText, emergencyResponse, DISCLAIMER, SAFETY_RULE_VERSION, TELE_MANAS_IN } from "./triage.service.js";
import { QUESTIONS, TOPICS, TOPIC_LABELS, detectTopic, matchOption, answersSeverity } from "./triage-flow.js";
import { getApprovedEntryForTopic } from "./knowledge.service.js";
import { validateModelOutput, validateChatReply, sanitizeChatReply } from "./response-validator.js";

const EMPTY_STATE = { topic: null, answers: {}, current: null };
const NO_EVIDENCE_PLAN = (title) => ({
  title,
  summary: "I don’t have a clinician-reviewed, sourced entry for this topic yet, so I can’t give evidence-based self-care guidance.",
  traditionalUse: [], evidence: [{ level: "insufficient", summary: "Evidence is insufficient or not yet reviewed in Ayuva’s knowledge base.", limitations: "No reviewed sources available." }],
  selfCare: [], avoidOrCaution: [], redFlags: [],
  whenToSeekCare: "Please speak with a qualified clinician, especially if symptoms persist, worsen or worry you.",
  sources: [], origin: "none",
});

const GREETING = /^(hi+|hello+|hey+|hola|namaste|namaskar|good (morning|afternoon|evening)|help|menu)\b[\s!.?]*$/i;
const THANKS = /^(thanks?|thank you|thx|ok(ay)?|got it|cool|fine|alright|theek hai|shukriya|dhanyavaad)\b[\s!.?]*$/i;
const DOSE_ASK = /\b(dose|dosage|how (much|many)|mg|ml)\b.{0,40}\b(take|paracetamol|dolo|crocin|ibuprofen|medicine|tablets?|syrup|capsules?)\b|\bhow much (paracetamol|dolo|crocin|ibuprofen)\b/i;
const SCOPE_REPLY = `I can currently give general education on: ${TOPIC_LABELS.join(", ")}. I don’t have reviewed information on that yet, so if it’s bothering you, please check with a qualified clinician. Which of these is closest to what you’re feeling?`;
const WELCOME_REPLY = "Hello, I’m Ayuva. I share general educational information on traditional (Ayurvedic) practice and what evidence says. I can’t diagnose or prescribe. What is troubling you most?";

const cleanAnswers = (answers) => {
  const out = {};
  for (const [k, v] of Object.entries(answers ?? {})) if (k === "symptom" || QUESTIONS[k]) out[k] = String(v).slice(0, 200);
  return out;
};

export function curatedPlan(entry) {
  const d = entry.details ?? {};
  const caution = [entry.knownRisks, entry.contraindications, entry.interactions].filter(Boolean);
  return {
    title: entry.title,
    summary: entry.content,
    traditionalUse: entry.traditionalUseSummary ? [entry.traditionalUseSummary] : [],
    evidence: [{ level: entry.evidenceLevel, summary: entry.scientificEvidenceSummary || "Evidence is insufficient.", limitations: d.evidenceLimitations || "See the listed sources; evidence for traditional practices is often limited." }],
    selfCare: d.selfCare ?? [],
    avoidOrCaution: [...(d.avoid ?? []), ...caution],
    redFlags: d.redFlags ?? [],
    whenToSeekCare: entry.whenToSeekCare || "See a qualified clinician if symptoms persist, worsen or worry you.",
    sources: entry.sources.map((s) => ({ id: s.id, title: s.title, organization: s.organization, url: s.url, sourceType: s.sourceType })),
    origin: "curated",
  };
}

/** The model may only reword narrative parts. Self-care, red flags and care-seeking text always stay curated. */
export function mergeModelPlan(curated, model, entry) {
  const byId = new Map(entry.sources.map((s) => [s.id, s]));
  const uniq = (a) => [...new Set(a.map((x) => x.trim()).filter(Boolean))];
  return {
    ...curated,
    summary: model.summary,
    traditionalUse: model.traditionalUse.length ? model.traditionalUse : curated.traditionalUse,
    evidence: model.evidenceAssessment.map((e) => ({ level: e.level, summary: e.summary, limitations: e.limitations })),
    avoidOrCaution: uniq([...curated.avoidOrCaution, ...model.avoidOrCaution]),
    redFlags: uniq([...curated.redFlags, ...model.redFlags]),
    sources: model.sources.map((id) => byId.get(id)).filter(Boolean).map((s) => ({ id: s.id, title: s.title, organization: s.organization, url: s.url, sourceType: s.sourceType })),
    origin: "llm",
  };
}

const RETRY_NUDGE = "Please rewrite your last answer in plain text without any doses or amounts with units, schedules, diagnoses, cure/detox/permanent wording, or advice to change medicines. Keep it helpful and natural.";
const AI_ERROR_TEXT = {
  LLM_AUTH: "the API key was rejected (check LLM_API_KEY)",
  LLM_UNSUPPORTED_MODEL: "the configured model was not found (check LLM_MODEL)",
  LLM_RATE_LIMITED: "the AI service is rate limited",
  LLM_TIMEOUT: "it took too long",
  LLM_BAD_JSON: "it returned an unreadable answer",
  LLM_PROVIDER_ERROR: "the AI service had a problem",
  UNSAFE_CONTENT: "the wording was withheld by the safety check",
  SCHEMA: "the answer was unusable",
};
const URGENT_NOTE = " Because of what you described, it would be wise to see a qualified clinician soon rather than waiting it out.";

/** Short reviewed-knowledge reference for the model, when an approved entry exists for the topic the person mentions. */
async function referenceFor(pool, text, log) {
  try {
    const topic = detectTopic(text);
    if (!topic) return null;
    const entry = await getApprovedEntryForTopic(pool, topic);
    if (!entry || entry.sources.length === 0) return null;
    const ref = [entry.title, entry.content, entry.traditionalUseSummary && `Traditional use: ${entry.traditionalUseSummary}`,
      entry.scientificEvidenceSummary && `Evidence: ${entry.scientificEvidenceSummary}`, entry.knownRisks && `Risks: ${entry.knownRisks}`,
      entry.whenToSeekCare && `When to seek care: ${entry.whenToSeekCare}`].filter(Boolean).join("\n").slice(0, 3000);
    return { text: ref, sources: entry.sources.map((s) => ({ id: s.id, title: s.title, organization: s.organization, url: s.url, sourceType: s.sourceType })) };
  } catch (e) { log?.warn("reference lookup failed", { detail: e.message }); return null; }
}

/**
 * Free-form AI conversation. The deterministic emergency screen has ALREADY run on the message and every user turn
 * in the history before this is reached, so the model is never consulted for an emergency. Throws on any LLM or
 * validation failure; the caller then falls back to the guided flow.
 */
async function aiReply({ msg, history, screens }, { pool, llm, log }) {
  const turns = [...history, { role: "user", content: msg }];
  const ref = await referenceFor(pool, turns.filter((t) => t.role === "user").map((t) => t.content).join(" "), log);
  const raw = await llm.chat({ messages: turns, reference: ref?.text });
  let reply;
  try { reply = validateChatReply(raw); } catch (first) {
    if (first.code !== "UNSAFE_CONTENT" && first.code !== "SCHEMA") throw first;
    log?.warn("chat reply rejected, retrying once", { code: first.code, detail: first.message });
    const raw2 = await llm.chat({ messages: [...turns, { role: "assistant", content: String(raw).slice(0, 2000) }, { role: "user", content: RETRY_NUDGE }], reference: ref?.text });
    try { reply = validateChatReply(raw2); } catch { reply = sanitizeChatReply(raw2); } // keeps the model's own answer minus unsafe sentences
  }
  const urgent = screens.some((s) => s.urgency === "urgent");
  if (urgent) reply += URGENT_NOTE;
  return { reply, urgent, sources: ref?.sources ?? [] };
}

/**
 * chatStep never trusts client state beyond option labels: queue/flags are recomputed here.
 * Order is fixed: screen (message + stored answers + user history) -> emergency? return
 *   -> AI conversation if an LLM is configured (validated; any failure falls back) -> guided question flow.
 */
export async function chatStep({ state, message, history }, { pool, llm, log, audit, chatMode = "auto" }) {
  const msg = message.trim();
  const st = { topic: TOPICS[state?.topic] ? state.topic : null, answers: cleanAnswers(state?.answers), current: QUESTIONS[state?.current] ? state.current : null };

  // 1. Deterministic screen of the new message AND every stored free-text answer. LLM is not reachable before this.
  // Only the last 12 turns, only roles we expect, user turns are re-screened too (client history is untrusted).
  const hist = (Array.isArray(history) ? history : []).slice(-12)
    .filter((t) => t && (t.role === "user" || t.role === "assistant") && typeof t.content === "string" && t.content.trim())
    .map((t) => ({ role: t.role, content: t.content.slice(0, 2000) }));
  const screens = [screenText(msg), ...Object.values(st.answers).map(screenText), ...hist.filter((t) => t.role === "user").map((t) => screenText(t.content))];
  const emergency = screens.find((s) => s.urgency === "emergency");
  if (emergency) {
    await audit?.("redflag.triggered", { categories: emergency.categories, ruleVersion: SAFETY_RULE_VERSION });
    return emergencyResponse(emergency.categories);
  }

  if (/^(start over|check another concern)$/i.test(msg)) {
    return { reply: "Okay. What is troubling you most?", options: TOPIC_LABELS, state: EMPTY_STATE, urgency: "unknown", emergency: false, disclaimer: DISCLAIMER };
  }

  // 1b. AI conversation (no scripted questions). Used when an LLM with chat support is configured and we are not
  // in the middle of a guided question. Any failure falls through to the guided flow below.
  let aiFailure = null, aiDetail = "";
  if (chatMode !== "guided" && llm?.enabled && typeof llm.chat === "function" && !st.current) {
    try {
      const r = await aiReply({ msg, history: hist, screens }, { pool, llm, log });
      return { reply: r.reply, options: [], state: EMPTY_STATE, urgency: r.urgent ? "urgent" : "unknown", emergency: false, mode: "ai",
        sources: r.sources, disclaimer: DISCLAIMER, safetyRuleVersion: SAFETY_RULE_VERSION };
    } catch (e) {
      aiFailure = e.code ?? "LLM_ERROR";
      aiDetail = String(e.detail ?? "").slice(0, 200);
      log?.warn("llm chat fallback", { code: aiFailure, detail: e.detail ?? e.message });
    }
  }
  // In AI mode never swap in the scripted flow: tell the person (and the developer) what actually failed.
  if (aiFailure) {
    const why = (AI_ERROR_TEXT[aiFailure] ?? "an unexpected problem") + ` [${aiFailure}${aiDetail ? `: ${aiDetail}` : ""}]`;
    return { reply: `Sorry, I couldn't get an answer from the AI service just now (${why}). Please try again in a moment. If your symptoms are severe, getting worse or worrying you, please see a qualified clinician.`,
      options: [], state: EMPTY_STATE, urgency: "unknown", emergency: false, mode: "ai", aiError: aiFailure, disclaimer: DISCLAIMER, safetyRuleVersion: SAFETY_RULE_VERSION };
  }
  const withFallback = (r) => (aiFailure ? { ...r, fallbackReason: aiFailure } : r);

  // 2. Topic
  let doseNote = "";
  if (!st.topic) {
    const topic = detectTopic(msg);
    if (!topic) {
      const reply = GREETING.test(msg) || THANKS.test(msg) ? WELCOME_REPLY : SCOPE_REPLY;
      return withFallback({ reply, options: TOPIC_LABELS, state: EMPTY_STATE, urgency: "unknown", emergency: false, disclaimer: DISCLAIMER });
    }
    st.topic = topic; st.answers = { symptom: msg.slice(0, 200) }; st.current = null;
    if (DOSE_ASK.test(msg)) doseNote = "I can’t advise on medicine doses; please follow the product label or ask a doctor or pharmacist. ";
  } else if (st.current) {
    const m = matchOption(st.current, msg);
    if (!m) {
      const q = QUESTIONS[st.current];
      const lead = THANKS.test(msg) || GREETING.test(msg) ? "Happy to help. Let’s continue. " : "Please choose one of the options below (tap it or type it), or start over to describe something else. ";
      return { reply: lead + q.t, options: [...q.o.map((o) => o[0]), "Start over"], state: st, urgency: "unknown", emergency: false, disclaimer: DISCLAIMER };
    }
    if (m[1] === 2) { await audit?.("redflag.triggered", { categories: ["answer"], ruleVersion: SAFETY_RULE_VERSION }); return emergencyResponse(["answer"], { answerBased: true }); }
    st.answers[st.current] = m[0]; st.current = null;
  }

  // 3. Ask the next question (queue recomputed from the server-side flow)
  const remaining = TOPICS[st.topic].flow.filter((q) => !(q in st.answers));
  if (remaining.length) {
    st.current = remaining[0];
    const q = QUESTIONS[st.current];
    const intro = (Object.keys(st.answers).length === 1 && st.answers.symptom ? "I’m sorry you’re unwell. A few quick questions first. " : "") ;
    return withFallback({ reply: doseNote + intro + q.t, options: q.o.map((o) => o[0]), state: st, urgency: "unknown", emergency: false, disclaimer: DISCLAIMER });
  }

  // 4. Complete: urgency is computed ONLY from deterministic sources.
  const textUrgent = screens.some((s) => s.urgency === "urgent");
  const urgent = answersSeverity(st.answers) >= 1 || textUrgent;
  const urgency = urgent ? "urgent" : "routine";
  let note = urgent
    ? "From what you’ve told me, a qualified clinician should see this soon, ideally within a day or two. The information below is general education and doesn’t replace an examination."
    : "This may be suitable for general self-care education. If it isn’t improving in 3 days or gets worse, please see a clinician.";
  if (st.answers.skind === "Feeling hopeless") note += ` Please also talk to someone you trust. In India, Tele-MANAS (${TELE_MANAS_IN}) offers free, confidential support.`;

  const title = TOPICS[st.topic].label;
  const entry = await getApprovedEntryForTopic(pool, st.topic);
  let plan, sourceNote = null;
  if (!entry || entry.sources.length === 0) {
    plan = NO_EVIDENCE_PLAN(title);
    // Tell the developer why the AI was never consulted (usually: sample knowledge not seeded/approved yet).
    if (llm?.enabled) sourceNote = "NO_APPROVED_ENTRY";
  } else {
    plan = curatedPlan(entry);
    if (llm?.enabled) {
      try {
        const raw = await llm.generateEducationalResponse({
          question: `General education about: ${title}`,
          safeContext: { topic: st.topic, urgency, answers: Object.fromEntries(Object.entries(st.answers).filter(([k]) => k !== "symptom")) },
          retrievedKnowledge: { title: entry.title, content: entry.content, traditionalUseSummary: entry.traditionalUseSummary, scientificEvidenceSummary: entry.scientificEvidenceSummary, evidenceLevel: entry.evidenceLevel, knownRisks: entry.knownRisks, contraindications: entry.contraindications, interactions: entry.interactions },
          sourceRecords: entry.sources.map((s) => ({ id: s.id, title: s.title, organization: s.organization, url: s.url, sourceType: s.sourceType })),
          locale: "en",
        });
        const valid = validateModelOutput(raw, { allowedSourceIds: entry.sources.map((s) => s.id) });
        plan = mergeModelPlan(plan, valid, entry);
      } catch (e) {
        log?.warn("llm fallback", { code: e.code ?? "UNKNOWN", detail: e.detail ?? e.message });
        sourceNote = e.code ?? "LLM_ERROR";
      }
    }
  }
  return {
    reply: "Thank you. Here is general educational information. It is not a diagnosis.",
    options: ["Check another concern"], state: EMPTY_STATE, urgency, emergency: false,
    plan, sources: plan.sources, note, level: urgent ? 1 : 0, answers: Object.fromEntries(Object.entries(st.answers).filter(([k]) => k !== "symptom")),
    fallbackReason: sourceNote, safetyRuleVersion: SAFETY_RULE_VERSION, disclaimer: DISCLAIMER,
  };
}
