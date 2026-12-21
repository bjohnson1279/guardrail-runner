import { describe, expect, it } from "vitest";
import { resolvePolicyConfig } from "../../src/application/index.js";
import { PolicyInvariantError, ValidationError, getBuiltInRuleSet } from "../../src/domain/index.js";

describe("resolvePolicyConfig", () => {
  it("returns the extended built-in ruleset unchanged for an empty policy", () => {
    expect(resolvePolicyConfig({}, "ddd-strict")).toEqual(getBuiltInRuleSet("ddd-strict"));
  });

  it("applies severity, enabled and option overrides and merges options", () => {
    const ruleSet = resolvePolicyConfig({
      extends: "standard",
      failOnSeverity: "WARN",
      rules: {
        "COV-001": { options: { minLineCoverage: 90 } },
        "SCHEMA-002": { severity: "INFO" },
        "TIME-001": { enabled: false }
      },
      allowlist: [{ ruleId: "DDD-002", pathPattern: "src/domain/legacy/**", reason: "Legacy module" }]
    });

    const byId = new Map(ruleSet.rules.map((r) => [r.id, r]));
    expect(byId.get("COV-001")?.options).toEqual({ minLineCoverage: 90 });
    expect(byId.get("SCHEMA-002")?.severity).toBe("INFO");
    expect(byId.get("TIME-001")?.enabled).toBe(false);
    expect(ruleSet.failOnSeverity).toBe("WARN");
    expect(ruleSet.allowlist).toHaveLength(1);
    // Built-in defaults are not mutated.
    expect(getBuiltInRuleSet("standard").rules.find((r) => r.id === "COV-001")?.options).toEqual({
      minLineCoverage: 80
    });
  });

  it("selects rules for a custom pack list", () => {
    const ruleSet = resolvePolicyConfig({ extends: "ddd-strict", packs: ["DDD_BOUNDARIES", "TEST_COVERAGE_FLOORS"] });
    expect(ruleSet.packs).toEqual(["DDD_BOUNDARIES", "TEST_COVERAGE_FLOORS"]);
    expect(ruleSet.rules.map((r) => r.id)).toEqual(["DDD-001", "DDD-002", "COV-001", "COV-002", "COV-003"]);
  });

  it("rejects overrides for rules outside the active packs", () => {
    expect(() => resolvePolicyConfig({ extends: "ddd-strict", rules: { "COV-001": { enabled: false } } })).toThrow(
      PolicyInvariantError
    );
  });

  it("rejects unknown keys so typos are not silently ignored", () => {
    expect(() => resolvePolicyConfig({ failOnSeverty: "WARN" })).toThrow(ValidationError);
    expect(() => resolvePolicyConfig({ rules: { "DDD-001": { severty: "WARN" } } })).toThrow(ValidationError);
  });

  it("accepts a complete ruleset when rules is an array", () => {
    const full = getBuiltInRuleSet("api-contract");
    expect(resolvePolicyConfig({ ...full, id: "custom" }).id).toBe("custom");
  });

  it("rejects an unknown extends target", () => {
    expect(() => resolvePolicyConfig({ extends: "nope" })).toThrow(PolicyInvariantError);
  });
});
