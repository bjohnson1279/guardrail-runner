import { isIPv4 } from "node:net";

const MIN_KEY_LENGTH = 32;

export interface ServerConfig {
  port: number;
  host: string;
  /** Undefined when the API runs without authentication, which only loopback hosts may. */
  apiKeys?: string[];
}

function isLoopback(host: string): boolean {
  return host === "localhost" || host === "::1" || (isIPv4(host) && host.startsWith("127."));
}

function parseApiKeys(raw: string): string[] {
  const keys = raw
    .split(",")
    .map((key) => key.trim())
    .filter((key) => key.length > 0);

  if (keys.length === 0) {
    throw new Error("GUARDRAIL_API_KEYS is set but holds no key.");
  }
  if (keys.some((key) => key.length < MIN_KEY_LENGTH || /\s/.test(key))) {
    throw new Error(
      `Each key in GUARDRAIL_API_KEYS needs at least ${MIN_KEY_LENGTH} characters and no spaces. ` +
        "Create one with: openssl rand -hex 32"
    );
  }
  return keys;
}

/**
 * Reads `GUARDRAIL_API_KEYS` for targets with no loopback-only mode, such as AWS Lambda,
 * and throws rather than expose an open API.
 */
export function readRequiredApiKeys(env: NodeJS.ProcessEnv): string[] {
  if (env.GUARDRAIL_API_KEYS === undefined) {
    throw new Error("Set GUARDRAIL_API_KEYS: this target always requires authentication.");
  }
  return parseApiKeys(env.GUARDRAIL_API_KEYS);
}

/** Reads `PORT`, `HOST` and `GUARDRAIL_API_KEYS`, and throws rather than expose an open API. */
export function readServerConfig(env: NodeJS.ProcessEnv): ServerConfig {
  const host = env.HOST ?? "127.0.0.1";
  const apiKeys =
    env.GUARDRAIL_API_KEYS === undefined ? undefined : parseApiKeys(env.GUARDRAIL_API_KEYS);

  if (!apiKeys && !isLoopback(host)) {
    throw new Error(
      `Set GUARDRAIL_API_KEYS to listen on "${host}". Without keys the API only listens on loopback.`
    );
  }
  return { port: Number(env.PORT ?? 3000), host, apiKeys };
}
