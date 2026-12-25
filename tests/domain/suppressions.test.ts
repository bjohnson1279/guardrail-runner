import { describe, expect, it } from "vitest";
import { RunGuardrailAuditUseCase } from "../../src/application/index.js";
import {
  GuardrailEngine,
  PolicyInvariantError,
  ValidationError,
  getBuiltInRuleSet,
  type AllowlistEntry,
  type AuditReport,
  type InlineSuppression
} from "../../src/domain/index.js";

function audit(options: {
  allowlist?: AllowlistEntry[];
  suppressions?: InlineSuppression[];
  collectedAt?: string;
}): AuditReport {
  return new RunGuardrailAuditUseCase().execute({
    ruleSet: { ...getBuiltInRuleSet("ddd-strict"), allowlist: options.allowlist ?? [] },
    snapshot: {
      repoId: "acme/ledger",
      collectedAt: options.collectedAt ?? "2026-12-20T12:00:00Z",
      imports: [
        { sourceFile: "src/domain/A.ts", targetSpecifier: "node:fs", line: 3 },
        { sourceFile: "src/domain/A.ts", targetSpecifier: "../infrastructure/db.js", line: 4 }
      ],
      suppressions: options.suppressions
    }
  });
}

const active = (report: AuditReport): string[] => report.findings.map((f) => f.ruleId);
const entry = (expiresOn?: string): AllowlistEntry => ({ ruleId: "DDD-001", reason: "ARCH-142", expiresOn });

describe("allowlist expiry", () => {
  it.each([
    ["on the last instant of the expiry date in UTC", "2026-12-20T23:59:59.999Z", ["DDD-002"]],
    ["at midnight UTC after the expiry date", "2026-12-21T00:00:00Z", ["DDD-001", "DDD-002"]],
    ["when the local date is later but the UTC date is not", "2026-12-21T05:00:00+07:00", ["DDD-002"]],
    ["when the local date is not later but the UTC date is", "2026-12-20T20:00:00-07:00", ["DDD-001", "DDD-002"]]
  ])("compares with collectedAt %s", (_, collectedAt, expected) => {
    expect(active(audit({ allowlist: [entry("2026-12-20")], collectedAt }))).toEqual(expected);
  });

  it("records an expired entry and how many findings it no longer covers", () => {
    const trail = audit({ allowlist: [entry("2026-12-01")] }).auditTrail;
    const expired = trail.filter((e) => e.phase === "ALLOWLIST_EXPIRED");
    expect(expired).toHaveLength(1);
    expect(expired[0]?.detail).toContain("DDD-001");
    expect(expired[0]?.detail).toContain("expired on 2026-12-01");
    expect(expired[0]?.detail).toContain("ARCH-142");
    expect(expired[0]?.detail).toContain("1 active finding");
  });

  it("falls through to a later entry that has not expired", () => {
    const report = audit({ allowlist: [entry("2026-12-01"), entry("2027-01-31")] });
    expect(active(report)).toEqual(["DDD-002"]);
    expect(report.auditTrail.find((e) => e.phase === "ALLOWLIST_EXPIRED")?.detail).toContain("0 active findings");
  });

  it.each(["2026-02-30", "2026-13-01", "12/31/2026", "2026-12-31T00:00:00Z"])(
    "rejects %s as an expiry date",
    (expiresOn) => {
      expect(() => audit({ allowlist: [entry(expiresOn)] })).toThrow(ValidationError);
      const ruleSet = { ...getBuiltInRuleSet("ddd-strict"), allowlist: [entry(expiresOn)] };
      expect(() => new GuardrailEngine().validateRuleSet(ruleSet)).toThrow(PolicyInvariantError);
    }
  );

  it("rejects a misspelled key, which would otherwise never expire", () => {
    const misspelled = { ruleId: "DDD-001", reason: "ARCH-142", expiresAt: "2026-12-01" };
    expect(() => audit({ allowlist: [misspelled] })).toThrow(ValidationError);
  });
});

describe("inline suppressions", () => {
  it("suppresses only the named rule on the covered line, with its reason in the audit trail", () => {
    const report = audit({
      suppressions: [{ path: "./src/domain/A.ts", line: 3, ruleIds: ["DDD-001", "DDD-002"], reason: "Boot loader" }]
    });
    expect(active(report)).toEqual(["DDD-002"]);
    expect(report.suppressedFindings.map((f) => f.ruleId)).toEqual(["DDD-001"]);
    expect(report.auditTrail.find((e) => e.phase === "INLINE_SUPPRESS")?.detail).toContain("Boot loader");
  });

  it("covers the whole file when no line is given", () => {
    const report = audit({
      suppressions: [{ path: "src/domain/A.ts", ruleIds: ["DDD-001", "DDD-002"], reason: "Generated" }]
    });
    expect(report.summary).toMatchObject({ totalFindings: 0, suppressedCount: 2, passed: true });
  });

  it.each([
    ["another rule", { path: "src/domain/A.ts", line: 3, ruleIds: ["TIME-001"], reason: "x" }],
    ["another line", { path: "src/domain/A.ts", line: 2, ruleIds: ["DDD-001"], reason: "x" }],
    ["another file", { path: "src/domain/B.ts", ruleIds: ["DDD-001"], reason: "x" }]
  ])("does not match %s", (_, suppression) => {
    expect(active(audit({ suppressions: [suppression] }))).toEqual(["DDD-001", "DDD-002"]);
  });
});
