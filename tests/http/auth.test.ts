import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../../src/infrastructure/http/app.js";

const KEY = "k1-0123456789abcdef0123456789abcdef";
const NEXT_KEY = "k2-0123456789abcdef0123456789abcdef";

let app: FastifyInstance | undefined;

async function serve(apiKeys?: string[]): Promise<FastifyInstance> {
  app = await buildServer({ apiKeys });
  return app;
}

afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe("HTTP API authentication", () => {
  it.each([
    ["GET", "/api/v1/rulesets"],
    ["POST", "/api/v1/audits/run"],
    ["POST", "/api/v1/audits/batch"],
    ["POST", "/api/v1/audits/diff"]
  ] as const)("rejects %s %s without a key", async (method, url) => {
    const res = await (await serve([KEY])).inject({ method, url });

    expect(res.statusCode).toBe(401);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.headers["www-authenticate"]).toBe('Bearer realm="guardrail-runner"');
    expect(res.json()).toMatchObject({ status: 401, title: "Unauthorized", code: "UNAUTHORIZED" });
  });

  it.each([
    ["a wrong key", `Bearer ${NEXT_KEY}`],
    ["a key prefix", `Bearer ${KEY.slice(0, -1)}`],
    ["an empty token", "Bearer "],
    ["another scheme", `Basic ${KEY}`],
    ["a bare key", KEY]
  ])("rejects %s", async (_name, authorization) => {
    const res = await (await serve([KEY])).inject({
      method: "GET",
      url: "/api/v1/rulesets",
      headers: { authorization }
    });

    expect(res.statusCode).toBe(401);
    expect(res.body).not.toContain(KEY.slice(0, -1));
  });

  it("marks a rejected token as invalid in WWW-Authenticate", async () => {
    const res = await (await serve([KEY])).inject({
      method: "GET",
      url: "/api/v1/rulesets",
      headers: { authorization: `Bearer ${NEXT_KEY}` }
    });

    expect(res.headers["www-authenticate"]).toBe(
      'Bearer realm="guardrail-runner", error="invalid_token"'
    );
  });

  it("accepts every configured key, with the scheme in any case", async () => {
    const server = await serve([KEY, NEXT_KEY]);

    for (const authorization of [`Bearer ${KEY}`, `bearer ${NEXT_KEY}`]) {
      const res = await server.inject({
        method: "GET",
        url: "/api/v1/rulesets",
        headers: { authorization }
      });
      expect(res.statusCode).toBe(200);
    }
  });

  it("checks the key before it parses the body", async () => {
    const res = await (await serve([KEY])).inject({
      method: "POST",
      url: "/api/v1/audits/run",
      headers: { "content-type": "application/json" },
      payload: "{not json"
    });

    expect(res.statusCode).toBe(401);
  });

  it("keeps health and docs public", async () => {
    const server = await serve([KEY]);

    expect((await server.inject("/api/v1/health")).statusCode).toBe(200);
    expect((await server.inject("/docs/json")).statusCode).toBe(200);
  });

  it("documents the bearer scheme on protected operations only", async () => {
    const spec = (await (await serve([KEY])).inject("/docs/json")).json();

    expect(spec.components.securitySchemes.apiKey).toMatchObject({ type: "http", scheme: "bearer" });
    expect(spec.paths["/api/v1/audits/run"].post.security).toEqual([{ apiKey: [] }]);
    expect(spec.paths["/api/v1/rulesets"].get.security).toEqual([{ apiKey: [] }]);
    expect(spec.paths["/api/v1/health"].get.security).toBeUndefined();
  });

  it("is open, and documents no security, when no keys are configured", async () => {
    const server = await serve();

    expect((await server.inject("/api/v1/rulesets")).statusCode).toBe(200);
    const spec = (await server.inject("/docs/json")).json();
    expect(spec.paths["/api/v1/rulesets"].get.security).toBeUndefined();
  });

  it("refuses an empty key list rather than running open", async () => {
    await expect(buildServer({ apiKeys: [] })).rejects.toThrow(/apiKeys/);
  });
});
