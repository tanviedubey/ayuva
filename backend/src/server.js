// Load .env FIRST. Static imports run before any code, so app modules are imported dynamically below.
if (typeof process.loadEnvFile === "function") {
  try { process.loadEnvFile(); } catch (e) {
    if (e.code !== "ENOENT") { console.error(`Could not read .env file: ${e.message}`); process.exit(1); }
  }
} else {
  console.warn(`Node ${process.version} has no process.loadEnvFile (needs 20.12+). .env was NOT loaded.`);
}

const { loadConfig } = await import("./config/env.js");
const { createPool } = await import("./db/pool.js");
const { createApp } = await import("./app.js");
const { createLogger } = await import("./lib/logger.js");

process.on("unhandledRejection", (err) => { console.error("Unhandled rejection:", err); process.exit(1); });
process.on("uncaughtException", (err) => { console.error("Uncaught exception:", err); process.exit(1); });

let config;
try { config = loadConfig(); } catch (e) { console.error(e.message); process.exit(1); }

const logger = createLogger();
const pool = createPool(config.databaseUrl);
const fail = async (msg) => { console.error(msg); await pool.end().catch(() => {}); process.exit(1); };

try { await pool.query("SELECT 1"); } catch (e) { await fail(`Cannot reach PostgreSQL: ${e.message || e.code || e}\nCheck DATABASE_URL and that the server is running.`); }
try {
  const { rows } = await pool.query("SELECT to_regclass('public.schema_migrations') AS t");
  if (!rows[0]?.t) await fail("Database has no schema. Run: npm run migrate");
} catch (e) { await fail(`Could not check database schema: ${e.message}`); }

const app = createApp({ config, pool, logger });
const server = app.listen(config.port, () => {
  logger.info("listening", { port: config.port, env: config.env, llm: config.llm.provider, llmModel: config.llm.model || null, llmKeySet: Boolean(config.llm.apiKey), chatMode: config.llm.chatMode });
  console.log(`Ayuva is running: http://localhost:${config.port}  (LLM: ${config.llm.provider}${config.llm.apiKey ? "" : ", NO API KEY"}; check http://localhost:${config.port}/api/v1/llm/status)`);
});
server.on("error", (err) => {
  if (err.code === "EADDRINUSE") console.error(`Port ${config.port} is already in use. Stop the other process or set a different PORT in .env (and APP_ORIGIN to match).`);
  else if (err.code === "EACCES") console.error(`No permission to listen on port ${config.port}. Use a port above 1024.`);
  else console.error(`Server error: ${err.message}`);
  pool.end().catch(() => {}).finally(() => process.exit(1));
});
server.requestTimeout = 30000; server.headersTimeout = 35000; server.keepAliveTimeout = 5000;

let shuttingDown = false;
const shutdown = (sig) => {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info("shutdown", { sig });
  setTimeout(() => process.exit(1), 10000).unref();
  server.close(async () => { await pool.end().catch(() => {}); process.exit(0); });
  server.closeIdleConnections?.();
};
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
