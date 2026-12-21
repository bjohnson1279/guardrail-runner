import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  GuardrailEngine,
  ImportBoundaryEvaluator,
  SchemaDriftEvaluator,
  getBuiltInRuleSet,
  listBuiltInRuleSets,
  PolicyInvariantError,
  ValidationError,
  sha256Hex,
  isOffsetAwareIsoTimestamp,
  type RepoSnapshot,
  type GuardrailRuleSet
} from "../../src/domain/index.js";

function makeCleanSnapshot(overrides: Partial<RepoSnapshot> = {}): RepoSnapshot {
  return {
    repoId: "acme/payroll-engine",
    commitSha: "abc1234",
    collectedAt: "2026-12-20T12:00:00Z",
    files: [
      { path: "src/domain/PayrollCalculator.ts", language: "typescript", linesOfCode: 120 },
      { path: "src/infrastructure/http/server.ts", language: "typescript", linesOfCode: 80 }
    ],
    imports: [
      {
        sourceFile: "src/domain/PayrollCalculator.ts",
        targetSpecifier: "./Money.js",
        line: 1,
        kind: "esm"
      },
      {
        sourceFile: "src/infrastructure/http/server.ts",
        targetSpecifier: "fastify",
        line: 1,
        kind: "esm"
      }
    ],
    artifacts: [
      {
        kind: "openapi_spec",
        path: "openapi.yaml",
        routes: [
          { method: "GET", path: "/api/v1/health" },
          { method: "POST", path: "/api/v1/payroll/{runId}", requestSchema: "RunPayrollInput" }
        ],
        schemas: {
          RunPayrollInput: ["runId", "effectiveAt", "currency"]
        }
      },
      {
        kind: "code_routes",
        path: "src/infrastructure/http/routes.ts",
        routes: [
          { method: "GET", path: "/api/v1/health" },
          { method: "POST", path: "/api/v1/payroll/:runId", requestSchema: "RunPayrollInput" }
        ]
      },
      {
        kind: "zod_schema",
        path: "src/application/schemas.ts",
        name: "RunPayrollInput",
        fields: ["runId", "effectiveAt", "currency"]
      },
      {
        kind: "timestamp_sample",
        path: "tests/fixtures/run.json",
        line: 4,
        field: "effectiveAt",
        value: "2026-12-20T12:00:00-07:00"
      }
    ],
    metrics: {
      lineCoverage: 92,
      branchCoverage: 85,
      functionCoverage: 95
    },
    ...overrides
  };
}

describe("Domain crypto & timestamp utilities", () => {
  it("matches Node.js crypto SHA-256 output deterministically", () => {
    const inputs = ["", "guardrail-runner", "a".repeat(200), '{"a":1,"b":"hello 🌍"}'];
    for (const input of inputs) {
      const expected = createHash("sha256").update(input, "utf8").digest("hex");
      expect(sha256Hex(input)).toBe(expected);
    }
  });

  it("validates offset-aware ISO-8601 timestamps and rejects offset-less timestamps", () => {
    expect(isOffsetAwareIsoTimestamp("2026-12-20T12:00:00Z")).toBe(true);
    expect(isOffsetAwareIsoTimestamp("2026-12-20T12:00:00.123+05:30")).toBe(true);
    expect(isOffsetAwareIsoTimestamp("2026-12-20T12:00:00-07:00")).toBe(true);
    expect(isOffsetAwareIsoTimestamp("2026-12-20T12:00:00")).toBe(false);
    expect(isOffsetAwareIsoTimestamp("2026-12-20")).toBe(false);
    expect(isOffsetAwareIsoTimestamp("not-a-timestamp")).toBe(false);
  });
});

