import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { RunGuardrailAuditUseCase } from "../../application/index.js";
import { getBuiltInRuleSet, type AuditReport } from "../../domain/index.js";
import { toSarifReport } from "./sarifFormatter.js";
import {
  collectSnapshotFromDirectory,
  loadSnapshotFromManifest
} from "./snapshotCollector.js";

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

export function formatTextSummary(report: AuditReport): string {
  const lines: string[] = [
    `Guardrail Audit Summary (${report.repoId})`,
    `Status: ${report.summary.passed ? "PASSED" : "FAILED"}`,
    `Report ID: ${report.reportId}`,
    `Policy Digest: ${report.policyDigest}`,
    `RuleSet: ${report.ruleSetId}@${report.ruleSetVersion}`,
    `Findings: ${report.summary.totalFindings} (ERROR: ${report.summary.errorCount}, WARN: ${report.summary.warnCount}, INFO: ${report.summary.infoCount}, Suppressed: ${report.summary.suppressedCount})`
  ];

  if (report.findings.length > 0) {
    lines.push("", "Active Findings:");
    for (const f of report.findings) {
      const loc = f.line ? `${f.filePath}:${f.line}` : f.filePath;
      lines.push(`  [${f.severity}] ${f.ruleId} (${f.findingId}) ${loc} — ${f.message}`);
    }
  }

  return `${lines.join("\n")}\n`;
}

interface ParsedArgs {
  repo?: string;
  manifest?: string;
  ruleSetId: string;
  repoId?: string;
  collectedAt?: string;
  format: "text" | "json" | "sarif";
  out?: string;
  includeContent: boolean;
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  const parsed: ParsedArgs = {
    ruleSetId: "standard",
    format: "text",
    includeContent: false
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === "--repo" && next) {
      parsed.repo = next;
      i++;
    } else if (arg === "--manifest" && next) {
      parsed.manifest = next;
      i++;
    } else if (arg === "--ruleset" && next) {
      parsed.ruleSetId = next;
      i++;
    } else if (arg === "--repo-id" && next) {
      parsed.repoId = next;
      i++;
    } else if (arg === "--collected-at" && next) {
      parsed.collectedAt = next;
      i++;
    } else if (arg === "--sarif") {
      parsed.format = "sarif";
    } else if (arg === "--format" && (next === "text" || next === "json" || next === "sarif")) {
      parsed.format = next;
      i++;
    } else if (arg === "--out" && next) {
      parsed.out = next;
      i++;
    } else if (arg === "--scan-content") {
      parsed.includeContent = true;
    }
  }

  return parsed;
}

export async function runCli(
  argv: readonly string[],
  io: CliIo = {
    stdout: (t) => process.stdout.write(t),
    stderr: (t) => process.stderr.write(t)
  }
): Promise<number> {
  try {
    const args = parseArgs(argv);
    const snapshot = args.manifest
      ? loadSnapshotFromManifest(resolve(args.manifest))
      : collectSnapshotFromDirectory(resolve(args.repo ?? "."), {
          repoId: args.repoId,
          collectedAt: args.collectedAt,
          includeContent: args.includeContent
        });

    const ruleSet = getBuiltInRuleSet(args.ruleSetId);
    const useCase = new RunGuardrailAuditUseCase();
    const report = useCase.execute({ snapshot, ruleSet });

    let output: string;
    if (args.format === "sarif") {
      output = `${JSON.stringify(toSarifReport(report, ruleSet), null, 2)}\n`;
    } else if (args.format === "json") {
      output = `${JSON.stringify(report, null, 2)}\n`;
    } else {
      output = formatTextSummary(report);
    }

    if (args.out) {
      writeFileSync(resolve(args.out), output, "utf8");
    } else {
      io.stdout(output);
    }

    return report.summary.passed ? 0 : 1;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    io.stderr(`guardrail-runner error: ${message}\n`);
    return 2;
  }
}
