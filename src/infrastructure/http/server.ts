#!/usr/bin/env node
import { buildServer } from "./app.js";
import { readServerConfig, type ServerConfig } from "./serverConfig.js";

let config: ServerConfig;
try {
  config = readServerConfig(process.env);
} catch (error) {
  console.error(`guardrail-runner-http: ${(error as Error).message}`);
  process.exit(2);
}

const server = await buildServer({ logger: true, apiKeys: config.apiKeys });
if (!config.apiKeys) {
  server.log.warn("GUARDRAIL_API_KEYS is not set: any local process can call the API.");
}
await server.listen({ port: config.port, host: config.host });