describe("ImportBoundaryEvaluator", () => {
  it("detects forbidden I/O, HTTP, DB, child_process, and infrastructure imports in TypeScript domain files", () => {
    const evaluator = new ImportBoundaryEvaluator();
    const ruleSet = getBuiltInRuleSet("ddd-strict");
    const snapshot = makeCleanSnapshot({
      imports: [
        { sourceFile: "src/domain/OrderService.ts", targetSpecifier: "node:fs", line: 2, kind: "esm" },
        { sourceFile: "src/domain/OrderService.ts", targetSpecifier: "fastify", line: 3, kind: "esm" },
        { sourceFile: "src/domain/OrderService.ts", targetSpecifier: "@prisma/client", line: 4, kind: "esm" },
        { sourceFile: "src/domain/OrderService.ts", targetSpecifier: "child_process", line: 5, kind: "esm" },
        { sourceFile: "src/domain/OrderService.ts", targetSpecifier: "../infrastructure/db.js", line: 6, kind: "esm" },
        { sourceFile: "src/infrastructure/db.ts", targetSpecifier: "pg", line: 1, kind: "esm" }
      ]
    });

    const findings = evaluator.evaluate(snapshot, ruleSet.rules);
    expect(findings).toHaveLength(5);
    expect(findings.filter((f) => f.ruleId === "DDD-001")).toHaveLength(4);
    expect(findings.filter((f) => f.ruleId === "DDD-002")).toHaveLength(1);
    expect(findings.every((f) => f.filePath === "src/domain/OrderService.ts")).toBe(true);
  });

  it("detects forbidden imports in PHP/Laravel domain path conventions", () => {
    const evaluator = new ImportBoundaryEvaluator();
    const ruleSet = getBuiltInRuleSet("ddd-strict");
    const snapshot = makeCleanSnapshot({
      imports: [
        {
          sourceFile: "app/Domain/Billing/InvoiceCalculator.php",
          targetSpecifier: "Illuminate\\Support\\Facades\\DB",
          line: 5,
          kind: "php-use"
        },
        {
          sourceFile: "app/Domain/Billing/InvoiceCalculator.php",
          targetSpecifier: "GuzzleHttp\\Client",
          line: 6,
          kind: "php-use"
        },
        {
          sourceFile: "src\\Domain\\Ledger\\LedgerEntry.php",
          targetSpecifier: "App\\Infrastructure\\Persistence\\EloquentLedgerRepo",
          line: 7,
          kind: "php-use"
        },
        {
          sourceFile: "app/Http/Controllers/InvoiceController.php",
          targetSpecifier: "Illuminate\\Http\\Request",
          line: 4,
          kind: "php-use"
        }
      ]
    });

    const findings = evaluator.evaluate(snapshot, ruleSet.rules);
    expect(findings).toHaveLength(3);
    expect(findings.map((f) => f.ruleId)).toEqual(["DDD-001", "DDD-001", "DDD-002"]);
  });
});

describe("SchemaDriftEvaluator", () => {
  it("passes cleanly when code routes, OpenAPI routes, and Zod schemas match", () => {
    const evaluator = new SchemaDriftEvaluator();
    const ruleSet = getBuiltInRuleSet("api-contract");
    const findings = evaluator.evaluate(makeCleanSnapshot(), ruleSet.rules);
    expect(findings).toHaveLength(0);
  });

  it("detects undocumented code routes, unimplemented OpenAPI routes, and Zod/OpenAPI field drift", () => {
    const evaluator = new SchemaDriftEvaluator();
    const ruleSet = getBuiltInRuleSet("api-contract");
    const snapshot = makeCleanSnapshot({
      artifacts: [
        {
          kind: "openapi_spec",
          path: "openapi.yaml",
          routes: [
            { method: "GET", path: "/api/v1/health" },
            { method: "DELETE", path: "/api/v1/legacy/{id}" }
          ],
          schemas: {
            CreateAuditInput: ["repoId", "ruleSetId"]
          }
        },
        {
          kind: "code_routes",
          path: "src/infrastructure/http/routes.ts",
          routes: [
            { method: "GET", path: "/api/v1/health" },
            { method: "POST", path: "/api/v1/audits/run" }
          ]
        },
        {
          kind: "zod_schema",
          path: "src/application/schemas.ts",
          name: "CreateAuditInput",
          fields: ["repoId", "ruleSetId", "extraUndocumentedField"]
        }
      ]
    });

    const findings = evaluator.evaluate(snapshot, ruleSet.rules);
    expect(findings.map((f) => f.ruleId).sort()).toEqual(["SCHEMA-001", "SCHEMA-002", "SCHEMA-003"]);
  });
});

