import { PolicyInvariantError, ValidationError } from "../errors.js";
import { ALL_RULE_PACKS } from "../rules/builtInRuleSets.js";
import type {
  AllowlistEntry,
  AuditDiffReport,
  AuditEntry,
  AuditReport,
  GuardrailFinding,
  GuardrailRuleSet,
  InlineSuppression,
  RepoSnapshot,
  Severity
} from "../types.js";
import { matchesPathPattern, normalizeRepoPath } from "../utils/pathMatch.js";
import { canonicalJson, sha256Hex } from "../utils/sha256.js";
import { isAfterIsoDate, isIsoDate, isOffsetAwareIsoTimestamp } from "../utils/timestamp.js";
import { CoverageFloorEvaluator } from "./CoverageFloorEvaluator.js";
import { ImportBoundaryEvaluator } from "./ImportBoundaryEvaluator.js";
import { OffsetIsoGuardEvaluator } from "./OffsetIsoGuardEvaluator.js";
import { SchemaDriftEvaluator } from "./SchemaDriftEvaluator.js";

const SEVERITY_RANK: Record<Severity, number> = {
  ERROR: 3,
  WARN: 2,
  INFO: 1
};

const VALID_PACKS = new Set<string>(ALL_RULE_PACKS);

function makeEntryId(index: number, phase: string, detail: string, findingId?: string): string {
  return sha256Hex(canonicalJson({ index, phase, detail, findingId: findingId ?? null })).slice(
    0,
    16
  );
}

function compareFindings(a: GuardrailFinding, b: GuardrailFinding): number {
  const sevDiff = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
  if (sevDiff !== 0) return sevDiff;
  const ruleDiff = a.ruleId.localeCompare(b.ruleId);
  if (ruleDiff !== 0) return ruleDiff;
  const fileDiff = a.filePath.localeCompare(b.filePath);
  if (fileDiff !== 0) return fileDiff;
  const lineDiff = (a.line ?? 0) - (b.line ?? 0);
  if (lineDiff !== 0) return lineDiff;
  return a.findingId.localeCompare(b.findingId);
}

function matchesAllowlist(finding: GuardrailFinding, entry: AllowlistEntry): boolean {
  if (entry.ruleId && entry.ruleId !== finding.ruleId) {
    return false;
  }
  if (entry.pathPattern && !matchesPathPattern(finding.filePath, entry.pathPattern)) {
    return false;
  }
  if (entry.targetSpecifier && entry.targetSpecifier !== finding.symbol) {
    return false;
  }
  return Boolean(entry.ruleId || entry.pathPattern || entry.targetSpecifier);
}

function matchesInlineSuppression(
  finding: GuardrailFinding,
  suppression: InlineSuppression
): boolean {
  return (
    suppression.ruleIds.includes(finding.ruleId) &&
    (suppression.line === undefined || suppression.line === finding.line) &&
    normalizeRepoPath(suppression.path) === finding.filePath
  );
}

function describeAllowlistEntry(entry: AllowlistEntry): string {
  const scope = [entry.ruleId, entry.pathPattern, entry.targetSpecifier].filter(Boolean).join(", ");
  return `Allowlist entry (${scope}; reason: ${entry.reason})`;
}

export class GuardrailEngine {
  private readonly importBoundaryEvaluator = new ImportBoundaryEvaluator();
  private readonly schemaDriftEvaluator = new SchemaDriftEvaluator();
  private readonly coverageFloorEvaluator = new CoverageFloorEvaluator();
  private readonly offsetIsoGuardEvaluator = new OffsetIsoGuardEvaluator();

  public computePolicyDigest(ruleSet: GuardrailRuleSet): string {
    return sha256Hex(canonicalJson(ruleSet));
  }

