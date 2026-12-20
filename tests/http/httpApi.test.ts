import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../../src/infrastructure/http/app.js";

describe("Fastify HTTP API (/api/v1 & /docs)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildServer({ logger: false });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it("serves GET /api/v1/health and OpenAPI spec at /docs/json", async () => {
    const health = await app.inject({ method: "GET", url: "/api/v1/health" });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toMatchObject({ status: "ok", service: "guardrail-runner" });

    const docs = await app.inject({ method: "GET", url: "/docs/json" });
    expect(docs.statusCode).toBe(200);
    const spec = docs.json() as { openapi: string; paths: Record<string, unknown> };
    expect(spec.openapi).toBe("3.1.0");
    expect(spec.paths["/api/v1/audits/run"]).toBeDefined();
  });

  it("serves GET /api/v1/rulesets", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/rulesets" });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { ruleSets: Array<{ id: string }> };
    expect(body.ruleSets.map((r) => r.id)).toContain("standard");
  });

  it("evaluates POST /api/v1/audits/run and returns RFC 7807 for 400 and 422 errors", async () => {
    const okRes = await app.inject({
      method: "POST",
      url: "/api/v1/audits/run",
      payload: {
        ruleSetId: "ddd-strict",
        snapshot: {
          repoId: "acme/http-test",
          collectedAt: "2026-12-20T12:00:00Z",
          files: [],
          imports: [{ sourceFile: "src/domain/Service.ts", targetSpecifier: "fastify", line: 1 }],
          artifacts: []
        }
      }
    });
    expect(okRes.statusCode).toBe(200);
    const report = okRes.json() as { summary: { passed: boolean; errorCount: number } };
    expect(report.summary.passed).toBe(false);
    expect(report.summary.errorCount).toBe(1);

    // 400 RFC 7807 for offset-less timestamp
    const badTimestamp = await app.inject({
      method: "POST",
      url: "/api/v1/audits/run",
      payload: {
        ruleSetId: "ddd-strict",
        snapshot: {
          repoId: "acme/http-test",
          collectedAt: "2026-12-20T12:00:00",
          files: [],
          imports: [],
          artifacts: []
        }
      }
    });
    expect(badTimestamp.statusCode).toBe(400);
    expect(badTimestamp.headers["content-type"]).toContain("application/problem+json");
    expect(badTimestamp.json()).toMatchObject({
      status: 400,
      title: "Validation Error",
      code: "VALIDATION_ERROR"
    });

    // 422 RFC 7807 for unknown ruleset policy invariant error
    const badPolicy = await app.inject({
      method: "POST",
      url: "/api/v1/audits/run",
      payload: {
        ruleSetId: "unknown-policy",
        snapshot: {
          repoId: "acme/http-test",
          collectedAt: "2026-12-20T12:00:00Z",
          files: [],
          imports: [],
          artifacts: []
        }
      }
    });
    expect(badPolicy.statusCode).toBe(422);
    expect(badPolicy.headers["content-type"]).toContain("application/problem+json");
    expect(badPolicy.json()).toMatchObject({
      status: 422,
      title: "Policy Invariant Violation",
      code: "POLICY_INVARIANT_ERROR"
    });
  });

  it("evaluates POST /api/v1/audits/batch isolating per-repo failures", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/audits/batch",
      payload: {
        items: [
          {
            ruleSetId: "ddd-strict",
            snapshot: {
              repoId: "acme/repo-1",
              collectedAt: "2026-12-20T12:00:00Z",
              files: [],
              imports: [],
              artifacts: []
            }
          },
          {
            ruleSetId: "ddd-strict",
            snapshot: {
              repoId: "acme/repo-2",
              collectedAt: "invalid-date",
              files: [],
              imports: [],
              artifacts: []
            }
          }
        ]
      }
    });

    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      summary: { total: number; succeeded: number; failed: number };
      results: Array<{ status: string }>;
    };
    expect(body.summary).toMatchObject({ total: 2, succeeded: 1, failed: 1 });
    expect(body.results[0]?.status).toBe("ok");
    expect(body.results[1]?.status).toBe("error");
  });

  it("evaluates POST /api/v1/audits/diff and rejects cross-repo diffs with 422", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/audits/diff",
      payload: {
        ruleSetId: "ddd-strict",
        baselineSnapshot: {
          repoId: "acme/diff-repo",
          collectedAt: "2026-12-19T12:00:00Z",
          files: [],
          imports: [],
          artifacts: []
        },
        currentSnapshot: {
          repoId: "acme/diff-repo",
          collectedAt: "2026-12-20T12:00:00Z",
          files: [],
          imports: [{ sourceFile: "src/domain/NewLeak.ts", targetSpecifier: "pg", line: 1 }],
          artifacts: []
        }
      }
    });

    expect(res.statusCode).toBe(200);
    const diff = res.json() as { regressionDetected: boolean; summary: { newCount: number } };
    expect(diff.regressionDetected).toBe(true);
    expect(diff.summary.newCount).toBe(1);

    const crossRepo = await app.inject({
      method: "POST",
      url: "/api/v1/audits/diff",
      payload: {
        ruleSetId: "ddd-strict",
        baselineSnapshot: {
          repoId: "acme/repo-a",
          collectedAt: "2026-12-19T12:00:00Z",
          files: [],
          imports: [],
          artifacts: []
        },
        currentSnapshot: {
          repoId: "acme/repo-b",
          collectedAt: "2026-12-20T12:00:00Z",
          files: [],
          imports: [],
          artifacts: []
        }
      }
    });
    expect(crossRepo.statusCode).toBe(422);
    expect(crossRepo.headers["content-type"]).toContain("application/problem+json");
  });
});
