import { z } from "zod";
import { isIsoDate, isOffsetAwareIsoTimestamp } from "../domain/index.js";

export const SeveritySchema = z.enum(["ERROR", "WARN", "INFO"]);

export const RulePackIdSchema = z.enum([
  "DDD_BOUNDARIES",
  "OPENAPI_SCHEMA_DRIFT",
  "TEST_COVERAGE_FLOORS",
  "OFFSET_ISO_GUARD"
]);

export const OffsetIsoTimestampSchema = z
  .string()
  .min(1, "Timestamp is required")
  .refine(isOffsetAwareIsoTimestamp, {
    message: "Timestamp must be an offset-aware ISO-8601 string (ending in Z or ±HH:MM)"
  });

export const RepoFileSchema = z.object({
  path: z.string().min(1),
  language: z.enum(["typescript", "javascript", "php", "json", "yaml", "other"]).optional(),
  content: z.string().optional(),
  linesOfCode: z.number().int().nonnegative().optional()
});

export const RepoImportSchema = z.object({
  sourceFile: z.string().min(1),
  targetSpecifier: z.string().min(1),
  line: z.number().int().positive().optional(),
  kind: z.enum(["esm", "cjs", "php-use", "dynamic", "type-only"]).optional(),
  resolvedPath: z.string().min(1).optional()
});

export const OpenApiRouteSpecSchema = z.object({
  method: z.string().min(1),
  path: z.string().min(1),
  line: z.number().int().positive().optional(),
  requestSchema: z.string().optional(),
  responseSchema: z.string().optional(),
  fields: z.array(z.string()).optional()
});

export const RepoArtifactSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("openapi_spec"),
    path: z.string().min(1),
    routes: z.array(OpenApiRouteSpecSchema),
    schemas: z.record(z.string(), z.array(z.string())).optional()
  }),
  z.object({
    kind: z.literal("code_routes"),
    path: z.string().min(1),
    routes: z.array(OpenApiRouteSpecSchema)
  }),
  z.object({
    kind: z.literal("zod_schema"),
    path: z.string().min(1),
    name: z.string().min(1),
    fields: z.array(z.string())
  }),
  z.object({
    kind: z.literal("timestamp_sample"),
    path: z.string().min(1),
    line: z.number().int().positive().optional(),
    field: z.string().optional(),
    value: z.string()
  }),
  z.object({
    kind: z.literal("custom"),
    path: z.string().min(1),
    data: z.record(z.string(), z.unknown())
  })
]);

export const RepoMetricsSchema = z.object({
  lineCoverage: z.number().min(0).max(100).optional(),
  branchCoverage: z.number().min(0).max(100).optional(),
  functionCoverage: z.number().min(0).max(100).optional(),
  statementCoverage: z.number().min(0).max(100).optional(),
  testCount: z.number().int().nonnegative().optional()
});

export const InlineSuppressionSchema = z.object({
  path: z.string().min(1),
  line: z.number().int().positive().optional(),
  ruleIds: z.array(z.string().min(1)).min(1),
  reason: z.string().min(1)
});

export const RepoSnapshotSchema = z.object({
  repoId: z.string().min(1),
  commitSha: z.string().min(1).optional(),
  collectedAt: OffsetIsoTimestampSchema,
  files: z.array(RepoFileSchema).default([]),
  imports: z.array(RepoImportSchema).default([]),
  artifacts: z.array(RepoArtifactSchema).default([]),
  metrics: RepoMetricsSchema.optional(),
  suppressions: z.array(InlineSuppressionSchema).optional()
});

// Strict, because a misspelled key would widen the entry or keep it from expiring.
export const AllowlistEntrySchema = z
  .object({
    ruleId: z.string().min(1).optional(),
    pathPattern: z.string().min(1).optional(),
    targetSpecifier: z.string().min(1).optional(),
    reason: z.string().min(1),
    expiresOn: z
      .string()
      .refine(isIsoDate, { message: "expiresOn must be a calendar date (YYYY-MM-DD)" })
      .optional()
  })
  .strict();