  public validateSnapshot(snapshot: RepoSnapshot): void {
    if (!snapshot || typeof snapshot !== "object") {
      throw new ValidationError("Repository snapshot must be an object.");
    }
    if (!snapshot.repoId || typeof snapshot.repoId !== "string" || snapshot.repoId.trim() === "") {
      throw new ValidationError("Snapshot repoId must be a non-empty string.");
    }
    if (!snapshot.collectedAt || !isOffsetAwareIsoTimestamp(snapshot.collectedAt)) {
      throw new ValidationError(
        `Snapshot collectedAt "${String(snapshot.collectedAt)}" must be an offset-aware ISO-8601 timestamp (ending in Z or ±HH:MM).`,
        { field: "collectedAt", value: snapshot.collectedAt }
      );
    }
    if (!Array.isArray(snapshot.files)) {
      throw new ValidationError("Snapshot files must be an array.");
    }
    if (!Array.isArray(snapshot.imports)) {
      throw new ValidationError("Snapshot imports must be an array.");
    }
    if (!Array.isArray(snapshot.artifacts)) {
      throw new ValidationError("Snapshot artifacts must be an array.");
    }
  }

  public validateRuleSet(ruleSet: GuardrailRuleSet): void {
    if (!ruleSet || typeof ruleSet !== "object") {
      throw new PolicyInvariantError("RuleSet must be an object.");
    }
    if (!ruleSet.id || ruleSet.id.trim() === "") {
      throw new PolicyInvariantError("RuleSet id must be non-empty.");
    }
    if (!Array.isArray(ruleSet.packs) || ruleSet.packs.length === 0) {
      throw new PolicyInvariantError("RuleSet must declare at least one rule pack.");
    }
    for (const pack of ruleSet.packs) {
      if (!VALID_PACKS.has(pack)) {
        throw new PolicyInvariantError(`Unsupported rule pack "${String(pack)}".`, { pack });
      }
    }
    const seenRuleIds = new Set<string>();
    for (const rule of ruleSet.rules) {
      if (seenRuleIds.has(rule.id)) {
        throw new PolicyInvariantError(`Duplicate rule ID "${rule.id}" in ruleset "${ruleSet.id}".`, {
          ruleId: rule.id,
          ruleSetId: ruleSet.id
        });
      }
      seenRuleIds.add(rule.id);
      if (!VALID_PACKS.has(rule.pack)) {
        throw new PolicyInvariantError(`Rule "${rule.id}" references unsupported pack "${String(rule.pack)}".`, {
          ruleId: rule.id,
          pack: rule.pack
        });
      }
    }
    for (const { expiresOn } of ruleSet.allowlist) {
      if (expiresOn !== undefined && !isIsoDate(expiresOn)) {
        throw new PolicyInvariantError(
          `Allowlist expiresOn "${expiresOn}" must be a calendar date (YYYY-MM-DD).`,
          { expiresOn }
        );
      }
    }
  }

