import { PolicyInvariantError } from "../errors.js";
import type { GuardrailFinding, GuardrailRule, RepoSnapshot } from "../types.js";
import { canonicalJson, sha256Hex } from "../utils/sha256.js";

function readThreshold(rule: GuardrailRule, key: string, fallback: number): number {
  const raw = rule.options?.[key];
  if (raw === undefined) {
    return fallback;
  }
  if (typeof raw !== "number" || Number.isNaN(raw) || raw < 0 || raw > 100) {
    throw new PolicyInvariantError(
      `Rule "${rule.id}" option "${key}" must be a number between 0 and 100.`,
      { ruleId: rule.id, option: key, value: raw }
    );
  }
  return raw;
}

export class CoverageFloorEvaluator {
  public evaluate(snapshot: RepoSnapshot, rules: readonly GuardrailRule[]): GuardrailFinding[] {
    const activeRules = rules.filter((r) => r.pack === "TEST_COVERAGE_FLOORS" && r.enabled);
    if (activeRules.length === 0) {
      return [];
    }

    // Always validate thresholds even if snapshot has no metrics
    const checks: Array<{
      rule: GuardrailRule;
      metricName: string;
      actual: number | undefined;
      threshold: number;
    }> = [];

    for (const rule of activeRules) {
      if (rule.id === "COV-001") {
        checks.push({
          rule,
          metricName: "lineCoverage",
          actual: snapshot.metrics?.lineCoverage,
          threshold: readThreshold(rule, "minLineCoverage", 80)
        });
      } else if (rule.id === "COV-002") {
        checks.push({
          rule,
          metricName: "branchCoverage",
          actual: snapshot.metrics?.branchCoverage,
          threshold: readThreshold(rule, "minBranchCoverage", 70)
        });
      } else if (rule.id === "COV-003") {
        checks.push({
          rule,
          metricName: "functionCoverage",
          actual: snapshot.metrics?.functionCoverage,
          threshold: readThreshold(rule, "minFunctionCoverage", 80)
        });
      }
    }

    if (!snapshot.metrics) {
      return [];
    }

    const findings: GuardrailFinding[] = [];
    for (const check of checks) {
      if (check.actual === undefined) {
        continue;
      }
      if (check.actual < check.threshold) {
        const findingId = sha256Hex(
          canonicalJson({
            ruleId: check.rule.id,
            filePath: "metrics/coverage",
            symbol: check.metricName
          })
        ).slice(0, 16);

        findings.push({
          findingId,
          ruleId: check.rule.id,
          pack: "TEST_COVERAGE_FLOORS",
          severity: check.rule.severity,
          message: `${check.metricName} is ${check.actual.toFixed(2)}%, below required floor of ${check.threshold.toFixed(2)}%.`,
          filePath: "metrics/coverage",
          symbol: check.metricName,
          remediation: `Increase test coverage for ${check.metricName} to at least ${check.threshold}%.`,
          metadata: {
            metric: check.metricName,
            actual: check.actual,
            threshold: check.threshold
          }
        });
      }
    }

    return findings;
  }
}