export const GuardrailRuleSchema = z.object({
  id: z.string().min(1),
  pack: RulePackIdSchema,
  title: z.string().min(1),
  description: z.string().min(1),
  severity: SeveritySchema,
  enabled: z.boolean(),
  options: z.record(z.string(), z.unknown()).optional()
});

export const GuardrailRuleSetSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  version: z.string().min(1),
  packs: z.array(RulePackIdSchema).min(1),
  rules: z.array(GuardrailRuleSchema),
  allowlist: z.array(AllowlistEntrySchema).default([]),
  failOnSeverity: SeveritySchema.optional()
});

// Request envelopes are strict, because a misspelled `ruleSetId` would audit against the default policy.
export const RunGuardrailAuditRequestSchema = z.strictObject({
  snapshot: RepoSnapshotSchema,
  ruleSetId: z.string().min(1).optional(),
  ruleSet: GuardrailRuleSetSchema.optional(),
  extraAllowlist: z.array(AllowlistEntrySchema).optional()
});

export const GuardrailFindingSchema = z.object({
  findingId: z.string().min(1),
  ruleId: z.string().min(1),
  pack: RulePackIdSchema,
  severity: SeveritySchema,
  message: z.string(),
  filePath: z.string(),
  line: z.number().int().positive().optional(),
  symbol: z.string().optional(),
  remediation: z.string().optional(),
  metadata: z.record(z.string(), z.unknown()).optional()
});

export const AuditEntrySchema = z.object({
  entryId: z.string().min(1),
  phase: z.enum([
    "POLICY_LOAD",
    "RULE_EVAL",
    "ALLOWLIST_SUPPRESS",
    "INLINE_SUPPRESS",
    "ALLOWLIST_EXPIRED",
    "SUMMARY"
  ]),
  ruleId: z.string().optional(),
  pack: RulePackIdSchema.optional(),
  outcome: z.enum(["PASS", "FAIL", "SUPPRESSED", "SKIPPED", "INFO"]),
  detail: z.string(),
  findingId: z.string().optional()
});

export const AuditReportSchema = z.object({
  reportId: z.string().min(1),
  policyDigest: z.string().min(1),
  repoId: z.string().min(1),
  commitSha: z.string().optional(),
  collectedAt: OffsetIsoTimestampSchema,
  ruleSetId: z.string().min(1),
  ruleSetVersion: z.string().min(1),
  findings: z.array(GuardrailFindingSchema),
  suppressedFindings: z.array(GuardrailFindingSchema),
  auditTrail: z.array(AuditEntrySchema),
  summary: z.object({
    totalFindings: z.number().int().nonnegative(),
    errorCount: z.number().int().nonnegative(),
    warnCount: z.number().int().nonnegative(),
    infoCount: z.number().int().nonnegative(),
    suppressedCount: z.number().int().nonnegative(),
    evaluatedRules: z.number().int().nonnegative(),
    passed: z.boolean()
  })
});

export const DiffReportsRequestSchema = z.strictObject({
  baselineReport: AuditReportSchema,
  currentReport: AuditReportSchema
});

export const DiffSnapshotsRequestSchema = z.strictObject({
  baselineSnapshot: RepoSnapshotSchema,
  currentSnapshot: RepoSnapshotSchema,
  ruleSetId: z.string().min(1).optional(),
  ruleSet: GuardrailRuleSetSchema.optional(),
  extraAllowlist: z.array(AllowlistEntrySchema).optional()
});

export const DiffGuardrailBaselinesRequestSchema = z.union([
  DiffReportsRequestSchema,
  DiffSnapshotsRequestSchema
]);

export const BatchAuditEnvelopeSchema = z.strictObject({
  items: z.array(z.unknown()).min(1, "Batch items must contain at least one entry")
});

export type RunGuardrailAuditInput = z.input<typeof RunGuardrailAuditRequestSchema>;
export type DiffGuardrailBaselinesInput = z.input<typeof DiffGuardrailBaselinesRequestSchema>;
export type EvaluateBatchReposInput = { items: unknown[] };
