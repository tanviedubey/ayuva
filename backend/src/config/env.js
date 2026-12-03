import { z } from "zod";

const bool = (v) => (typeof v === "string" ? ["1", "true", "yes"].includes(v.toLowerCase()) : !!v);
const int = (def) => z.preprocess((v) => (v === undefined || v === "" ? def : Number(v)), z.number().int().positive());

// Used when LLM_MODEL is blank. "-latest" aliases track the current Flash model so a retired model name cannot break chat.
const DEFAULT_MODELS = { gemini: "gemini-flash-latest", openai: "gpt-4o-mini" };

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: int(3001),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  SESSION_SECRET: z.string().min(32, "SESSION_SECRET must be at least 32 characters"),
  SESSION_TTL_HOURS: int(24),
  APP_ORIGIN: z.string().url().default("http://localhost:3001"),
  CORS_ORIGINS: z.string().default(""),
  TRUST_PROXY: z.string().default("false"),
  LLM_PROVIDER: z.enum(["none", "gemini", "openai"]).default("none"),
  LLM_API_KEY: z.string().default(""),
  LLM_MODEL: z.string().default(""),
  LLM_TIMEOUT_MS: int(30000),
  // auto = free-form AI conversation whenever an LLM key is configured; guided = always use the fixed question flow.
  CHAT_MODE: z.enum(["auto", "guided"]).default("auto"),
  RATE_LIMIT_WINDOW_MS: int(900000),
  RATE_LIMIT_MAX: int(100),
  AUTH_RATE_LIMIT_MAX: int(10),
  CHAT_RATE_LIMIT_MAX: int(30),
});

export function loadConfig(env = process.env) {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment: ${msg}`);
  }
  const e = parsed.data;
  if (/^REPLACE/i.test(e.SESSION_SECRET)) throw new Error("Invalid environment: SESSION_SECRET is still the placeholder");
  const prod = e.NODE_ENV === "production";
  if (prod && !e.APP_ORIGIN.startsWith("https://")) throw new Error("Invalid environment: APP_ORIGIN must be https in production");
  const appOrigin = new URL(e.APP_ORIGIN).origin;
  const corsOrigins = e.CORS_ORIGINS.split(",").map((x) => x.trim()).filter(Boolean);
  // In development the same app is reachable as localhost, 127.0.0.1 and [::1]; browsers send those as different Origins,
  // so without this, opening http://127.0.0.1:PORT gets "Request origin is not allowed" on every POST (the chat included).
  const allowedOrigins = new Set([appOrigin, ...corsOrigins]);
  if (!prod) for (const host of ["localhost", "127.0.0.1", "[::1]"]) allowedOrigins.add(`http://${host}:${e.PORT}`);
  return Object.freeze({
    env: e.NODE_ENV,
    isProd: prod,
    port: e.PORT,
    databaseUrl: e.DATABASE_URL,
    sessionSecret: e.SESSION_SECRET,
    sessionTtlMs: e.SESSION_TTL_HOURS * 3600 * 1000,
    appOrigin,
    corsOrigins,
    allowedOrigins: [...allowedOrigins],
    trustProxy: bool(e.TRUST_PROXY) ? 1 : false,
    llm: { provider: e.LLM_PROVIDER, apiKey: e.LLM_API_KEY.trim(), model: e.LLM_MODEL.trim() || DEFAULT_MODELS[e.LLM_PROVIDER] || "", timeoutMs: e.LLM_TIMEOUT_MS, chatMode: e.CHAT_MODE },
    rate: { windowMs: e.RATE_LIMIT_WINDOW_MS, max: e.RATE_LIMIT_MAX, authMax: e.AUTH_RATE_LIMIT_MAX, chatMax: e.CHAT_RATE_LIMIT_MAX },
  });
}
