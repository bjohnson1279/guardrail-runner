import { describe, expect, it } from "vitest";
import {
  runGuardrailAudit,
  diffGuardrailBaselines,
  evaluateBatchRepos,
  ValidationError,
  PolicyInvariantError
} from "../../src/index.js";

describe("Application Use Cases", () => {
  it("runs a guardrail audit via library facade and rejects offset-less timestamps", () => {
    const report = runGuardrailAudit({
      ruleSetId: "ddd-strict",
      snapshot: {
        repoId: "acme/cost-layer-engine",
        collectedAt: "2026-12-20T12:00:00Z",
        files: [{ path: "src/domain/CostLayer.ts", language: "typescript" }],
        imports: [{ sourceFile: "src/domain/CostLayer.ts", targetSpecifier: "./Money.js", line: 1 }],
        artifacts: []
      }
    });

    expect(report.summary.passed).toBe(true);
    expect(report.reportId).toMatch(/^[a-f0-9]{64}$/);

    expect(() =>
      runGuardrailAudit({
        ruleSetId: "ddd-strict",
        snapshot: {
          repoId: "acme/cost-layer-engine",
          collectedAt: "2026-12-20T12:00:00",
          files: [],
          imports: [],
          artifacts: []
        }
      })
    ).toThrow(ValidationError);
  });

  it("diffs two snapshots directly via diffGuardrailBaselines", () => {
    const diff = diffGuardrailBaselines({
      ruleSetId: "ddd-strict",
      baselineSnapshot: {
        repoId: "acme/quota-policy-engine",
        collectedAt: "2026-12-19T12:00:00Z",
        files: [],
        imports: [{ sourceFile: "src/domain/Quota.ts", targetSpecifier: "node:fs", line: 1 }],
        artifacts: []
      },
      currentSnapshot: {
        repoId: "acme/quota-policy-engine",
        collectedAt: "2026-12-20T12:00:00Z",
        files: [],
        imports: [],
        artifacts: []
      }
    });

    expect(diff.resolvedFindings).toHaveLength(1);
    expect(diff.newFindings).toHaveLength(0);
    expect(diff.regressionDetected).toBe(false);
  });

  it("isolates per-repo validation and policy failures in EvaluateBatchReposUseCase", () => {
    const batch = evaluateBatchRepos({
      items: [
        {
          ruleSetId: "ddd-strict",
          snapshot: {
            repoId: "acme/clean-repo",
            collectedAt: "2026-12-20T12:00:00Z",
            files: [],
            imports: [],
            artifacts: []
          }
        },
        {
          ruleSetId: "ddd-strict",
          snapshot: {
            repoId: "acme/bad-timestamp-repo",
            collectedAt: "2026-12-20T12:00:00",
            files: [],
            imports: [],
            artifacts: []
          }
        },
        {
          ruleSetId: "non-existent-ruleset",
          snapshot: {
            repoId: "acme/bad-policy-repo",
            collectedAt: "2026-12-20T12:00:00Z",
            files: [],
            imports: [],
            artifacts: []
          }
        }
      ]
    });

    expect(batch.summary.total).toBe(3);
    expect(batch.summary.succeeded).toBe(1);
    expect(batch.summary.failed).toBe(2);
    expect(batch.results[0]?.status).toBe("ok");
    expect(batch.results[1]?.status).toBe("error");
    if (batch.results[1]?.status === "error") {
      expect(batch.results[1].error.statusCode).toBe(400);
      expect(batch.results[1].repoId).toBe("acme/bad-timestamp-repo");
    }
    expect(batch.results[2]?.status).toBe("error");
    if (batch.results[2]?.status === "error") {
      expect(batch.results[2].error.statusCode).toBe(422);
    }
  });

  it("throws PolicyInvariantError for unknown ruleset", () => {
    expect(() =>
      runGuardrailAudit({
        ruleSetId: "does-not-exist",
        snapshot: {
          repoId: "acme/test",
          collectedAt: "2026-12-20T12:00:00Z",
          files: [],
          imports: [],
          artifacts: []
        }
      })
    ).toThrow(PolicyInvariantError);
  });
});
