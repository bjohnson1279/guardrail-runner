import { describe, expect, it } from "vitest";
import { buildApp } from "../../src/api/app.js";
import { handler } from "../../src/lambda.js";
import { readRequiredApiKeys } from "../../src/infrastructure/http/serverConfig.js";
import { RepoSnapshotSchema } from "../../src/schemas/index.js";

const LAMBDA_KEY = "l".repeat(32);
process.env.GUARDRAIL_API_KEYS = LAMBDA_KEY;

describe("Multi-adapter deployment targets", () => {
  it("exports Zod schemas from src/schemas without HTTP dependencies", () => {
    const parsed = RepoSnapshotSchema.safeParse({
      repoId: "acme/schema-check",
      collectedAt: "2026-12-20T12:00:00Z",
      files: [],
      imports: [],
      artifacts: []
    });
    expect(parsed.success).toBe(true);
  });

  it("supports buildApp({ enableDocs: false }) disabling /docs while serving /api/v1/*", async () => {
    const app = await buildApp({ logger: false, enableDocs: false });
    await app.ready();
    try {
      const health = await app.inject({ method: "GET", url: "/api/v1/health" });
      expect(health.statusCode).toBe(200);
      expect(health.json()).toMatchObject({ status: "ok", service: "guardrail-runner" });

      const docs = await app.inject({ method: "GET", url: "/docs/json" });
      expect(docs.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it("handles API Gateway events via AWS Lambda adapter with docs disabled", async () => {
    const healthEvent = {
      httpMethod: "GET",
      path: "/api/v1/health",
      headers: {},
      queryStringParameters: null,
      body: null,
      isBase64Encoded: false,
      requestContext: {
        httpMethod: "GET",
        path: "/api/v1/health",
        requestId: "req-1"
      }
    };

    const res1 = (await handler(healthEvent, {})) as { statusCode: number; body: string };
    expect(res1.statusCode).toBe(200);
    expect(JSON.parse(res1.body)).toMatchObject({ status: "ok", service: "guardrail-runner" });

    // Second warm invocation verifies cached proxy and disabled /docs
    const docsEvent = {
      ...healthEvent,
      path: "/docs/json",
      requestContext: { ...healthEvent.requestContext, path: "/docs/json", requestId: "req-2" }
    };
    const res2 = (await handler(docsEvent, {})) as { statusCode: number };
    expect(res2.statusCode).toBe(404);

    const rulesetsEvent = {
      ...healthEvent,
      path: "/api/v1/rulesets",
      requestContext: { ...healthEvent.requestContext, path: "/api/v1/rulesets", requestId: "req-3" }
    };
    const unauthenticated = (await handler(rulesetsEvent, {})) as { statusCode: number };
    expect(unauthenticated.statusCode).toBe(401);

    const authenticated = (await handler(
      { ...rulesetsEvent, headers: { authorization: `Bearer ${LAMBDA_KEY}` } },
      {}
    )) as { statusCode: number };
    expect(authenticated.statusCode).toBe(200);
  });

  it("refuses to run the Lambda target without GUARDRAIL_API_KEYS", () => {
    expect(() => readRequiredApiKeys({})).toThrow(/GUARDRAIL_API_KEYS/);
  });
});
