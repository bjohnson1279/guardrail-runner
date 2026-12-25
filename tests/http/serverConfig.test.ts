import { describe, expect, it } from "vitest";
import { readServerConfig } from "../../src/infrastructure/http/serverConfig.js";

const KEY = "0123456789abcdef0123456789abcdef";

describe("readServerConfig", () => {
  it("listens on loopback without keys by default", () => {
    expect(readServerConfig({})).toEqual({ port: 3000, host: "127.0.0.1", apiKeys: undefined });
  });

  it.each(["localhost", "127.0.0.2", "::1"])("allows %s without keys", (HOST) => {
    expect(readServerConfig({ HOST }).apiKeys).toBeUndefined();
  });

  it.each(["0.0.0.0", "::", "", "10.0.0.4", "127.example.com"])(
    "refuses host %j without keys",
    (HOST) => {
      expect(() => readServerConfig({ HOST })).toThrow(/GUARDRAIL_API_KEYS/);
    }
  );

  it("reads comma-separated keys", () => {
    const config = readServerConfig({ HOST: "0.0.0.0", GUARDRAIL_API_KEYS: `${KEY}, ${KEY}2,` });

    expect(config.apiKeys).toEqual([KEY, `${KEY}2`]);
  });

  it.each(["", " , "])("refuses GUARDRAIL_API_KEYS=%j, even on loopback", (GUARDRAIL_API_KEYS) => {
    expect(() => readServerConfig({ GUARDRAIL_API_KEYS })).toThrow(/no key/);
  });

  it.each(["short", `${KEY} with spaces`])("refuses the key %j without printing it", (key) => {
    let message = "";
    try {
      readServerConfig({ GUARDRAIL_API_KEYS: key });
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toMatch(/at least 32/);
    expect(message).not.toContain(key);
  });
});
