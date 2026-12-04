// Server-side question flow. The client only ever sends option labels; severity is looked up HERE.
// severity: 0 = general self-care education is fine, 1 = see a clinician soon, 2 = emergency.
export const QUESTIONS = {
  dur: { t: "How long has this been going on?", o: [["Since today", 0], ["1 to 3 days", 0], ["4 days or more", 1]] },
  temp: { t: "What does your thermometer read?", o: [["Under 100°F", 0], ["100 to 102°F", 0], ["103°F or higher", 1], ["I haven’t measured", 0]] },
  meds: { t: "Have you taken paracetamol (Dolo, Crocin)?", o: [["No, not yet", 0], ["Yes, and the fever came down", 0], ["Yes, but it keeps coming back", 1], ["Yes, but it isn’t helping", 1]] },
  assoc: { t: "Any of these with the fever?", o: [["None of these", 0], ["Cough or sore throat", 0], ["Body ache and chills", 0], ["Burning urine or vomiting", 1], ["Rash or stiff neck", 2]] },
  fluids: { t: "Are you able to drink fluids?", o: [["Yes, normally", 0], ["Only small sips", 1], ["No, I bring it up", 1]] },
  cough: { t: "What is the cough like?", o: [["Dry", 0], ["Clear or white phlegm", 0], ["Yellow or green phlegm", 1], ["Blood in phlegm", 2]] },
  wheeze: { t: "Any wheezing or breathlessness?", o: [["None", 0], ["Mild wheeze", 1], ["Hard to breathe", 2]] },
  hkind: { t: "How would you describe the headache?", o: [["Dull, all over", 0], ["One side, throbbing", 0], ["Sudden and the worst ever", 2], ["After a head injury", 2]] },
  hassoc: { t: "Anything else with it?", o: [["Nothing else", 0], ["Nausea or light sensitivity", 0], ["Fever or stiff neck", 2], ["Vision change or weakness", 2]] },
  bkind: { t: "When does it bother you most?", o: [["After meals", 0], ["All day", 0], ["With constipation", 0], ["With sharp pain or vomiting", 1]] },
  bred: { t: "Any black stools or unexplained weight loss?", o: [["No", 0], ["Yes", 1]] },
  skind: { t: "What is weighing on you most?", o: [["Racing thoughts", 0], ["Poor sleep", 0], ["Constant tiredness", 0], ["Feeling hopeless", 1]] },
};

// Keys match at the START of a word ("bloat" matches "bloating" but "head$" never matches "ahead" or "heading").
// A trailing "$" means whole word only. Includes common Hinglish and Hindi terms (SAMPLE set; needs linguistic review).
export const TOPICS = {
  fever: { label: "Fever", keys: ["fever", "temperature", "dolo", "chills", "bukhar", "bukhaar", "tapman", "बुखार"], flow: ["dur", "temp", "meds", "assoc", "fluids"] },
  cough: { label: "Cough or cold", keys: ["cough", "cold$", "throat", "phlegm", "sneez", "runny nose", "blocked nose", "khansi", "khaansi", "zukam", "zukaam", "sardi", "gala kharab", "खांसी", "खाँसी", "जुकाम", "सर्दी"], flow: ["dur", "cough", "wheeze"] },
  headache: { label: "Headache", keys: ["headache", "head$", "head ache", "migraine", "sar dard", "sir dard", "sardard", "sirdard", "सिर दर्द", "सिरदर्द"], flow: ["dur", "hkind", "hassoc"] },
  digestion: { label: "Bloating or gas", keys: ["bloat", "gas$", "gassy", "gastric", "indigest", "acid", "digest", "constipat", "stomach", "tummy", "belly", "pet dard", "pet me", "pet mein", "kabz", "apach", "पेट", "कब्ज", "गैस", "अपच"], flow: ["dur", "bkind", "bred"] },
  stress: { label: "Stress or poor sleep", keys: ["stress", "anxi", "worry", "worried", "tense", "overwhelm", "sleep", "insomnia", "restless", "neend", "tanav", "tension", "घबराहट", "तनाव", "नींद"], flow: ["dur", "skind"] },
};
export const TOPIC_IDS = Object.keys(TOPICS);
export const QUESTION_IDS = Object.keys(QUESTIONS);
export const TOPIC_LABELS = TOPIC_IDS.map((k) => TOPICS[k].label);

// Phrases that contain a topic word but are not about symptoms ("cold hands", "gas stove").
const NOT_SYMPTOM = /\b(cold (hands?|feet|water|weather|drinks?|shower|sweat|storage|call)|gas (for my stove|for the stove|stove|cylinder|station|bill|pipeline|connection|leak)|head (office|of|start|count))\b/g;
const escapeRe = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const keyRe = (k) => (k.endsWith("$") ? new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(k.slice(0, -1))}($|[^\\p{L}\\p{N}])`, "u") : new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(k)}`, "u"));
const TOPIC_RES = Object.fromEntries(TOPIC_IDS.map((id) => [id, TOPICS[id].keys.map(keyRe)]));

export function detectTopic(message) {
  const s = String(message).toLowerCase().replace(NOT_SYMPTOM, " ");
  // Pick the topic whose key appears EARLIEST in the message so "cough and fever" follows what the person said first.
  let best = null, bestPos = Infinity;
  for (const id of TOPIC_IDS) {
    for (const re of TOPIC_RES[id]) {
      const m = re.exec(s);
      if (m && m.index < bestPos) { best = id; bestPos = m.index; }
    }
  }
  return best;
}

/** Accepts the exact label (any case), its number ("1", "option 2"), or an unambiguous partial label ("small sips"). */
export function matchOption(qid, label) {
  const q = QUESTIONS[qid];
  if (!q) return null;
  const s = String(label).trim().toLowerCase().replace(/[.!]+$/, "");
  const exact = q.o.find((o) => o[0].toLowerCase() === s);
  if (exact) return exact;
  const num = /^(?:option\s*|number\s*|no\.?\s*)?(\d)$/.exec(s);
  if (num && q.o[Number(num[1]) - 1]) return q.o[Number(num[1]) - 1];
  if (s.length >= 3) {
    const hits = q.o.filter((o) => o[0].toLowerCase().includes(s));
    if (hits.length === 1) return hits[0];
  }
  return null;
}

/** Highest severity across recorded option answers. Unknown labels count as 0 (their text is still screened). */
export function answersSeverity(answers) {
  let max = 0;
  for (const [qid, label] of Object.entries(answers ?? {})) {
    if (!QUESTIONS[qid]) continue;
    const m = matchOption(qid, label);
    if (m) max = Math.max(max, m[1]);
  }
  return max;
}
