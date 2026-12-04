// Replays synthetic user<->Ayuva conversations through chatStep (no DB, no network) and prints transcripts.
// Usage: node scripts/simulate.mjs   (add --json for machine-readable output)
import { chatStep } from "../src/services/chat.service.js";
import { fakePool, validModelOutput } from "../tests/helpers/fakePool.js";

const log = { warn() {}, info() {}, error() {} };
const llm = { enabled: false, async generateEducationalResponse() { return validModelOutput(); } };
const deps = { pool: fakePool(), llm, log, audit: async () => {} };

// Each script: user turns. A turn of "@first" = click the first offered option, "@N" = Nth option.
export const CONVERSATIONS = {
  "greeting then fever": ["hi", "I have fever since yesterday", "@1", "@2", "@1", "@1", "@1"],
  "thanks mid flow": ["I have a cough", "@1", "thanks", "@1"],
  "hinglish fever": ["mujhe bukhar hai", "@1"],
  "hindi cough": ["khansi aur zukam hai", "@1"],
  "unsupported back pain": ["my back hurts a lot"],
  "unsupported skin": ["I have a rash on my arm for a week"],
  "loose motions": ["I have loose motions and vomiting"],
  "cold hands false match": ["my hands feel cold in winter"],
  "ahead / heading false match": ["I am worried about what lies ahead"],
  "gas false match": ["I need to buy gas for my stove"],
  "free text while option expected": ["I have a cough", "what is a cough?", "@1"],
  "typed option label with different case": ["I have a headache", "since today", "DULL, ALL OVER", "nothing else"],
  "typed number choice": ["I have a headache", "1"],
  "start over mid flow": ["fever", "@1", "start over", "I have a cough"],
  "stress with hopeless": ["I feel very stressed", "@1", "Feeling hopeless"],
  "ayurveda general question": ["what is pitta dosha?"],
  "ask for medicine dose": ["how much paracetamol should I take for fever"],
  "emergency chest": ["I have chest pain"],
  "multi symptom": ["I have fever and cough and headache"],
  "sleep issue": ["I can't sleep at night"],
  "acidity": ["I have acidity after meals"],
  "long free text": ["I have had a dry cough for about two weeks and it is worse at night and I feel tired"],
};

const pick = (opts, t) => {
  const n = t === "@first" ? 1 : Number(t.slice(1));
  return opts?.[n - 1] ?? null;
};

export async function run(turns) {
  const out = []; let state = { topic: null }; let options = [];
  for (const t of turns) {
    let msg = t;
    if (t.startsWith("@")) { msg = pick(options, t); if (!msg) { out.push({ user: t, bot: "(no option available to click)", broken: true }); break; } }
    const r = await chatStep({ state, message: msg }, deps);
    state = r.state ?? { topic: null }; options = r.options ?? [];
    out.push({ user: msg, bot: r.reply, options, urgency: r.urgency, emergency: r.emergency, plan: r.plan?.title, origin: r.plan?.origin, note: r.note, fallbackReason: r.fallbackReason });
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  for (const [name, turns] of Object.entries(CONVERSATIONS)) {
    console.log(`\n=== ${name}`);
    for (const m of await run(turns)) {
      console.log(`  USER: ${m.user}`);
      console.log(`  BOT : ${m.bot}${m.plan ? ` [plan: ${m.plan}, origin=${m.origin}, urgency=${m.urgency}]` : ""}${m.emergency ? " [EMERGENCY]" : ""}`);
      if (m.options?.length) console.log(`        options: ${m.options.join(" | ")}`);
    }
  }
}
