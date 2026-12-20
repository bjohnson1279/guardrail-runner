import { PolicyInvariantError } from "../errors.js";
import type { GuardrailRule, GuardrailRuleSet, RulePackId } from "../types.js";

export const ALL_RULE_PACKS: readonly RulePackId[] = [
  "DDD_BOUNDARIES",
  "OPENAPI_SCHEMA_DRIFT",
  "TEST_COVERAGE_FLOORS",
  "OFFSET_ISO_GUARD"
] as const;

export const DEFAULT_RULES: readonly GuardrailRule[] = [
  {
    id: "DDD-001",
    pack: "DDD_BOUNDARIES",
    title: "No I/O, HTTP, database, or child-process imports in domain layer",
    description:
      "Domain modules must remain pure and deterministic without filesystem, HTTP, database, or process-spawning dependencies.",
    severity: "ERROR",
    enabled: true
  },
  {
    id: "DDD-002",
    pack: "DDD_BOUNDARIES",
    title: "No outer-layer (infrastructure/application/http) imports in domain layer",
    description:
      "Domain modules must not depend on application or infrastructure adapters to preserve the dependency inversion boundary.",
    severity: "ERROR",
    enabled: true
  },
  {
    id: "SCHEMA-001",
    pack: "OPENAPI_SCHEMA_DRIFT",
    title: "Code route missing from OpenAPI specification",
    description: "Every exposed HTTP route in code must be documented in the OpenAPI contract.",
    severity: "ERROR",
    enabled: true
  },
  {
    id: "SCHEMA-002",
    pack: "OPENAPI_SCHEMA_DRIFT",
    title: "OpenAPI route missing from code implementation",
    description: "Documented OpenAPI routes should correspond to implemented code routes.",
    severity: "WARN",
    enabled: true
  },
  {
    id: "SCHEMA-003",
    pack: "OPENAPI_SCHEMA_DRIFT",
    title: "Schema field drift between Zod/code and OpenAPI specification",
    description:
      "Named request/response schemas defined in Zod must match the field set declared in OpenAPI.",
    severity: "ERROR",
    enabled: true
  },
  {
    id: "COV-001",
    pack: "TEST_COVERAGE_FLOORS",
    title: "Line coverage below required floor",
    description: "Repository line coverage must meet or exceed the configured threshold.",
    severity: "ERROR",
    enabled: true,
    options: { minLineCoverage: 80 }
  },
  {
    id: "COV-002",
    pack: "TEST_COVERAGE_FLOORS",
    title: "Branch coverage below required floor",
    description: "Repository branch coverage should meet or exceed the configured threshold.",
    severity: "WARN",
    enabled: true,
    options: { minBranchCoverage: 70 }
  },
  {
    id: "COV-003",
    pack: "TEST_COVERAGE_FLOORS",
    title: "Function coverage below required floor",
    description: "Repository function coverage should meet or exceed the configured threshold.",
    severity: "WARN",
    enabled: true,
    options: { minFunctionCoverage: 80 }
  },
  {
    id: "TIME-001",
    pack: "OFFSET_ISO_GUARD",
    title: "Offset-less ISO-8601 timestamp detected",
    description:
      "Timestamps must include an explicit UTC indicator (Z) or numeric UTC offset (±HH:MM) to prevent timezone ambiguity.",
    severity: "ERROR",
    enabled: true
  }
];

function cloneRulesForPacks(packs: readonly RulePackId[]): GuardrailRule[] {
  const packSet = new Set<RulePackId>(packs);
  return DEFAULT_RULES.filter((r) => packSet.has(r.pack)).map((r) => ({
    ...r,
    options: r.options ? { ...r.options } : undefined
  }));
}

const BUILT_IN_RULESETS: readonly GuardrailRuleSet[] = [
  {
    id: "standard",
    name: "Standard Enterprise Guardrails",
    version: "1.0.0",
    packs: [
      "DDD_BOUNDARIES",
      "OPENAPI_SCHEMA_DRIFT",
      "TEST_COVERAGE_FLOORS",
      "OFFSET_ISO_GUARD"
    ],
    rules: cloneRulesForPacks([
      "DDD_BOUNDARIES",
      "OPENAPI_SCHEMA_DRIFT",
      "TEST_COVERAGE_FLOORS",
      "OFFSET_ISO_GUARD"
    ]),
    allowlist: [],
    failOnSeverity: "ERROR"
  },
  {
    id: "ddd-strict",
    name: "DDD Domain Purity & Timestamp Guard",
    version: "1.0.0",
    packs: ["DDD_BOUNDARIES", "OFFSET_ISO_GUARD"],
    rules: cloneRulesForPacks(["DDD_BOUNDARIES", "OFFSET_ISO_GUARD"]),
    allowlist: [],
    failOnSeverity: "ERROR"
  },
  {
    id: "api-contract",
    name: "OpenAPI & Zod Contract Drift",
    version: "1.0.0",
    packs: ["OPENAPI_SCHEMA_DRIFT"],
    rules: cloneRulesForPacks(["OPENAPI_SCHEMA_DRIFT"]),
    allowlist: [],
    failOnSeverity: "ERROR"
  },
  {
    id: "quality-gates",
    name: "Coverage Floors & Offset-Aware Timestamps",
    version: "1.0.0",
    packs: ["TEST_COVERAGE_FLOORS", "OFFSET_ISO_GUARD"],
    rules: cloneRulesForPacks(["TEST_COVERAGE_FLOORS", "OFFSET_ISO_GUARD"]),
    allowlist: [],
    failOnSeverity: "ERROR"
  }
];

export function listBuiltInRuleSets(): GuardrailRuleSet[] {
  return BUILT_IN_RULESETS.map((rs) => ({
    ...rs,
    packs: [...rs.packs],
    rules: rs.rules.map((r) => ({ ...r, options: r.options ? { ...r.options } : undefined })),
    allowlist: rs.allowlist.map((a) => ({ ...a }))
  }));
}

export function getBuiltInRuleSet(id: string): GuardrailRuleSet {
  const found = BUILT_IN_RULESETS.find((rs) => rs.id === id);
  if (!found) {
    throw new PolicyInvariantError(`Unknown built-in ruleset "${id}"`, {
      ruleSetId: id,
      availableRuleSets: BUILT_IN_RULESETS.map((r) => r.id)
    });
  }
  return {
    ...found,
    packs: [...found.packs],
    rules: found.rules.map((r) => ({ ...r, options: r.options ? { ...r.options } : undefined })),
    allowlist: found.allowlist.map((a) => ({ ...a }))
  };
}