  public evaluate(snapshot: RepoSnapshot, ruleSet: GuardrailRuleSet): AuditReport {
    this.validateSnapshot(snapshot);
    this.validateRuleSet(ruleSet);

    const policyDigest = this.computePolicyDigest(ruleSet);
    const activePackSet = new Set(ruleSet.packs);
    const activeRules = ruleSet.rules.filter((r) => r.enabled && activePackSet.has(r.pack));

    const auditTrail: AuditEntry[] = [];
    const pushAudit = (entry: Omit<AuditEntry, "entryId">): void => {
      auditTrail.push({
        entryId: makeEntryId(auditTrail.length, entry.phase, entry.detail, entry.findingId),
        ...entry
      });
    };

    pushAudit({
      phase: "POLICY_LOAD",
      outcome: "INFO",
      detail: `Loaded ruleset "${ruleSet.id}@${ruleSet.version}" with ${activeRules.length} active rules (digest ${policyDigest.slice(0, 12)}).`
    });

    const rawFindings: GuardrailFinding[] = [];

    if (activePackSet.has("DDD_BOUNDARIES")) {
      const packFindings = this.importBoundaryEvaluator.evaluate(snapshot, activeRules);
      rawFindings.push(...packFindings);
      pushAudit({
        phase: "RULE_EVAL",
        pack: "DDD_BOUNDARIES",
        outcome: packFindings.length === 0 ? "PASS" : "FAIL",
        detail: `DDD_BOUNDARIES produced ${packFindings.length} raw finding(s).`
      });
    }

    if (activePackSet.has("OPENAPI_SCHEMA_DRIFT")) {
      const packFindings = this.schemaDriftEvaluator.evaluate(snapshot, activeRules);
      rawFindings.push(...packFindings);
      pushAudit({
        phase: "RULE_EVAL",
        pack: "OPENAPI_SCHEMA_DRIFT",
        outcome: packFindings.length === 0 ? "PASS" : "FAIL",
        detail: `OPENAPI_SCHEMA_DRIFT produced ${packFindings.length} raw finding(s).`
      });
    }

    if (activePackSet.has("TEST_COVERAGE_FLOORS")) {
      const packFindings = this.coverageFloorEvaluator.evaluate(snapshot, activeRules);
      rawFindings.push(...packFindings);
      pushAudit({
        phase: "RULE_EVAL",
        pack: "TEST_COVERAGE_FLOORS",
        outcome: packFindings.length === 0 ? "PASS" : "FAIL",
        detail: `TEST_COVERAGE_FLOORS produced ${packFindings.length} raw finding(s).`
      });
    }

    if (activePackSet.has("OFFSET_ISO_GUARD")) {
      const packFindings = this.offsetIsoGuardEvaluator.evaluate(snapshot, activeRules);
      rawFindings.push(...packFindings);
      pushAudit({
        phase: "RULE_EVAL",
        pack: "OFFSET_ISO_GUARD",
        outcome: packFindings.length === 0 ? "PASS" : "FAIL",
        detail: `OFFSET_ISO_GUARD produced ${packFindings.length} raw finding(s).`
      });
    }

    const findings: GuardrailFinding[] = [];
    const suppressedFindings: GuardrailFinding[] = [];

    // Expiry is judged at collectedAt, not the current time, to keep evaluation deterministic.
    const isExpired = (entry: AllowlistEntry): boolean =>
      entry.expiresOn !== undefined && isAfterIsoDate(snapshot.collectedAt, entry.expiresOn);
    const liveAllowlist = ruleSet.allowlist.filter((entry) => !isExpired(entry));

    for (const finding of rawFindings) {
      const matchedAllow = liveAllowlist.find((entry) => matchesAllowlist(finding, entry));
      const matchedInline = snapshot.suppressions?.find((s) => matchesInlineSuppression(finding, s));
      if (matchedAllow) {
        suppressedFindings.push(finding);
        pushAudit({
          phase: "ALLOWLIST_SUPPRESS",
          ruleId: finding.ruleId,
          pack: finding.pack,
          outcome: "SUPPRESSED",
          findingId: finding.findingId,
          detail: `Suppressed finding ${finding.findingId} (${finding.ruleId} at ${finding.filePath}): ${matchedAllow.reason}`
        });
      } else if (matchedInline) {
        suppressedFindings.push(finding);
        pushAudit({
          phase: "INLINE_SUPPRESS",
          ruleId: finding.ruleId,
          pack: finding.pack,
          outcome: "SUPPRESSED",
          findingId: finding.findingId,
          detail: `Suppressed finding ${finding.findingId} (${finding.ruleId} at ${finding.filePath}) by an inline ignore: ${matchedInline.reason}`
        });
      } else {
        findings.push(finding);
      }
    }

    for (const entry of ruleSet.allowlist.filter(isExpired)) {
      const count = findings.filter((finding) => matchesAllowlist(finding, entry)).length;
      pushAudit({
        phase: "ALLOWLIST_EXPIRED",
        ruleId: entry.ruleId,
        outcome: "INFO",
        detail: `${describeAllowlistEntry(entry)} expired on ${entry.expiresOn} and matches ${count} active finding${count === 1 ? "" : "s"}.`
      });
    }

    findings.sort(compareFindings);
    suppressedFindings.sort(compareFindings);

    const errorCount = findings.filter((f) => f.severity === "ERROR").length;
    const warnCount = findings.filter((f) => f.severity === "WARN").length;
    const infoCount = findings.filter((f) => f.severity === "INFO").length;

    const failOnSeverity = ruleSet.failOnSeverity ?? "ERROR";
    const failThresholdRank = SEVERITY_RANK[failOnSeverity];
    const passed = !findings.some((f) => SEVERITY_RANK[f.severity] >= failThresholdRank);

    pushAudit({
      phase: "SUMMARY",
      outcome: passed ? "PASS" : "FAIL",
      detail: `Audit ${passed ? "passed" : "failed"} with ${findings.length} active finding(s) (${errorCount} ERROR, ${warnCount} WARN, ${infoCount} INFO) and ${suppressedFindings.length} suppressed.`
    });

    const reportId = sha256Hex(
      canonicalJson({
        repoId: snapshot.repoId,
        commitSha: snapshot.commitSha ?? null,
        collectedAt: snapshot.collectedAt,
        policyDigest,
        findings,
        suppressedFindings
      })
    );

    return {
      reportId,
      policyDigest,
      repoId: snapshot.repoId,
      commitSha: snapshot.commitSha,
      collectedAt: snapshot.collectedAt,
      ruleSetId: ruleSet.id,
      ruleSetVersion: ruleSet.version,
      findings,
      suppressedFindings,
      auditTrail,
      summary: {
        totalFindings: findings.length,
        errorCount,
        warnCount,
        infoCount,
        suppressedCount: suppressedFindings.length,
        evaluatedRules: activeRules.length,
        passed
      }
    };
  }

