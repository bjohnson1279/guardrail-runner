import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  AllowlistEntrySchema,
  AuditReportSchema,
  DiffGuardrailBaselinesUseCase,
  GuardrailRuleSetSchema,
  RepoSnapshotSchema,
  RunGuardrailAuditUseCase
} from "../../application/index.js";
import { getBuiltInRuleSet, listBuiltInRuleSets } from "../../domain/index.js";
import { VERSION } from "../version.js";

export const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false
} as const;

export function createGuardrailMcpServer(): McpServer {
  const server = new McpServer({
    name: "guardrail-runner",
    version: VERSION
  });

  const runAuditUseCase = new RunGuardrailAuditUseCase();
  const diffUseCase = new DiffGuardrailBaselinesUseCase();

  server.tool(
    "list_guardrail_rules",
    "List built-in declarative guardrail rulesets and rules (read-only).",
    {
      ruleSetId: z
        .string()
        .min(1)
        .optional()
        .describe("Optional built-in ruleset ID to filter (e.g. standard, ddd-strict, api-contract, quality-gates).")
    },
    READ_ONLY_ANNOTATIONS,
    async ({ ruleSetId }) => {
      const payload = ruleSetId ? { ruleSets: [getBuiltInRuleSet(ruleSetId)] } : { ruleSets: listBuiltInRuleSets() };
      return {
        content: [{ type: "text", text: JSON.stringify(payload, null, 2) }]
      };
    }
  );

  server.tool(
    "audit_repo_snapshot",
    "Deterministically evaluate a pre-collected repository snapshot against a guardrail ruleset (read-only).",
    {
      snapshot: RepoSnapshotSchema,
      ruleSetId: z.string().min(1).optional(),
      ruleSet: GuardrailRuleSetSchema.optional(),
      extraAllowlist: z.array(AllowlistEntrySchema).optional()
    },
    READ_ONLY_ANNOTATIONS,
    async (args) => {
      const report = runAuditUseCase.execute(args);
      return {
        content: [{ type: "text", text: JSON.stringify(report, null, 2) }]
      };
    }
  );

  server.tool(
    "diff_guardrail_runs",
    "Compute deterministic regression diffs (new, resolved, unchanged findings) between two audit runs or snapshots (read-only).",
    {
      baselineReport: AuditReportSchema.optional(),
      currentReport: AuditReportSchema.optional(),
      baselineSnapshot: RepoSnapshotSchema.optional(),
      currentSnapshot: RepoSnapshotSchema.optional(),
      ruleSetId: z.string().min(1).optional(),
      ruleSet: GuardrailRuleSetSchema.optional(),
      extraAllowlist: z.array(AllowlistEntrySchema).optional()
    },
    READ_ONLY_ANNOTATIONS,
    async (args) => {
      const input =
        args.baselineReport && args.currentReport
          ? { baselineReport: args.baselineReport, currentReport: args.currentReport }
          : {
              baselineSnapshot: args.baselineSnapshot,
              currentSnapshot: args.currentSnapshot,
              ruleSetId: args.ruleSetId,
              ruleSet: args.ruleSet,
              extraAllowlist: args.extraAllowlist
            };
      const diff = diffUseCase.execute(input);
      return {
        content: [{ type: "text", text: JSON.stringify(diff, null, 2) }]
      };
    }
  );

  return server;
}
