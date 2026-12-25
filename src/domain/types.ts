export type Severity = "ERROR" | "WARN" | "INFO";

export type RulePackId =
  | "DDD_BOUNDARIES"
  | "OPENAPI_SCHEMA_DRIFT"
  | "TEST_COVERAGE_FLOORS"
  | "OFFSET_ISO_GUARD";

export interface RepoFile {
  path: string;
  language?: "typescript" | "javascript" | "php" | "json" | "yaml" | "other";
  content?: string;
  linesOfCode?: number;
}

export interface RepoImport {
  sourceFile: string;
  targetSpecifier: string;
  line?: number;
  kind?: "esm" | "cjs" | "php-use" | "dynamic" | "type-only";
  resolvedPath?: string;
}

export interface OpenApiRouteSpec {
  method: string;
  path: string;
  line?: number;
  requestSchema?: string;
  responseSchema?: string;
  fields?: string[];
}

export type RepoArtifact =
  | {
      kind: "openapi_spec";
      path: string;
      routes: OpenApiRouteSpec[];
      schemas?: Record<string, string[]>;
    }
  | {
      kind: "code_routes";
      path: string;
      routes: OpenApiRouteSpec[];
    }
  | {
      kind: "zod_schema";
      path: string;
      name: string;
      fields: string[];
    }
  | {
      kind: "timestamp_sample";
      path: string;
      line?: number;
      field?: string;
      value: string;
    }
  | {
      kind: "custom";
      path: string;
      data: Record<string, unknown>;
    };

export interface RepoMetrics {
  lineCoverage?: number;
  branchCoverage?: number;
  functionCoverage?: number;
  statementCoverage?: number;
  testCount?: number;
}

/** An exception declared next to the code it covers, such as an ignore comment. */
export interface InlineSuppression {
  path: string;
  /** The line of the findings to suppress; omit it to cover the whole file. */
  line?: number;
  ruleIds: string[];
  reason: string;
}

export interface RepoSnapshot {
  repoId: string;
  commitSha?: string;
  collectedAt: string;
  files: RepoFile[];
  imports: RepoImport[];
  artifacts: RepoArtifact[];
  metrics?: RepoMetrics;
  suppressions?: InlineSuppression[];
}

export interface AllowlistEntry {
  ruleId?: string;
  pathPattern?: string;
  targetSpecifier?: string;
  reason: string;
  /** Last day (`YYYY-MM-DD`, UTC) on which the entry applies; omit it to never expire. */
  expiresOn?: string;
}

export interface GuardrailRule {
  id: string;
  pack: RulePackId;
  title: string;
  description: string;
  severity: Severity;
  enabled: boolean;
  options?: Record<string, unknown>;
}

export interface GuardrailRuleSet {
  id: string;
  name: string;
  version: string;
  packs: RulePackId[];
  rules: GuardrailRule[];
  allowlist: AllowlistEntry[];
  failOnSeverity?: Severity;
}

export interface GuardrailFinding {
  findingId: string;
  ruleId: string;
  pack: RulePackId;
  severity: Severity;
  message: string;
  filePath: string;
  line?: number;
  symbol?: string;
  remediation?: string;
  metadata?: Record<string, unknown>;
}

export interface AuditEntry {
  entryId: string;
  phase:
    | "POLICY_LOAD"
    | "RULE_EVAL"
    | "ALLOWLIST_SUPPRESS"
    | "INLINE_SUPPRESS"
    | "ALLOWLIST_EXPIRED"
    | "SUMMARY";
  ruleId?: string;
  pack?: RulePackId;
  outcome: "PASS" | "FAIL" | "SUPPRESSED" | "SKIPPED" | "INFO";
  detail: string;
  findingId?: string;
}

export interface AuditSummary {
  totalFindings: number;
  errorCount: number;
  warnCount: number;
  infoCount: number;
  suppressedCount: number;
  evaluatedRules: number;
  passed: boolean;
}

export interface AuditReport {
  reportId: string;
  policyDigest: string;
  repoId: string;
  commitSha?: string;
  collectedAt: string;
  ruleSetId: string;
  ruleSetVersion: string;
  findings: GuardrailFinding[];
  suppressedFindings: GuardrailFinding[];
  auditTrail: AuditEntry[];
  summary: AuditSummary;
}

export interface AuditDiffReport {
  diffId: string;
  baselineReportId: string;
  currentReportId: string;
  repoId: string;
  newFindings: GuardrailFinding[];
  resolvedFindings: GuardrailFinding[];
  unchangedFindings: GuardrailFinding[];
  regressionDetected: boolean;
  summary: {
    newCount: number;
    resolvedCount: number;
    unchangedCount: number;
    newErrorCount: number;
    newWarnCount: number;
    newInfoCount: number;
  };
}
