import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { runGuardrailAudit, type RepoSnapshot } from "../../src/index.js";
import { collectSnapshotFromDirectory } from "../../src/infrastructure/cli/snapshotCollector.js";

function loadFixture(name: string): RepoSnapshot {
  const fullPath = resolve(process.cwd(), "tests", "fixtures", name);
  return JSON.parse(readFileSync(fullPath, "utf8")) as RepoSnapshot;
}

describe("Golden Fixtures & Self-Audit", () => {
  it("passes cleanly on the golden clean-baseline fixture with stable reportId", () => {
    const snapshot = loadFixture("clean-baseline.snapshot.json");
    const first = runGuardrailAudit({ snapshot, ruleSetId: "standard" });
    const second = runGuardrailAudit({ snapshot, ruleSetId: "standard" });

    expect(first.summary.passed).toBe(true);
    expect(first.findings).toHaveLength(0);
    expect(first.reportId).toBe(second.reportId);
    expect(first.policyDigest).toBe(second.policyDigest);
  });

  it("detects all expected polyglot violations in the golden violations fixture", () => {
    const snapshot = loadFixture("violations-polyglot.snapshot.json");
    const report = runGuardrailAudit({ snapshot, ruleSetId: "standard" });

    expect(report.summary.passed).toBe(false);
    const ruleIds = new Set(report.findings.map((f) => f.ruleId));
    expect(ruleIds).toEqual(
      new Set([
        "DDD-001",
        "DDD-002",
        "SCHEMA-001",
        "SCHEMA-002",
        "SCHEMA-003",
        "COV-001",
        "COV-002",
        "COV-003",
        "TIME-001"
      ])
    );
    expect(report.findings).toHaveLength(11);
  });

  it("self-audits guardrail-runner's own src/domain/ with zero boundary violations", () => {
    const snapshot = collectSnapshotFromDirectory(process.cwd(), {
      repoId: "guardrail-runner",
      collectedAt: "2026-12-20T12:00:00Z"
    });

    const domainFiles = snapshot.files.filter((f) => f.path.startsWith("src/domain/"));
    expect(domainFiles.length).toBeGreaterThan(0);

    // Ensure zero node:* imports anywhere in src/domain/
    const domainNodeImports = snapshot.imports.filter(
      (i) => i.sourceFile.startsWith("src/domain/") && i.targetSpecifier.startsWith("node:")
    );
    expect(domainNodeImports).toHaveLength(0);

    const report = runGuardrailAudit({ snapshot, ruleSetId: "ddd-strict" });
    expect(report.summary.passed).toBe(true);
    expect(report.findings).toHaveLength(0);
  });
});
