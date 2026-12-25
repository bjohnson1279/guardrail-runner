import type {
  AuditDiffReport,
  AuditReport,
  GuardrailRuleSet,
  Severity
} from "../../domain/index.js";
import { REPOSITORY_URL, VERSION } from "../version.js";

export interface SarifLog {
  $schema: string;
  version: "2.1.0";
  runs: Array<{
    tool: {
      driver: {
        name: string;
        version: string;
        informationUri: string;
        rules: Array<{
          id: string;
          name: string;
          shortDescription: { text: string };
          fullDescription: { text: string };
          defaultConfiguration: { level: "error" | "warning" | "note" };
          properties: { pack: string };
        }>;
      };
    };
    invocations: Array<{
      executionSuccessful: boolean;
      properties: {
        reportId: string;
        policyDigest: string;
        repoId: string;
        collectedAt: string;
      };
    }>;
    results: Array<{
      ruleId: string;
      level: "error" | "warning" | "note";
      message: { text: string };
      locations: Array<{
        physicalLocation: {
          artifactLocation: { uri: string };
          region?: { startLine: number };
        };
      }>;
      partialFingerprints: {
        guardrailFindingId: string;
      };
      baselineState?: "new" | "unchanged";
    }>;
  }>;
}

function mapSeverityToSarifLevel(severity: Severity): "error" | "warning" | "note" {
  switch (severity) {
    case "ERROR":
      return "error";
    case "WARN":
      return "warning";
    case "INFO":
      return "note";
  }
}

/**
 * @param baselineDiff when given, each result carries SARIF `baselineState`
 *   ("new" or "unchanged") relative to the baseline report.
 */
export function toSarifReport(
  report: AuditReport,
  ruleSet: GuardrailRuleSet,
  baselineDiff?: AuditDiffReport
): SarifLog {
  const newIds = baselineDiff ? new Set(baselineDiff.newFindings.map((f) => f.findingId)) : undefined;
  return {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "guardrail-runner",
            version: VERSION,
            informationUri: REPOSITORY_URL,
            rules: ruleSet.rules.map((rule) => ({
              id: rule.id,
              name: rule.title,
              shortDescription: { text: rule.title },
              fullDescription: { text: rule.description },
              defaultConfiguration: { level: mapSeverityToSarifLevel(rule.severity) },
              properties: { pack: rule.pack }
            }))
          }
        },
        invocations: [
          {
            executionSuccessful: true,
            properties: {
              reportId: report.reportId,
              policyDigest: report.policyDigest,
              repoId: report.repoId,
              collectedAt: report.collectedAt
            }
          }
        ],
        results: report.findings.map((finding) => ({
          ruleId: finding.ruleId,
          level: mapSeverityToSarifLevel(finding.severity),
          message: { text: finding.message },
          locations: [
            {
              physicalLocation: {
                artifactLocation: { uri: finding.filePath },
                ...(finding.line ? { region: { startLine: finding.line } } : {})
              }
            }
          ],
          partialFingerprints: {
            guardrailFindingId: finding.findingId
          },
          ...(newIds
            ? { baselineState: newIds.has(finding.findingId) ? ("new" as const) : ("unchanged" as const) }
            : {})
        }))
      }
    ]
  };
}