describe("GuardrailEngine", () => {
  it("produces deterministic reportId, policyDigest, and findingIds across repeated evaluations", () => {
    const engine = new GuardrailEngine();
    const ruleSet = getBuiltInRuleSet("standard");
    const snapshot = makeCleanSnapshot({
      imports: [
        { sourceFile: "src/domain/Bad.ts", targetSpecifier: "axios", line: 10, kind: "esm" }
      ]
    });

    const reportA = engine.evaluate(snapshot, ruleSet);
    const reportB = engine.evaluate(structuredClone(snapshot), structuredClone(ruleSet));

    expect(reportA.reportId).toBe(reportB.reportId);
    expect(reportA.policyDigest).toBe(reportB.policyDigest);
    expect(reportA.reportId).toMatch(/^[a-f0-9]{64}$/);
    expect(reportA.policyDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(reportA.findings[0]?.findingId).toBe(reportB.findings[0]?.findingId);
    expect(reportA.summary.passed).toBe(false);
    expect(reportA.auditTrail.length).toBeGreaterThan(0);
  });

  it("applies allowlist suppressions and records them in auditTrail", () => {
    const engine = new GuardrailEngine();
    const base = getBuiltInRuleSet("ddd-strict");
    const ruleSet: GuardrailRuleSet = {
      ...base,
      allowlist: [
        {
          ruleId: "DDD-001",
          pathPattern: "src/domain/legacy/*",
          targetSpecifier: "node:fs",
          reason: "Temporary migration exception tracked in JIRA-42"
        }
      ]
    };

    const snapshot = makeCleanSnapshot({
      imports: [
        { sourceFile: "src/domain/legacy/Loader.ts", targetSpecifier: "node:fs", line: 1 }
      ]
    });

    const report = engine.evaluate(snapshot, ruleSet);
    expect(report.findings).toHaveLength(0);
    expect(report.suppressedFindings).toHaveLength(1);
    expect(report.summary.suppressedCount).toBe(1);
    expect(report.summary.passed).toBe(true);
    expect(report.auditTrail.some((e) => e.phase === "ALLOWLIST_SUPPRESS")).toBe(true);
  });

  it("computes regression diffs with newFindings, resolvedFindings, and unchangedFindings", () => {
    const engine = new GuardrailEngine();
    const ruleSet = getBuiltInRuleSet("standard");

    const baselineSnap = makeCleanSnapshot({
      imports: [
        { sourceFile: "src/domain/A.ts", targetSpecifier: "node:fs", line: 1 },
        { sourceFile: "src/domain/B.ts", targetSpecifier: "fastify", line: 2 }
      ]
    });
    const currentSnap = makeCleanSnapshot({
      imports: [
        { sourceFile: "src/domain/B.ts", targetSpecifier: "fastify", line: 2 },
        { sourceFile: "src/domain/C.ts", targetSpecifier: "pg", line: 3 }
      ]
    });

    const baseline = engine.evaluate(baselineSnap, ruleSet);
    const current = engine.evaluate(currentSnap, ruleSet);
    const diff = engine.diff(baseline, current);

    expect(diff.newFindings).toHaveLength(1);
    expect(diff.newFindings[0]?.filePath).toBe("src/domain/C.ts");
    expect(diff.resolvedFindings).toHaveLength(1);
    expect(diff.resolvedFindings[0]?.filePath).toBe("src/domain/A.ts");
    expect(diff.unchangedFindings).toHaveLength(1);
    expect(diff.unchangedFindings[0]?.filePath).toBe("src/domain/B.ts");
    expect(diff.regressionDetected).toBe(true);
  });

  it("treats a finding whose line moved as unchanged, but counts an added duplicate as new", () => {
    const engine = new GuardrailEngine();
    const ruleSet = getBuiltInRuleSet("ddd-strict");

    const baseline = engine.evaluate(
      makeCleanSnapshot({
        imports: [{ sourceFile: "src/domain/A.ts", targetSpecifier: "node:fs", line: 1 }]
      }),
      ruleSet
    );
    const current = engine.evaluate(
      makeCleanSnapshot({
        imports: [
          { sourceFile: "src/domain/A.ts", targetSpecifier: "node:fs", line: 5 },
          { sourceFile: "src/domain/A.ts", targetSpecifier: "node:fs", line: 9 }
        ]
      }),
      ruleSet
    );
    const diff = engine.diff(baseline, current);

    expect(diff.unchangedFindings.map((f) => f.line)).toEqual([5]);
    expect(diff.newFindings.map((f) => f.line)).toEqual([9]);
    expect(diff.resolvedFindings).toHaveLength(0);
    expect(engine.diff(baseline, current)).toEqual(diff);
  });

  it("evaluates coverage floors and offset-less ISO timestamps", () => {
    const engine = new GuardrailEngine();
    const ruleSet = getBuiltInRuleSet("quality-gates");
    const snapshot = makeCleanSnapshot({
      metrics: { lineCoverage: 60, branchCoverage: 50, functionCoverage: 70 },
      artifacts: [
        {
          kind: "timestamp_sample",
          path: "src/domain/Event.ts",
          line: 12,
          field: "occurredAt",
          value: "2026-12-20T10:15:00"
        }
      ]
    });

    const report = engine.evaluate(snapshot, ruleSet);
    const ruleIds = report.findings.map((f) => f.ruleId);
    expect(ruleIds).toContain("COV-001");
    expect(ruleIds).toContain("COV-002");
    expect(ruleIds).toContain("COV-003");
    expect(ruleIds).toContain("TIME-001");
    expect(report.summary.passed).toBe(false);
  });

  it("rejects offset-less snapshot collectedAt and invalid policy invariants", () => {
    const engine = new GuardrailEngine();
    const ruleSet = getBuiltInRuleSet("standard");

    expect(() =>
      engine.evaluate(makeCleanSnapshot({ collectedAt: "2026-12-20T12:00:00" }), ruleSet)
    ).toThrow(ValidationError);

    const badRuleSet: GuardrailRuleSet = {
      ...ruleSet,
      rules: [
        ...ruleSet.rules,
        {
          id: "DDD-001",
          pack: "DDD_BOUNDARIES",
          title: "Duplicate",
          description: "Duplicate ID",
          severity: "ERROR",
          enabled: true
        }
      ]
    };
    expect(() => engine.evaluate(makeCleanSnapshot(), badRuleSet)).toThrow(PolicyInvariantError);
    expect(listBuiltInRuleSets().length).toBeGreaterThanOrEqual(4);
  });
});