  public diff(baseline: AuditReport, current: AuditReport): AuditDiffReport {
    if (baseline.repoId !== current.repoId) {
      throw new PolicyInvariantError(
        `Cannot diff reports from different repositories ("${baseline.repoId}" vs "${current.repoId}").`,
        { baselineRepoId: baseline.repoId, currentRepoId: current.repoId }
      );
    }

    const baselineMap = new Map(baseline.findings.map((f) => [f.findingId, f]));
    const currentMap = new Map(current.findings.map((f) => [f.findingId, f]));

    const newFindings: GuardrailFinding[] = [];
    const unchangedFindings: GuardrailFinding[] = [];
    const resolvedFindings: GuardrailFinding[] = [];

    const unmatchedCurrent: GuardrailFinding[] = [];
    for (const [id, finding] of currentMap.entries()) {
      if (baselineMap.has(id)) {
        unchangedFindings.push(finding);
      } else {
        unmatchedCurrent.push(finding);
      }
    }

    // Second pass: findingIds include the line number, so a finding whose line
    // moved (code added above it) would otherwise show up as resolved + new.
    // Pair leftovers that share rule, file and symbol, ignoring the line.
    const locationKey = (f: GuardrailFinding): string =>
      canonicalJson({ ruleId: f.ruleId, filePath: f.filePath, symbol: f.symbol ?? null });
    const unmatchedBaseline = new Map<string, GuardrailFinding[]>();
    for (const finding of [...baselineMap.values()].sort(compareFindings)) {
      if (currentMap.has(finding.findingId)) continue;
      const key = locationKey(finding);
      const bucket = unmatchedBaseline.get(key) ?? [];
      bucket.push(finding);
      unmatchedBaseline.set(key, bucket);
    }
    for (const finding of unmatchedCurrent.sort(compareFindings)) {
      const bucket = unmatchedBaseline.get(locationKey(finding));
      if (bucket && bucket.length > 0) {
        bucket.shift();
        unchangedFindings.push(finding);
      } else {
        newFindings.push(finding);
      }
    }
    for (const bucket of unmatchedBaseline.values()) {
      resolvedFindings.push(...bucket);
    }

    newFindings.sort(compareFindings);
    resolvedFindings.sort(compareFindings);
    unchangedFindings.sort(compareFindings);

    const newErrorCount = newFindings.filter((f) => f.severity === "ERROR").length;
    const newWarnCount = newFindings.filter((f) => f.severity === "WARN").length;
    const newInfoCount = newFindings.filter((f) => f.severity === "INFO").length;

    const diffId = sha256Hex(
      canonicalJson({
        baselineReportId: baseline.reportId,
        currentReportId: current.reportId,
        newFindings: newFindings.map((f) => f.findingId),
        resolvedFindings: resolvedFindings.map((f) => f.findingId)
      })
    );

    return {
      diffId,
      baselineReportId: baseline.reportId,
      currentReportId: current.reportId,
      repoId: current.repoId,
      newFindings,
      resolvedFindings,
      unchangedFindings,
      regressionDetected: newFindings.length > 0,
      summary: {
        newCount: newFindings.length,
        resolvedCount: resolvedFindings.length,
        unchangedCount: unchangedFindings.length,
        newErrorCount,
        newWarnCount,
        newInfoCount
      }
    };
  }
}
