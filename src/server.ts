#!/usr/bin/env node
import { buildApp } from "./api/app.js";
import { readServerConfig, type ServerConfig } from "./infrastructure/http/serverConfig.js";

let config: ServerConfig;
try {
  config = readServerConfig(process.env);
} catch (error) {
  console.error(`guardrail-runner: ${(error as Error).message}`);
  process.exit(2);
}

const app = await buildApp({ logger: true, apiKeys: config.apiKeys });
if (!config.apiKeys) {
  app.log.warn("GUARDRAIL_API_KEYS is not set: any local process can call the API.");
}

let isShuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (isShuttingDown) return;
  isShuttingDown = true;
  app.log.info({ signal }, "Shutting down guardrail-runner server");
  try {
    await app.close();
    process.exit(0);
  } catch (err) {
    app.log.error({ err }, "Error during graceful shutdown");
    process.exit(1);
  }
}

process.once("SIGINT", () => {
  void shutdown("SIGINT");
});
process.once("SIGTERM", () => {
  void shutdown("SIGTERM");
});

await app.listen({ port: config.port, host: config.host });
